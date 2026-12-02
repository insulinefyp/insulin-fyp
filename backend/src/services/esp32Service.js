const axios = require('axios');
const config = require('../config');
const temperatureService = require('./temperature.service');
const { classifyTemperature } = require('../utils/temperatureRules');

// The only module that opens a connection to the device. Everything else
// reads the cache this keeps.
//
// This file must never import aiService, and aiService must never import
// this one. The advisory layer is advisory: it cannot reach the hardware.

const state = {
  lastGood: null,
  lastGoodAt: null,
  consecutiveFailures: 0,
  lastError: null,
  lastErrorAt: null,
  lastAttemptAt: null,
  totalPolls: 0,
  totalFailures: 0,
  // Raised when the device's own classification disagrees with ours.
  classificationMismatch: null,
};

let timer = null;
let pollInProgress = false;

function parseTemperature(body) {
  const t = body && typeof body.temperature === 'object' ? body.temperature : null;

  if (!t || t.available !== true) {
    return {
      available: false,
      celsius: null,
      status: 'unavailable',
      simulated: false,
      sensorPresent: Boolean(t && t.sensorPresent),
      chip: t && typeof t.chip === 'string' ? t.chip : null,
      ageSeconds: null,
    };
  }

  const celsius = Number.isFinite(t.celsius) ? t.celsius : null;

  // Classified here from the raw value, independently of what the device
  // said. Two layers reaching the same conclusion from the same number;
  // a disagreement is a fault worth surfacing, not something to paper over.
  const status = classifyTemperature(celsius);

  return {
    available: celsius !== null,
    celsius,
    status,
    deviceReportedStatus: typeof t.status === 'string' ? t.status : null,
    simulated: t.simulated === true,
    sensorPresent: t.sensorPresent === true,
    chip: typeof t.chip === 'string' ? t.chip : null,
    ageSeconds: Number.isFinite(t.ageSeconds) ? t.ageSeconds : null,
  };
}

// The device is untrusted input. Its payload is read field by field into a
// known shape, never spread into a response.
function parseDeviceStatus(body) {
  if (!body || typeof body !== 'object') {
    throw new Error('Device returned a non-object response');
  }
  if (typeof body.deviceId !== 'string' || typeof body.state !== 'string') {
    throw new Error('Device response is missing deviceId or state');
  }

  const wifi = body.wifi && typeof body.wifi === 'object' ? body.wifi : {};
  const subsystems =
    body.subsystems && typeof body.subsystems === 'object' ? body.subsystems : {};

  return {
    deviceId: body.deviceId,
    firmwareVersion:
      typeof body.firmwareVersion === 'string' ? body.firmwareVersion : null,
    state: body.state,
    ready: body.ready === true,
    uptimeSeconds: Number.isFinite(body.uptimeSeconds) ? body.uptimeSeconds : null,
    freeHeapBytes: Number.isFinite(body.freeHeapBytes) ? body.freeHeapBytes : null,
    wifi: {
      connected: wifi.connected === true,
      ssid: typeof wifi.ssid === 'string' ? wifi.ssid : null,
      ip: typeof wifi.ip === 'string' ? wifi.ip : null,
      rssi: Number.isFinite(wifi.rssi) ? wifi.rssi : null,
    },
    temperature: parseTemperature(body),
    delivery:
      body.delivery && typeof body.delivery === 'object' ? body.delivery : null,
    subsystems: {
      temperature:
        typeof subsystems.temperature === 'string'
          ? subsystems.temperature
          : 'unknown',
      delivery:
        typeof subsystems.delivery === 'string' ? subsystems.delivery : 'unknown',
      display:
        typeof subsystems.display === 'string' ? subsystems.display : 'unknown',
    },
  };
}

async function pollOnce() {
  if (pollInProgress) return;
  pollInProgress = true;

  const startedAt = Date.now();
  state.lastAttemptAt = new Date();
  state.totalPolls += 1;

  try {
    const res = await axios.get(`${config.esp32.baseUrl}/status`, {
      timeout: config.esp32.timeoutMs,
      validateStatus: (s) => s === 200,
    });

    const parsed = parseDeviceStatus(res.data);
    const observedAt = new Date();

    state.lastGood = { ...parsed, roundTripMs: Date.now() - startedAt };
    state.lastGoodAt = observedAt;

    const temp = parsed.temperature;

    // Both layers classify the same raw value, so they must agree. A
    // disagreement means one of them is wrong and that needs to be visible.
    if (
      temp.available &&
      temp.deviceReportedStatus &&
      temp.deviceReportedStatus !== temp.status
    ) {
      const message = `device reported ${temp.deviceReportedStatus}, backend classified ${temp.status} for ${temp.celsius} C`;
      if (state.classificationMismatch !== message) {
        console.error(`[esp32] temperature classification mismatch: ${message}`);
      }
      state.classificationMismatch = message;
    } else {
      state.classificationMismatch = null;
    }

    if (temp.available) {
      // Storage failures must not break polling: the device status is still
      // useful even if the history cannot be written.
      temperatureService
        .recordObservation(parsed.deviceId, {
          celsius: temp.celsius,
          simulated: temp.simulated,
          observedAt,
        })
        .catch((err) => {
          console.error('[esp32] failed to record temperature:', err.message);
        });
    }

    // Only announced when the device had actually been declared offline.
    // A single dropped poll on a weak link is normal and not worth logging.
    if (state.consecutiveFailures >= config.esp32.failuresBeforeOffline) {
      console.log(
        `[esp32] device back online after ${state.consecutiveFailures} failed polls`
      );
    }

    // Reconciliation: the poller is how a delivery's final amount reaches
    // the record, so no separate confirmation channel is needed.
    if (deliveryObserver && res.data && res.data.delivery) {
      Promise.resolve(deliveryObserver(res.data.delivery, observedAt)).catch(
        (e) => console.error('[esp32] delivery reconcile failed:', e.message)
      );
    }

    state.consecutiveFailures = 0;
    state.lastError = null;
  } catch (err) {
    state.consecutiveFailures += 1;
    state.totalFailures += 1;
    state.lastErrorAt = new Date();

    if (err.code === 'ECONNABORTED') {
      state.lastError = `No response within ${config.esp32.timeoutMs} ms`;
    } else if (err.code === 'ECONNREFUSED') {
      state.lastError = 'Connection refused by device';
    } else if (err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH') {
      state.lastError = 'Device address unreachable';
    } else {
      state.lastError = err.message;
    }

    if (state.consecutiveFailures === config.esp32.failuresBeforeOffline) {
      console.warn(
        `[esp32] device marked offline after ${state.consecutiveFailures} failures: ${state.lastError}`
      );
    }
  } finally {
    pollInProgress = false;
  }
}

