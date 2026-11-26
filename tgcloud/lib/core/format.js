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

/** Truncate a label for inline buttons. */
export function clip(text, max = 60) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
