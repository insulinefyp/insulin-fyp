const crypto = require('crypto');
const DeliveryRecord = require('../models/deliveryRecord.model');
const AppError = require('../utils/AppError');
const { checkDose } = require('../utils/deliveryRules');
const treatmentService = require('./treatment.service');
const glucoseService = require('./glucose.service');
const esp32Service = require('./esp32Service');

const DAILY_WINDOW_MS = 24 * 3600 * 1000;

// Rolling 24 hours rather than calendar day: a limit that resets at midnight
// would allow a double dose across the boundary.
//
// Pending records count toward the total. A delivery whose outcome is
// unknown may have happened, and the conservative reading is the safe one.
async function dailyTotal(userId) {
  const since = new Date(Date.now() - DAILY_WINDOW_MS);

  const records = await DeliveryRecord.find({
    userId,
    requestedAt: { $gte: since },
    status: { $in: ['confirmed', 'partial', 'pending'] },
  });

  const total = records.reduce((sum, r) => {
    const amount =
      r.deliveredUnits !== null && r.deliveredUnits !== undefined
        ? r.deliveredUnits
        : r.requestedUnits;
    return sum + amount;
  }, 0);

  return Math.round(total * 100) / 100;
}

// Everything the delivery screen needs before a dose is entered.
async function getStatus(user) {
  const [parameters, snapshot] = await Promise.all([
    treatmentService.getCurrent(user),
    Promise.resolve(esp32Service.getSnapshot()),
  ]);

  const glucose = await glucoseService.getCurrent(user);
  const total = await dailyTotal(user._id);

  const temp = snapshot.device?.temperature || null;

  const blockers = [];
  if (!parameters.isSet) blockers.push('PARAMETERS_NOT_SET');
  if (snapshot.status !== 'online') blockers.push('DEVICE_OFFLINE');
  if (glucose.status !== 'fresh') blockers.push('GLUCOSE_DATA_GAP');

  const temperatureCritical =
    temp?.available === true &&
    (temp.status === 'critical_hot' || temp.status === 'critical_cold');

  return {
    canDeliver: blockers.length === 0,
    blockers,
    requiresTemperatureAcknowledgement: temperatureCritical,
    parameters: parameters.parameters,
    maxBolusUnits: parameters.parameters?.maxBolusUnits ?? null,
    maxDailyDoseUnits: parameters.parameters?.maxDailyDoseUnits ?? null,
    deliveredLast24h: total,
    remainingToday:
      parameters.parameters
        ? Math.round((parameters.parameters.maxDailyDoseUnits - total) * 100) / 100
        : null,
    glucose: {
      status: glucose.status,
      valueMgdl: glucose.reading?.valueMgdl ?? null,
      trend: glucose.trend,
    },
    temperature: temp
      ? {
          available: temp.available,
          celsius: temp.celsius,
          status: temp.status,
          simulated: temp.simulated,
        }
      : null,
    device: {
      status: snapshot.status,
      state: snapshot.device?.delivery?.state ?? null,
    },
  };
}

