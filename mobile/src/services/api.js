import config from '../config';
import { getToken } from './tokenStore';

function unwrap(json) {
  if (json && typeof json === 'object' && 'success' in json) {
    if (json.success) return json.data;
    const err = new Error(json.error?.message || 'Request failed');
    err.code = json.error?.code || 'UNKNOWN';
    err.fields = json.error?.fields;
    throw err;
  }
  return json;
}

async function request(path, { method = 'GET', body, auth = false } = {}) {
  const url = `${config.apiBaseUrl}${path}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    config.requestTimeoutMs
  );

  const headers = { 'Content-Type': 'application/json' };

  if (auth) {
    const token = await getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const json = await res.json().catch(() => null);

    if (!res.ok) {
      const err = new Error(json?.error?.message || `HTTP ${res.status}`);
      err.code = json?.error?.code || 'HTTP_ERROR';
      err.status = res.status;
      err.fields = json?.error?.fields;
      throw err;
    }

    return unwrap(json);
  } catch (err) {
    if (err.name === 'AbortError') {
      const timeoutErr = new Error('Backend did not respond in time');
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    if (err.message === 'Network request failed') {
      const netErr = new Error('Cannot reach backend');
      netErr.code = 'NETWORK';
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export const api = {
  getHealth: () => request('/health'),

  register: (payload) => request('/auth/register', { method: 'POST', body: payload }),
  login: (payload) => request('/auth/login', { method: 'POST', body: payload }),
  getMe: () => request('/auth/me', { auth: true }),

  getProfile: () => request('/patient/profile', { auth: true }),
  updateProfile: (changes) =>
    request('/patient/profile', { method: 'PATCH', body: changes, auth: true }),
  getProfileChanges: () => request('/patient/profile/changes', { auth: true }),

  getTreatment: () => request('/treatment-parameters', { auth: true }),
  getTreatmentLimits: () => request('/treatment-parameters/limits', { auth: true }),
  getTreatmentHistory: () => request('/treatment-parameters/history', { auth: true }),
  createTreatmentVersion: (values) =>
    request('/treatment-parameters', { method: 'POST', body: values, auth: true }),

  getGlucoseCurrent: () => request('/glucose/current', { auth: true }),
  getGlucoseRanges: () => request('/glucose/ranges', { auth: true }),
  getGlucoseHistory: (range) =>
    request(`/glucose/history?range=${encodeURIComponent(range)}`, { auth: true }),
  getSimulator: () => request('/glucose/simulator', { auth: true }),
  setSimulator: (controls) =>
    request('/glucose/simulator', { method: 'POST', body: controls, auth: true }),

  getDevice: () => request('/device', { auth: true }),
  getTemperatureHistory: (hours = 6) =>
    request(`/device/temperature/history?hours=${hours}`, { auth: true }),
  getTemperatureExcursions: (includeSimulated = false) =>
    request(
      `/device/temperature/excursions?includeSimulated=${includeSimulated}`,
      { auth: true }
    ),

  getDeliveryStatus: () => request('/delivery', { auth: true }),
  getDeliveryHistory: (limit = 20) =>
    request(`/delivery/history?limit=${limit}`, { auth: true }),
  requestDelivery: (payload) =>
    request('/delivery', { method: 'POST', body: payload, auth: true }),
  abortDelivery: () =>
    request('/delivery/active', { method: 'DELETE', auth: true }),
};
