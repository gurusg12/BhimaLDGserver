/**
 * Financial arithmetic helpers using integer paise (1 INR = 100 paise)
 * and basis points (100 bps = 1.00%) to prevent floating-point drift.
 */

export function rupeesToPaise(rupees) {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  const num = Number(rupees);
  if (!Number.isFinite(num)) {
    throw new Error('Invalid currency amount');
  }
  return Math.round(num * 100);
}

export function paiseToRupees(paise) {
  return Number(((Number(paise) || 0) / 100).toFixed(2));
}

export function calculateBpsAmount(basePaise, bps) {
  const base = Math.round(Number(basePaise) || 0);
  const rate = Math.round(Number(bps) || 0);
  return Math.round((base * rate) / 10000);
}

export function addMonthsToIsoDate(isoDate, months) {
  if (!isoDate) return '';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return '';
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
}

export function addYearsToIsoDate(isoDate, years) {
  return addMonthsToIsoDate(isoDate, years * 12);
}

export function getModeIntervalMonths(mode) {
  switch (mode) {
    case 'monthly':
      return 1;
    case 'quarterly':
      return 3;
    case 'half_yearly':
      return 6;
    case 'yearly':
      return 12;
    case 'single':
      return 0;
    default:
      return 12;
  }
}

export function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}