async function requestDelivery(user, { units, note, acknowledgeTemperature }) {
  // 1. Parameters must exist. Without them there is nothing to validate a
  //    dose against, and the safe default is to refuse.
  const parameters = await treatmentService.requireActiveParameters(user._id);

  // 2. Dose limits. Deterministic and actionable, so checked before the
  //    transient system-state conditions below.
  const total = await dailyTotal(user._id);
  const verdict = checkDose(units, parameters, total);

  if (!verdict.allowed) {
    const err = new AppError(verdict.message, 400, verdict.code);
    err.fields = { units: verdict.message };
    throw err;
  }

  // 3. Device reachable.
  esp32Service.assertDeviceOnline();

  // 4. Current glucose. An action taken on stale data is an action taken
  //    on a guess.
  const reading = await glucoseService.requireFreshReading(user._id);

  // 5. Temperature. A critical reading does not block delivery — the
  //    insulin may still be needed — but it requires a deliberate second
  //    acknowledgement rather than passing silently.
  const snapshot = esp32Service.getSnapshot();
  const temp = snapshot.device?.temperature || null;
  const temperatureCritical =
    temp?.available === true &&
    (temp.status === 'critical_hot' || temp.status === 'critical_cold');

  if (temperatureCritical && acknowledgeTemperature !== true) {
    throw new AppError(
      `Cartridge temperature is ${temp.celsius} °C (${temp.status}). ` +
        'Confirm you have checked the cartridge before delivering.',
      409,
      'TEMPERATURE_ACKNOWLEDGEMENT_REQUIRED'
    );
  }

  const commandId = crypto.randomUUID();

  // The record is created BEFORE the command is sent. If the send succeeds
  // and the reply is lost, there is still a trace, and the poller reconciles.
  const record = await DeliveryRecord.create({
    userId: user._id,
    commandId,
    requestedUnits: units,
    status: 'pending',
    parametersVersion: parameters.version,
    maxBolusAtCommand: parameters.maxBolusUnits,
    maxDailyDoseAtCommand: parameters.maxDailyDoseUnits,
    glucoseMgdlAtCommand: reading.valueMgdl,
    temperatureCelsiusAtCommand: temp?.celsius ?? null,
    temperatureStatusAtCommand: temp?.status ?? null,
    temperatureAcknowledged: Boolean(temperatureCritical && acknowledgeTemperature),
    source: 'manual',
    note: note || undefined,
    requestedAt: new Date(),
  });

  try {
    const result = await esp32Service.sendDeliveryCommand(commandId, units);

    if (result.duplicate) {
      record.status = 'failed';
      record.errorCode = 'DUPLICATE_AT_DEVICE';
      record.errorMessage = 'The device had already seen this command';
      record.settledAt = new Date();
      await record.save();
    }

    return { record: record.toSafeObject(), accepted: result.accepted };
  } catch (err) {
    // An unconfirmed send is left PENDING, not failed: the device may have
    // accepted it, and the poller will discover the truth. Marking it failed
    // would under-count the daily total.
    if (err.code === 'DEVICE_UNCONFIRMED') {
      record.errorCode = err.code;
      record.errorMessage = err.message;
      await record.save();
      throw err;
    }

    record.status = 'rejected';
    record.errorCode = err.code || 'SEND_FAILED';
    record.errorMessage = err.message;
    record.settledAt = new Date();
    await record.save();
    throw err;
  }
}

// Called by the poller on every successful poll with the device's delivery
// block. Idempotent: a record already settled is left alone.
async function reconcile(deviceDelivery, observedAt) {
  const commandId = deviceDelivery.commandId;
  if (!commandId) return;

  const state = deviceDelivery.state;
  if (state !== 'complete' && state !== 'aborted') return;

  const record = await DeliveryRecord.findOne({ commandId, status: 'pending' });
  if (!record) return;

  const delivered = Number(deviceDelivery.deliveredUnits);
  const requested = record.requestedUnits;

  record.deliveredUnits = Number.isFinite(delivered) ? delivered : 0;
  record.settledAt = observedAt || new Date();
  record.durationMillis = deviceDelivery.durationMillis ?? null;

  // Within a hundredth of a unit counts as complete; below that the device
  // stopped early and the record says so rather than rounding it away.
  const shortfall = Math.round((requested - record.deliveredUnits) * 100);

  if (state === 'aborted' || shortfall > 1) {
    record.status = 'partial';
    record.errorCode = state === 'aborted' ? 'ABORTED' : 'SHORT_DELIVERY';
    record.errorMessage = `Delivered ${record.deliveredUnits} of ${requested} U`;
  } else {
    record.status = 'confirmed';
  }

  await record.save();

  console.log(
    `[delivery] ${record.status}: ${record.deliveredUnits}/${requested} U (${commandId})`
  );
}

async function getHistory(user, limit = 20) {
  const records = await DeliveryRecord.find({ userId: user._id })
    .sort({ requestedAt: -1 })
    .limit(Math.min(limit, 100));

  return {
    records: records.map((r) => r.toSafeObject()),
    deliveredLast24h: await dailyTotal(user._id),
  };
}

async function abort(user) {
  esp32Service.assertDeviceOnline();

  const axios = require('axios');
  const config = require('../config');

  const res = await axios.delete(`${config.esp32.baseUrl}/deliver`, {
    timeout: config.esp32.timeoutMs,
  });

  return res.data;
}

// Registered at module load. esp32Service never imports this file, so the
// dependency runs one way only.
esp32Service.onDeliveryUpdate(reconcile);

module.exports = {
  getStatus,
  requestDelivery,
  getHistory,
  abort,
  dailyTotal,
  reconcile,
};
