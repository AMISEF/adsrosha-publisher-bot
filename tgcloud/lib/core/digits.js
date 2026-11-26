// Normalize Persian/Arabic digits and separators typed by users. Pure: no SDK imports.

const MAP = new Map([
  ...'۰۱۲۳۴۵۶۷۸۹'.split('').map((c, i) => [c, String(i)]),
  ...'٠١٢٣٤٥٦٧٨٩'.split('').map((c, i) => [c, String(i)]),
  ['٫', '.'], // Persian decimal separator
  ['٬', ''], // Persian thousands separator
  ['،', ','], // Persian comma (list separator)
  ['‏', ''], // RTL mark
  ['‎', ''], // LTR mark
]);

export function normalize(text) {
  let out = '';
  for (const ch of String(text ?? '')) out += MAP.has(ch) ? MAP.get(ch) : ch;
  return out.trim();
}

/** Parse an integer typed by a user (Persian digits allowed). Throws Error with a Persian message. */
export function parseIntStrict(text) {
  const cleaned = normalize(text).replace(/[,\s]/g, '');
  if (!/^-?\d{1,15}$/.test(cleaned)) throw new Error('عدد صحیح معتبر نیست');
  return Number(cleaned);
}

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** ASCII digits → Persian digits (for display only). */
export function toFaDigits(value) {
  return String(value).replace(/\d/g, (d) => FA_DIGITS[Number(d)]);
}
