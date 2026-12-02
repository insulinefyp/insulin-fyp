// Pure: numbers in, decision out. No database, no HTTP, no clock of its own.
// This is the "safety clamping" the project plan names as one of the three
// things that gets real unit tests.

const MIN_DELIVERY_UNITS = 0.05;

// Doses are expressed to two decimal places. Finer granularity than the
// pump can actually deliver is false precision.
const UNITS_DECIMALS = 2;

function countDecimals(n) {
  const s = String(n);
  if (s.includes('e')) return Infinity;
  const i = s.indexOf('.');
  return i === -1 ? 0 : s.length - i - 1;
}

// Compared in hundredths throughout: 0.1 + 0.2 is not 0.3 in floating point,
// and a dose sitting exactly on a limit must not be rejected by rounding.
function toHundredths(units) {
  return Math.round(units * 100);
}

function checkDose(units, parameters, dailyTotalSoFar) {
  if (typeof units !== 'number' || !Number.isFinite(units)) {
    return { allowed: false, code: 'INVALID_UNITS', message: 'Dose must be a number' };
  }

  if (units < MIN_DELIVERY_UNITS) {
    return {
      allowed: false,
      code: 'BELOW_MINIMUM',
      message: `Dose must be at least ${MIN_DELIVERY_UNITS} U`,
    };
  }

  if (countDecimals(units) > UNITS_DECIMALS) {
    return {
      allowed: false,
      code: 'TOO_PRECISE',
      message: `Dose allows at most ${UNITS_DECIMALS} decimal places`,
    };
  }

  if (toHundredths(units) > toHundredths(parameters.maxBolusUnits)) {
    return {
      allowed: false,
      code: 'EXCEEDS_MAX_BOLUS',
      message: `Dose exceeds the maximum single delivery of ${parameters.maxBolusUnits} U`,
      limit: parameters.maxBolusUnits,
      requested: units,
    };
  }

  const projected = toHundredths(dailyTotalSoFar) + toHundredths(units);

  if (projected > toHundredths(parameters.maxDailyDoseUnits)) {
    return {
      allowed: false,
      code: 'EXCEEDS_MAX_DAILY',
      message:
        `This would bring the 24-hour total to ${(projected / 100).toFixed(2)} U, ` +
        `above the limit of ${parameters.maxDailyDoseUnits} U`,
      limit: parameters.maxDailyDoseUnits,
      alreadyDelivered: dailyTotalSoFar,
      requested: units,
    };
  }

  return {
    allowed: true,
    units,
    projectedDailyTotal: projected / 100,
    remainingToday:
      (toHundredths(parameters.maxDailyDoseUnits) - projected) / 100,
  };
}

module.exports = { checkDose, MIN_DELIVERY_UNITS, UNITS_DECIMALS };
