// Wording only. The backend decides what blocks a delivery; this explains it.

export const BLOCKER_TEXT = {
  PARAMETERS_NOT_SET: {
    title: 'Treatment parameters not set',
    detail:
      'There is nothing to check a dose against until they exist. Set them in Settings.',
  },
  DEVICE_OFFLINE: {
    title: 'Delivery device not responding',
    detail:
      'No command can be sent until the device answers. Check it is powered and on the network.',
  },
  GLUCOSE_DATA_GAP: {
    title: 'No current glucose reading',
    detail:
      'Delivery is on hold without recent data. It resumes automatically when readings return.',
  },
};

export const STATUS_STYLE = {
  pending: { label: 'In progress', color: '#8a5300', bg: '#fff4e5' },
  confirmed: { label: 'Delivered', color: '#1b7f3b', bg: '#e8f5ec' },
  partial: { label: 'Partial', color: '#8a5300', bg: '#fff4e5' },
  failed: { label: 'Failed', color: '#b3261e', bg: '#fdecea' },
  rejected: { label: 'Rejected', color: '#b3261e', bg: '#fdecea' },
};

// Accepts a comma as the decimal separator, which some Android keyboards
// produce depending on locale.
export function parseUnits(value) {
  if (value === null || value === undefined) return NaN;
  const s = String(value).trim().replace(',', '.');
  if (s === '') return NaN;
  return Number(s);
}

function countDecimals(n) {
  const s = String(n);
  const i = s.indexOf('.');
  return i === -1 ? 0 : s.length - i - 1;
}

// Mirrors backend/src/utils/deliveryRules.js. Duplicated for the user's
// benefit; the server remains the layer that actually decides.
export function validateDose(units, maxBolus, remainingToday) {
  if (!Number.isFinite(units)) return 'Enter a dose';
  if (units < 0.05) return 'Minimum dose is 0.05 U';
  if (countDecimals(units) > 2) return 'At most two decimal places';
  if (Math.round(units * 100) > Math.round(maxBolus * 100)) {
    return `Above your maximum single delivery of ${maxBolus} U`;
  }
  if (Math.round(units * 100) > Math.round(remainingToday * 100)) {
    return `Only ${remainingToday} U remaining in the last 24 hours`;
  }
  return null;
}

// Presets are capped at the patient's own max bolus, so a button can never
// offer a dose the system would refuse.
export function presetDoses(maxBolus) {
  return [0.5, 1, 2, 5, 8].filter((d) => d <= maxBolus);
}
