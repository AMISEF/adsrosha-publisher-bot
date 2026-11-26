// USDT amounts are stored as integers in micro-units (1 USDT = 1_000_000).
// Integers avoid floating-point rounding errors in financial records. Pure: no SDK imports.

import { normalize } from './digits.js';

export const MICRO = 1_000_000;
export const DECIMALS = 6;
const MAX_WHOLE_DIGITS = 12; // up to 999,999,999,999 USDT — far above any real amount

export class MoneyError extends Error {}

/** Parse a user-typed USDT amount into micro-units. */
export function parseUsdt(text, { allowNegative = false, allowZero = true } = {}) {
  let cleaned = normalize(String(text ?? '')).replace(/\s+/g, '');
  cleaned = cleaned.replace(/usdt/gi, '').replace(/تتر/g, '').replace(/\$/g, '');
  // A single comma with no dot is a decimal separator ("0,5"), unless it groups thousands ("1,000").
  if (cleaned.includes(',') && !cleaned.includes('.') && cleaned.split(',').length === 2 && cleaned.split(',')[1].length !== 3) {
    cleaned = cleaned.replace(',', '.');
  } else {
    cleaned = cleaned.replace(/,/g, '');
  }
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) throw new MoneyError('مبلغ معتبر نیست');
  const [, sign, wholeRaw, fracRaw = ''] = m;
  if (fracRaw.length > DECIMALS) throw new MoneyError('حداکثر ۶ رقم اعشار مجاز است');
  const whole = wholeRaw.replace(/^0+(?=\d)/, '') || '0';
  if (whole.length > MAX_WHOLE_DIGITS) throw new MoneyError('مبلغ بیش از حد بزرگ است');
  let micro = Number(whole) * MICRO + Number(fracRaw.padEnd(DECIMALS, '0'));
  if (sign === '-') micro = -micro;
  if (micro < 0 && !allowNegative) throw new MoneyError('مبلغ نمی‌تواند منفی باشد');
  if (micro === 0 && !allowZero) throw new MoneyError('مبلغ باید بیشتر از صفر باشد');
  return micro === 0 ? 0 : micro; // normalise -0
}

/** Format micro-units for display, e.g. 12_500_000 → '12.50 USDT'. */
export function formatUsdt(micro, { withUnit = true } = {}) {
  const n = Math.trunc(Number(micro) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const whole = Math.floor(abs / MICRO);
  const frac = String(abs % MICRO).padStart(DECIMALS, '0').replace(/0+$/, '').padEnd(2, '0');
  const text = `${sign}${whole.toLocaleString('en-US')}.${frac}`;
  return withUnit ? `${text} USDT` : text;
}

/** Return percent% of an amount, rounded down to the nearest micro-unit. percent is a decimal string like "2.5". */
export function percentOf(micro, percent) {
  const p = String(percent).trim();
  if (!/^\d+(\.\d+)?$/.test(p)) throw new MoneyError('درصد معتبر نیست');
  const [w, f = ''] = p.split('.');
  const scale = 10n ** BigInt(f.length);
  const num = BigInt(w + f); // percent * scale
  const result = (BigInt(Math.trunc(micro)) * num) / (100n * scale); // BigInt division truncates toward zero
  return Number(result);
}
