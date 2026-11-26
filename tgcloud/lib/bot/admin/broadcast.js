// Admin: broadcast a message (any type) to every active user, in batches.

import { num } from '../../core/format.js';
import { audit } from '../../services/audit.js';
import { createBroadcast, getBroadcast, runBatch, setStatus } from '../../services/broadcasts.js';
import { cancelKb, confirmKb, hint, ikb, mainKb, msg, row, title } from '../ui.js';
import { backHome } from './panel.js';

async function start(c) {
  await c.setState('admin.broadcast', {});
  await c.toast();
  await c.reply(
    msg(title('📣', 'پیام همگانی'), 'پیامی که می‌خواهید برای همه کاربران ارسال شود را بفرستید.', hint('متن، عکس، ویدیو، فایل یا پیام فوروارد شده؛ دقیقاً همان پیام کپی می‌شود.')),
    { reply_markup: cancelKb('پیام همگانی') },
  );
}

async function draft(c) {
  const b = await createBroadcast(c.from.id, c.chatId, c.message.message_id);
  await c.clearState();
  await c.reply('👀 پیش‌نمایش پیام:', { reply_markup: mainKb(true) });
  await c.io.call('copyMessage', { chat_id: c.chatId, from_chat_id: c.chatId, message_id: c.message.message_id });
  await c.reply(
    msg(title('📣', 'تایید ارسال همگانی'), row('👥 گیرندگان', `<b>${num(b.total)}</b> کاربر فعال`), hint('کاربرانی که اطلاعیه‌ها را خاموش کرده یا مسدود هستند پیام نمی‌گیرند.'), '❓ ارسال شود؟'),
    { reply_markup: confirmKb(`Abs:${b.id}`, `Abx:${b.id}`, '🚀 شروع ارسال', '❌ لغو') },
  );
}

function progressText(b) {
  const done = b.sent + b.failed;
  const pct = b.total ? Math.min(100, Math.round((done / b.total) * 100)) : 100;
  const bar = '🟩'.repeat(Math.round(pct / 10)) + '⬜️'.repeat(10 - Math.round(pct / 10));
  return msg(
    title('📣', b.status === 'done' ? 'ارسال همگانی تمام شد' : 'در حال ارسال همگانی'),
    `${bar} ${pct}٪`,
    [row('✅ ارسال شده', num(b.sent)), row('⚠️ ناموفق', num(b.failed)), row('👥 کل', num(b.total))].join('\n'),
    b.status === 'done' ? null : hint('برای ارسال دسته بعدی دکمه زیر را بزنید.'),
  );
}

async function send(c, [id]) {
  const b0 = await getBroadcast(Number(id));
  if (!b0 || b0.status === 'cancelled') return c.toast('این ارسال لغو شده است', true);
  if (b0.status === 'done') {
    await c.toast('ارسال قبلاً تمام شده');
    return c.show(progressText(b0), { reply_markup: ikb([[backHome]]) });
  }
  if (b0.status === 'draft') await audit(c.from.id, 'broadcast', `broadcast:${b0.id}`, null, { total: b0.total });
  await c.toast('🚀 در حال ارسال…');
  const b = await runBatch(b0.id, (tgId) => c.io.tryCall('copyMessage', { chat_id: tgId, from_chat_id: b0.from_chat_id, message_id: b0.message_id }));
  const kb = b.status === 'done' ? ikb([[backHome]]) : ikb([[[`▶️ ارسال دسته بعدی`, `Abs:${b.id}`]], [['⏹ توقف', `Abx:${b.id}`]]]);
  await c.show(progressText(b), { reply_markup: kb });
}

async function cancel(c, [id]) {
  const b = await getBroadcast(Number(id));
  if (b && b.status !== 'done') await setStatus(b.id, 'cancelled');
  await c.toast('⏹ متوقف شد');
  await c.show(b && b.sent + b.failed > 0 ? msg('⏹ <b>ارسال متوقف شد.</b>', progressText({ ...b, status: 'done' })) : '❌ ارسال همگانی لغو شد.', {
    reply_markup: ikb([[backHome]]),
  });
}

export function register(r) {
  r.callback('Ab', start);
  r.callback('Abs', send);
  r.callback('Abx', cancel);
  r.state('admin.broadcast', draft, { admin: true, anyMessage: true });
}
