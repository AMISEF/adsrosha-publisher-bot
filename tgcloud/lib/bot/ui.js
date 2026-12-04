// Button labels, keyboards and the shared message layout.
//
// Button colors (style) need Bot API 9.4+: "primary" blue, "success" green, "danger" red.
// Older Telegram apps simply show the default color.

import { esc, fa } from '../core/format.js';

export const PRIMARY = 'primary';
export const SUCCESS = 'success';
export const DANGER = 'danger';

// ---------------------------------------------------------------- reply-keyboard buttons

export const B = {
  BACK: '↩️ بازگشت',
  HOME: '🏠 منوی اصلی',
  CANCEL: '✖️ انصراف',
  // main menu (phase 1)
  ACTIVE_ADS: '🔥 تبلیغ‌های فعال',
  AD_STATUS: '📊 آمار من',
  MEDIA: '🗂 رسانه‌های من',
  FINANCE: '💳 امور مالی',
  TOP: '🏆 نفرات برتر',
  TOOLBOX: '🛠 اتصال ربات (API)',
  REFERRAL: '🤝 دعوت دوستان',
  PROFILE: '👤 پروفایل',
  HELP: '📖 راهنما',
  SUPPORT: '🎧 پشتیبانی',
  ADMIN: '⚙️ پنل مدیریت',
  // finance
  WITHDRAW: '💸 برداشت',
  BALANCE: '💰 موجودی',
  TRANSFER: '🔁 انتقال',
  RATE_BOARD: '📈 نرخ‌ها',
  HISTORY: '🧾 تراکنش‌ها',
  MY_REQUESTS: '📋 درخواست‌های من',
  DEPOSIT: '💵 واریز وجه', // not in the phase 1 menu; kept for old keyboards
  // pickers
  PICK_USER: '👤 انتخاب از مخاطبین',
};

// ---------------------------------------------------------------- keyboards

/** A reply button with a color: styled(B.WITHDRAW, SUCCESS). */
export function styled(text, style) {
  return { text, style };
}

export function replyKb(rows, { placeholder } = {}) {
  return {
    keyboard: rows.map((r) => r.map((b) => (typeof b === 'string' ? { text: b } : b))),
    resize_keyboard: true,
    is_persistent: false, // the user can hide the keyboard
    ...(placeholder ? { input_field_placeholder: placeholder } : {}),
  };
}

export function mainKb(isAdmin) {
  const rows = [
    [styled(B.ACTIVE_ADS, PRIMARY)],
    [B.AD_STATUS, B.MEDIA],
    [B.FINANCE, B.TOP],
    [B.REFERRAL],
    [B.PROFILE, B.HELP, B.SUPPORT],
  ];
  if (isAdmin) rows.push([B.ADMIN]);
  return replyKb(rows, { placeholder: 'یک گزینه را انتخاب کنید' });
}

export function financeKb() {
  return replyKb([
    [styled(B.WITHDRAW, SUCCESS)],
    [B.BALANCE, B.TRANSFER],
    [B.HISTORY, B.BACK],
  ]);
}

export function cancelKb(placeholder) {
  return replyKb([[B.CANCEL]], { placeholder });
}

/** A native "choose a user" button (returns users_shared) plus cancel. */
export function pickUserKb(requestId, placeholder) {
  return replyKb(
    [
      [{ text: B.PICK_USER, style: PRIMARY, request_users: { request_id: requestId, user_is_bot: false, max_quantity: 1, request_name: true, request_username: true } }],
      [B.CANCEL],
    ],
    { placeholder },
  );
}

/**
 * Inline keyboard from rows of buttons. A button is [text, callbackData], [text, callbackData, style]
 * or a ready object such as { text, url }.
 */
export function ikb(rows) {
  return {
    inline_keyboard: rows
      .filter((r) => r && r.length)
      .map((r) =>
        r.filter(Boolean).map((b) => {
          if (!Array.isArray(b)) return b;
          const [text, data, style] = b;
          return style ? { text, callback_data: data, style } : { text, callback_data: data };
        }),
      ),
  };
}

export function confirmKb(okData, noData, okText = '✅ تایید', noText = '✖️ انصراف') {
  return ikb([[[okText, okData, SUCCESS], [noText, noData, DANGER]]]);
}

/** ◀️ 2/5 ▶️ pager row. */
export function pagerRow(prefix, page, pages) {
  if (pages <= 1) return null;
  const r = [];
  if (page > 0) r.push(['◀️ قبلی', `${prefix}:${page - 1}`]);
  r.push([`📄 ${page + 1} از ${pages}`, 'noop']);
  if (page < pages - 1) r.push(['بعدی ▶️', `${prefix}:${page + 1}`]);
  return r;
}

// ---------------------------------------------------------------- message layout

export const LINE = '┈┈┈┈┈┈┈┈┈┈┈┈';

/** Title line: «💰 <b>موجودی</b>». No divider: blank lines separate the blocks. */
export function title(emoji, text) {
  return `${emoji} <b>${esc(text)}</b>`;
}

const STARTS_WITH_ICON = /^\p{Extended_Pictographic}/u;

/**
 * A labelled row: «💰 موجودی: مقدار». value is already-escaped HTML.
 * A label that starts with its own icon gets no extra bullet (no «▫️ 💰» double icons).
 */
export function row(label, value, bullet = null) {
  const mark = bullet ?? (STARTS_WITH_ICON.test(label) ? '' : '▫️');
  return `${mark ? `${mark} ` : ''}${label}: ${value}`;
}

export function hint(text) {
  return `💡 <i>${text}</i>`;
}

/** A quoted note. text is already-escaped HTML. */
export function quote(text) {
  return `<blockquote>${text}</blockquote>`;
}

/** ۱. … ۲. … numbered steps. Items are already-escaped HTML. */
export function steps(...items) {
  return items.map((item, i) => `${fa(i + 1)}. ${item}`).join('\n');
}

/** Join blocks with blank lines, dropping empty ones. */
export function msg(...blocks) {
  return blocks.filter((b) => b !== null && b !== undefined && b !== false && b !== '').join('\n\n');
}

export const T = {
  BANNED: msg(title('⛔️', 'حساب شما مسدود شده'), 'برای پیگیری با پشتیبانی در تماس باشید.'),
  COMING_SOON: msg(title('🚧', 'به‌زودی'), 'این بخش به‌زودی فعال می‌شود.'),
  CANCELLED: '✖️ عملیات لغو شد.',
  BACK_TO_MAIN: '🏠 منوی اصلی',
  EXPIRED: '⌛️ این درخواست منقضی شده. لطفاً دوباره شروع کنید.',
  ERROR: msg(title('⚠️', 'خطای موقت'), 'مشکلی پیش آمد و عملیات انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.'),
  UNKNOWN: '✨ منو به‌روز شد. از دکمه‌های پایین صفحه استفاده کنید.',
  NOT_ADMIN: '⛔️ این بخش فقط برای ادمین‌هاست.',
};
