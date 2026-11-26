// Button labels, keyboards and the shared message layout.

import { esc } from '../core/format.js';

// ---------------------------------------------------------------- reply-keyboard buttons

export const B = {
  BACK: '🔙 برگشت',
  HOME: '🏠 منوی اصلی',
  CANCEL: '✖️ انصراف',
  // main menu
  AD_STATUS: '📊 اعلام وضعیت تبلیغ',
  ACTIVE_ADS: '🟢 تبلیغ‌های فعال',
  SUPPORT: '✉️ پشتیبانی',
  HISTORY: '📑 سوابق',
  FINANCE: '💳 امور مالی',
  HELP: '🧑‍🏫 راهنما',
  SETTINGS: '⚙️ تنظیمات',
  TOOLBOX: '🛠 جعبه ابزار',
  REFERRAL: '👥 زیرمجموعه‌گیری',
  PROFILE: '👤 پروفایل',
  MEDIA: '📡 رسانه‌های من',
  ADMIN: '👑 پنل مدیریت',
  // finance
  TRANSFER: '💸 انتقال وجه',
  BALANCE: '💰 موجودی',
  DEPOSIT: '💵 واریز وجه',
  WITHDRAW: '🏧 برداشت وجه',
  RATE_BOARD: '📈 تابلوی نرخ‌ها',
  MY_REQUESTS: '🧾 درخواست‌های من',
  CHARITY: '🕌 خیریه',
  CHECK: '📝 چک',
  // ad types
  AD_MEMBER: '👥 ممبری',
  AD_VIEW: '👁 ویویی',
  AD_BOT: '🤖 رباتی',
  AD_TOP: '🏆 نفرات برتر',
  // pickers
  PICK_USER: '👤 انتخاب کاربر از مخاطبین',
};

// ---------------------------------------------------------------- keyboards

export function replyKb(rows, { placeholder } = {}) {
  return {
    keyboard: rows.map((r) => r.map((b) => (typeof b === 'string' ? { text: b } : b))),
    resize_keyboard: true,
    is_persistent: true,
    ...(placeholder ? { input_field_placeholder: placeholder } : {}),
  };
}

export function mainKb(isAdmin) {
  const rows = [
    [B.AD_STATUS, B.ACTIVE_ADS],
    [B.SUPPORT, B.HISTORY, B.FINANCE],
    [B.HELP, B.SETTINGS, B.TOOLBOX],
    [B.REFERRAL, B.PROFILE],
    [B.MEDIA],
  ];
  if (isAdmin) rows.push([B.ADMIN]);
  return replyKb(rows, { placeholder: 'یک گزینه را انتخاب کنید 👇' });
}

export function financeKb() {
  return replyKb([
    [B.TRANSFER, B.BALANCE],
    [B.DEPOSIT, B.WITHDRAW],
    [B.RATE_BOARD, B.MY_REQUESTS],
    [B.CHARITY, B.CHECK],
    [B.BACK],
  ]);
}

export function adTypesKb() {
  return replyKb([[B.AD_BOT, B.AD_VIEW, B.AD_MEMBER], [B.AD_TOP], [B.BACK]]);
}

export function cancelKb(placeholder) {
  return replyKb([[B.CANCEL]], { placeholder });
}

/** A native "choose a user" button (returns users_shared) plus cancel. */
export function pickUserKb(requestId, placeholder) {
  return replyKb(
    [
      [{ text: B.PICK_USER, request_users: { request_id: requestId, user_is_bot: false, max_quantity: 1, request_name: true, request_username: true } }],
      [B.CANCEL],
    ],
    { placeholder },
  );
}

/** Inline keyboard from rows of [text, callbackData] pairs or { text, url } objects. */
export function ikb(rows) {
  return {
    inline_keyboard: rows
      .filter((r) => r && r.length)
      .map((r) => r.filter(Boolean).map((b) => (Array.isArray(b) ? { text: b[0], callback_data: b[1] } : b))),
  };
}

export function confirmKb(okData, noData, okText = '✅ تایید', noText = '❌ انصراف') {
  return ikb([[[okText, okData], [noText, noData]]]);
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

export const LINE = '━━━━━━━━━━━━━━━━';

/** Title block: «💰 <b>موجودی</b>» + divider. */
export function title(emoji, text) {
  return `${emoji} <b>${esc(text)}</b>\n${LINE}`;
}

/** A labelled row: «▫️ برچسب: مقدار». value is already-escaped HTML. */
export function row(label, value, bullet = '▫️') {
  return `${bullet} ${label}: ${value}`;
}

export function hint(text) {
  return `💡 <i>${text}</i>`;
}

/** Join blocks with blank lines, dropping empty ones. */
export function msg(...blocks) {
  return blocks.filter((b) => b !== null && b !== undefined && b !== false && b !== '').join('\n\n');
}

export const T = {
  BANNED: msg(title('⛔️', 'حساب شما مسدود شده'), 'برای پیگیری با پشتیبانی در تماس باشید.'),
  COMING_SOON: msg(title('🚧', 'به‌زودی'), 'این بخش در فاز بعدی فعال می‌شود.', hint('از منوی زیر بخش دیگری را انتخاب کنید.')),
  CANCELLED: '✖️ عملیات لغو شد.',
  BACK_TO_MAIN: '🏠 به منوی اصلی برگشتید.',
  EXPIRED: '⌛️ این درخواست منقضی شده. لطفاً دوباره شروع کنید.',
  ERROR: msg(title('⚠️', 'خطای موقت'), 'مشکلی پیش آمد و عملیات انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.'),
  UNKNOWN: '🤔 متوجه نشدم. لطفاً از دکمه‌های منو استفاده کنید.',
  NOT_ADMIN: '⛔️ این بخش فقط برای ادمین‌هاست.',
};
