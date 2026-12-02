const { checkDose, MIN_DELIVERY_UNITS } = require('../deliveryRules');

const params = { maxBolusUnits: 8, maxDailyDoseUnits: 40 };

describe('checkDose — single-dose limit', () => {
  test('allows a dose within limits', () => {
    expect(checkDose(2.5, params, 0).allowed).toBe(true);
  });

  test('allows a dose exactly at max bolus', () => {
    expect(checkDose(8, params, 0).allowed).toBe(true);
  });

  test('rejects a hair above max bolus', () => {
    const r = checkDose(8.01, params, 0);
    expect(r.allowed).toBe(false);
    expect(r.code).toBe('EXCEEDS_MAX_BOLUS');
  });

  test('rejects the 80-for-8 entry error', () => {
    expect(checkDose(80, params, 0).code).toBe('EXCEEDS_MAX_BOLUS');
  });

  test('rejects below the minimum', () => {
    expect(checkDose(0.01, params, 0).code).toBe('BELOW_MINIMUM');
  });

  test('allows exactly the minimum', () => {
    expect(checkDose(MIN_DELIVERY_UNITS, params, 0).allowed).toBe(true);
  });

  test('rejects more than two decimal places', () => {
    expect(checkDose(2.555, params, 0).code).toBe('TOO_PRECISE');
  });

  test.each([null, undefined, NaN, Infinity, '2.5'])(
    'rejects %p as a dose',
    (v) => {
      expect(checkDose(v, params, 0).code).toBe('INVALID_UNITS');
    }
  );
});

describe('checkDose — daily limit', () => {
  test('allows a dose that fits the remaining budget', () => {
    expect(checkDose(5, params, 30).allowed).toBe(true);
  });

  test('allows a dose that lands exactly on the daily limit', () => {
    const r = checkDose(8, params, 32);
    expect(r.allowed).toBe(true);
    expect(r.projectedDailyTotal).toBe(40);
    expect(r.remainingToday).toBe(0);
  });

  test('rejects a dose that would exceed the daily limit', () => {
    const r = checkDose(8, params, 33);
    expect(r.allowed).toBe(false);
    expect(r.code).toBe('EXCEEDS_MAX_DAILY');
  });

  // 0.1 + 0.2 is 0.30000000000000004. A dose sitting exactly on the limit
  // must not be refused by floating-point error.
  test('floating point does not cause a false rejection', () => {
    const p = { maxBolusUnits: 8, maxDailyDoseUnits: 0.3 };
    expect(checkDose(0.2, p, 0.1).allowed).toBe(true);
  });

  test('reports what remains after the dose', () => {
    expect(checkDose(2.5, params, 10).remainingToday).toBe(27.5);
  });
});