function start() {
  if (!config.esp32.enabled) {
    console.log('ESP32 polling disabled');
    return;
  }
  if (timer) return;

  pollOnce();
  timer = setInterval(pollOnce, config.esp32.pollIntervalSeconds * 1000);

  console.log(
    `ESP32 poller started: ${config.esp32.baseUrl}/status every ${config.esp32.pollIntervalSeconds}s`
  );
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

// Reads memory only. Never performs a network request, so an API call can
// never be delayed by the device.
function getSnapshot() {
  const now = Date.now();

  const online =
    state.lastGood !== null &&
    state.consecutiveFailures < config.esp32.failuresBeforeOffline;

  let status;
  if (!config.esp32.enabled) {
    status = 'disabled';
  } else if (state.lastGood === null) {
    status = 'never_reached';
  } else {
    status = online ? 'online' : 'offline';
  }

  return {
    status,
    enabled: config.esp32.enabled,
    address: config.esp32.baseUrl,
    pollIntervalSeconds: config.esp32.pollIntervalSeconds,
    timeoutMs: config.esp32.timeoutMs,
    failuresBeforeOffline: config.esp32.failuresBeforeOffline,
    consecutiveFailures: state.consecutiveFailures,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    lastAttemptAt: state.lastAttemptAt,
    classificationMismatch: state.classificationMismatch,
    device: state.lastGood,
    lastGoodAt: state.lastGoodAt,
    dataAgeSeconds: state.lastGoodAt
      ? Math.floor((now - state.lastGoodAt.getTime()) / 1000)
      : null,
    totalPolls: state.totalPolls,
    totalFailures: state.totalFailures,
  };
}

// For stages 8 and beyond: anything that would actuate hardware calls this
// first. A command must never be sent to a device that is not known-good.
function assertDeviceOnline() {
  const snapshot = getSnapshot();

  if (snapshot.status !== 'online') {
    const err = new Error(
      'The delivery device is not reachable. Delivery is on hold until it responds.'
    );
    err.status = 409;
    err.code = 'DEVICE_OFFLINE';
    throw err;
  }

  return snapshot.device;
}

// Delivery completion is learned from the poll that already runs every few
// seconds, rather than through a second mechanism. delivery.service
// registers here; this module never imports it, so there is no cycle.
let deliveryObserver = null;

function onDeliveryUpdate(callback) {
  deliveryObserver = callback;
}

// Sends a dose in UNITS. The device converts to steps and applies its own
// independent limit. This module never computes steps.
//
// The device replies 202 immediately and delivers over the following
// seconds; the poller reconciles the final amount.
async function sendDeliveryCommand(commandId, units) {
  const snapshot = getSnapshot();

  if (snapshot.status !== 'online') {
    const err = new Error(
      'The delivery device is not reachable. Delivery is on hold until it responds.'
    );
    err.status = 409;
    err.code = 'DEVICE_OFFLINE';
    throw err;
  }

  try {
    const res = await axios.post(
      `${config.esp32.baseUrl}/deliver`,
      { commandId, units },
      {
        timeout: config.esp32.timeoutMs,
        headers: { 'Content-Type': 'application/json' },
        validateStatus: (code) => code === 202 || code === 200 || code === 400 || code === 409,
      }
    );

    const body = res.data || {};

    if (res.status === 202 && body.accepted === true) {
      return { accepted: true, duplicate: false, steps: body.steps, raw: body };
    }

    if (body.duplicate === true) {
      return { accepted: false, duplicate: true, raw: body };
    }

    // The device refused. Its reason is carried through unchanged: a dose
    // the backend allowed but the firmware did not is exactly the disagreement
    // the second validation layer exists to surface.
    const err = new Error(
      `Device refused the delivery: ${body.error || 'unknown reason'}`
    );
    err.status = 409;
    err.code = 'DEVICE_REFUSED';
    err.deviceError = body.error || null;
    throw err;
  } catch (err) {
    if (err.code === 'DEVICE_REFUSED') throw err;

    // A lost response is the dangerous case: the device may have accepted.
    // This is reported distinctly so the record is left pending rather than
    // marked failed, and the poller can discover what actually happened.
    const sendErr = new Error(
      err.code === 'ECONNABORTED'
        ? 'The device did not confirm in time. The delivery may or may not have started.'
        : `Could not reach the device: ${err.message}`
    );
    sendErr.status = 503;
    sendErr.code =
      err.code === 'ECONNABORTED' ? 'DEVICE_UNCONFIRMED' : 'DEVICE_UNREACHABLE';
    throw sendErr;
  }
}

module.exports = {
  start,
  stop,
  pollOnce,
  getSnapshot,
  assertDeviceOnline,
  sendDeliveryCommand,
  onDeliveryUpdate,
};
