// Display helpers: HTML escaping, Persian (Jalali) dates in Tehran time, names. Pure: no SDK imports.

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const TZ = 'Asia/Tehran';

let dateFmt;
let dateTimeFmt;
function fmts() {
  if (!dateFmt) {
    dateFmt = new Intl.DateTimeFormat('fa-IR', { timeZone: TZ, year: 'numeric', month: 'long', day: 'numeric' });
    dateTimeFmt = new Intl.DateTimeFormat('fa-IR', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  return [dateFmt, dateTimeFmt];
}

/** unix seconds → «۵ آذر ۱۴۰۵» (Jalali, Tehran). */
export function faDate(unix) {
  if (!unix) return '—';
  return fmts()[0].format(new Date(Number(unix) * 1000));
}

/** unix seconds → «۱۴۰۵/۰۹/۰۵، ۱۵:۳۵» (Jalali, Tehran). */
export function faDateTime(unix) {
  if (!unix) return '—';
  return fmts()[1].format(new Date(Number(unix) * 1000));
}

export function nowUnix() {
  return Math.floor(Date.now() / 1000);
}

/** Full name from a Telegram user object or a users row. */
export function fullName(u) {
  if (!u) return '';
  const first = u.first_name ?? u.firstName ?? '';
  const last = u.last_name ?? u.lastName ?? '';
  return `${first} ${last}`.trim() || 'بدون نام';
}

export function atUsername(username) {
  return username ? '@' + username : '—';
}

/** Count with thousands separators. */
export function num(n) {
  return Number(n || 0).toLocaleString('en-US');
}

const FA_MAP = { 0: '۰', 1: '۱', 2: '۲', 3: '۳', 4: '۴', 5: '۵', 6: '۶', 7: '۷', 8: '۸', 9: '۹', ',': '٬', '.': '٫', '%': '٪' };

/** Persian digits and separators. Display only: never for IDs, addresses, hashes or links. */
export function fa(value) {
  const s = typeof value === 'number' && Number.isInteger(value) ? value.toLocaleString('en-US') : String(value ?? '');
  return s.replace(/[0-9,.%]/g, (ch) => FA_MAP[ch]);
}

/** 12_500_000 → '۱۲٫۵۰ تتر' */
export function usdtFa(micro) {
  const n = Math.trunc(Number(micro) || 0);
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 1_000_000);
  const frac = String(abs % 1_000_000).padStart(6, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${n < 0 ? '−' : ''}${fa(`${whole.toLocaleString('en-US')}.${frac}`)} تتر`;
}

export function percent(done, total) {
  return total <= 0 ? 0 : Math.min(100, Math.floor((done * 100) / total));
}

/** ▰▰▰▰▱▱▱▱▱▱ ۴۰٪ */
export function bar(done, total, width = 10) {
  const p = percent(done, total);
  const filled = Math.round((p * width) / 100);
  return '▰'.repeat(filled) + '▱'.repeat(width - filled) + ` ${fa(p)}٪`;
}

/** Truncate a label for inline buttons. */
export function clip(text, max = 60) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
