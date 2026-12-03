// Admin home, stats and audit log.

import { esc, faDateTime, num } from '../../core/format.js';
import { formatUsdt } from '../../core/money.js';
import { recent } from '../../services/audit.js';
import { countPending } from '../../services/payments.js';
import { countPending as countPendingMedia } from '../../services/media.js';
import { overview } from '../../services/stats.js';
import { B, hint, ikb, msg, row, title } from '../ui.js';

export async function homeView(c) {
  const [pending, mediaPending] = await Promise.all([countPending(), countPendingMedia()]);
  const rows = [
    [[`🗂 بررسی رسانه‌ها${mediaPending ? ` (${mediaPending})` : ''}`, 'Amq', mediaPending ? 'primary' : undefined], ['📣 کمپین‌ها', 'Acp']],
    [['📈 گزارش جذب نمایش‌دهنده', 'Aacq'], ['🛡 صف پروکسی', 'Axq']],
    [['⚙️ تنظیمات کل', 'As:global:-'], ['📦 نوع تبلیغ', 'Aat']],
    [['🎯 تنظیمات کمپین', 'Ac'], [`🏦 درخواست‌ها${pending ? ` (${pending})` : ''}`, 'Ap:0']],
    [['🔎 جستجوی کاربر', 'Asr'], ['📋 لیست کاربران', 'Al:0']],
    [['💰 اصلاح موجودی', 'Aadj'], ['📣 پیام همگانی', 'Ab']],
    [['📊 آمار', 'Ast'], ['🧾 گزارش تغییرات', 'Alog']],
  ];
  if (c.isOwner) rows.push([['👮 مدیریت ادمین‌ها', 'Ad']]);
  return {
    text: msg(
      title('👑', 'پنل مدیریت'),
      row('👤 ادمین', `${esc(c.from.first_name || '')}${c.isOwner ? ' (مالک)' : ''}`),
      pending ? `🔔 <b>${pending}</b> درخواست مالی در انتظار بررسی است.` : null,
      mediaPending ? `🗂 <b>${mediaPending}</b> رسانه در انتظار بررسی است.` : null,
      'یک بخش را انتخاب کنید 👇',
    ),
    extra: { reply_markup: ikb(rows) },
  };
}

export const backHome = ['🔙 پنل مدیریت', 'Ah'];

async function home(c) {
  await c.clearState();
  const v = await homeView(c);
  if (c.cb) {
    await c.toast();
    await c.show(v.text, v.extra);
  } else await c.reply(v.text, v.extra);
}

async function stats(c) {
  const s = await overview();
  await c.toast();
  await c.show(
    msg(
      title('📊', 'آمار ربات'),
      [
        '<b>👥 کاربران</b>',
        row('کل کاربران', `<b>${num(s.users)}</b>`),
        row('عضو جدید امروز', num(s.newToday)),
        row('عضو جدید ۷ روز', num(s.newWeek)),
        row('فعال ۲۴ ساعت', num(s.activeDay)),
        row('مسدود', num(s.banned)),
      ].join('\n'),
      [
        '<b>💰 مالی</b>',
        row('موجودی قابل استفاده کاربران', formatUsdt(s.main)),
        row('در انتظار', formatUsdt(s.pending)),
        row('رزرو شده', formatUsdt(s.locked)),
        row('درآمد پلتفرم', `<b>${formatUsdt(s.revenue)}</b>`),
        row('تعداد تراکنش‌ها', num(s.transactions)),
      ].join('\n'),
      ['<b>🏦 درخواست‌های در انتظار</b>', row('واریز', num(s.pendingDeposits)), row('برداشت', num(s.pendingWithdrawals))].join('\n'),
    ),
    { reply_markup: ikb([[['🔄 به‌روزرسانی', 'Ast']], [backHome]]) },
  );
}

const ACTIONS = {
  setting_set: '⚙️ تغییر تنظیم',
  setting_clear: '↩️ حذف تنظیم',
  balance_adjust: '💰 اصلاح موجودی',
  admin_add: '➕ افزودن ادمین',
  admin_remove: '➖ حذف ادمین',
  user_ban: '🚫 مسدودسازی',
  user_unban: '✅ رفع مسدودی',
  deposit_approve: '💵 تایید واریز',
  deposit_reject: '❌ رد واریز',
  withdraw_approve: '🏧 تایید برداشت',
  withdraw_reject: '❌ رد برداشت',
  broadcast: '📣 پیام همگانی',
  media_approve: '🗂 تایید رسانه',
  media_reject: '⛔️ رد رسانه',
  campaign_create: '📣 کمپین جدید',
  campaign_status: '📣 تغییر وضعیت کمپین',
};

async function auditLog(c) {
  const rows = await recent(12);
  const lines = rows.map((r) => {
    const who = r.first_name ? esc(r.first_name) : `<code>${r.actor_tg_id}</code>`;
    const change = r.action === 'setting_set' ? ` → <code>${esc(JSON.stringify(r.after?.value ?? null).slice(0, 60))}</code>` : '';
    const reason = r.reason ? `\n      📝 ${esc(r.reason.slice(0, 80))}` : '';
    return `${ACTIONS[r.action] || esc(r.action)} · ${who}\n      <code>${esc(r.target)}</code>${change}\n      🕒 ${faDateTime(r.created_at)}${reason}`;
  });
  await c.toast();
  await c.show(msg(title('🧾', 'گزارش تغییرات اخیر'), lines.length ? lines.join('\n\n') : '📭 هنوز تغییری ثبت نشده.', hint('۱۲ مورد آخر')), {
    reply_markup: ikb([[['🔄 به‌روزرسانی', 'Alog']], [backHome]]),
  });
}

export function register(r) {
  r.command('admin', home, { admin: true });
  r.button(B.ADMIN, home, { admin: true });
  r.callback('Ah', home);
  r.callback('Ast', stats);
  r.callback('Alog', auditLog);
}
