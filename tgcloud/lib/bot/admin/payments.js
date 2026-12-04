// Admin: review deposit and withdrawal requests.

import { PAGE_SIZE } from '../../config.js';
import { clip, esc, fullName } from '../../core/format.js';
import { formatUsdt } from '../../core/money.js';
import { PaymentError, approveDeposit, approveWithdraw, countPending, getRequest, listPending, rejectDeposit, rejectWithdraw } from '../../services/payments.js';
import { getById } from '../../services/users.js';
import { balances } from '../../services/wallet.js';
import { adminRequestKb, requestText } from '../notify.js';
import { cancelKb, hint, ikb, mainKb, msg, pagerRow, replyKb, row, title } from '../ui.js';
import { isValidTxid } from '../../core/adtypes.js';
import { backHome } from './panel.js';

const NO_NOTE = '➖ بدون توضیح';

async function list(c, [page]) {
  const total = await countPending();
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const rows = (await listPending({ limit: PAGE_SIZE, offset: p * PAGE_SIZE })).map((r) => [
    [clip(`${r.kind === 'deposit' ? '💵' : '🏧'} #${r.id} · ${formatUsdt(r.amount)} · ${fullName(r)}`, 56), `Apv:${r.id}`],
  ]);
  rows.push(pagerRow('Ap', p, pages));
  rows.push([['🔄 به‌روزرسانی', `Ap:${p}`], backHome]);
  await c.toast();
  await c.show(
    msg(title('🏦', 'درخواست‌های مالی در انتظار'), total ? row('📌 تعداد', `<b>${total}</b>`) : '✅ درخواستی در انتظار بررسی نیست.', total ? hint('قدیمی‌ترین‌ها اول.') : null),
    { reply_markup: ikb(rows) },
  );
}

async function view(c, [id]) {
  const req = await getRequest(Number(id));
  if (!req) return c.toast('درخواست پیدا نشد', true);
  const user = await getById(req.user_id);
  const bal = await balances(req.user_id);
  await c.toast();
  await c.show(msg(requestText(req, user, { forAdmin: true }), row('💰 موجودی فعلی کاربر', formatUsdt(bal.main))), {
    reply_markup: { inline_keyboard: [...adminRequestKb(req).inline_keyboard, [{ text: '🔙 لیست درخواست‌ها', callback_data: 'Ap:0' }]] },
  });
}

async function notifyUser(c, req) {
  const approved = req.status === 'approved';
  const isDep = req.kind === 'deposit';
  const head = isDep ? (approved ? '✅ واریز شما تایید شد' : '❌ درخواست واریز رد شد') : approved ? '✅ برداشت شما انجام شد' : '❌ درخواست برداشت رد شد';
  const extra = isDep
    ? approved
      ? `💰 ${formatUsdt(req.amount)} به کیف پول شما اضافه شد.`
      : null
    : approved
      ? `📤 ${formatUsdt(Number(req.amount) - Number(req.fee))} به آدرس شما ارسال شد.`
      : '↩️ مبلغ رزرو شده به موجودی شما برگشت.';
  await c.io.trySend(req.tg_id, msg(`<b>${head}</b>`, extra, requestText(req)));
}

async function approve(c, [id]) {
  const req0 = await getRequest(Number(id));
  if (!req0) return c.toast('درخواست پیدا نشد', true);
  if (req0.kind === 'withdraw') {
    // Phase 1: the admin pays on-chain first, then records the transaction hash.
    if (req0.status !== 'pending') {
      await c.toast('این درخواست قبلاً بررسی شده است', true);
      return refresh(c, req0.id);
    }
    await c.setState('admin.wd_tx', { id: req0.id, messageId: c.cb?.message?.message_id ?? null });
    await c.toast();
    await c.reply(
      msg(
        `🏧 برداشت <code>#${req0.id}</code>`,
        `1️⃣ مبلغ <b>${formatUsdt(Number(req0.amount) - Number(req0.fee))}</b> را از کیف پول پلتفرم به آدرس کاربر بفرستید.`,
        '2️⃣ بعد <b>کد تراکنش (TX hash)</b> را همین‌جا بفرستید تا برداشت ثبت و به کاربر اطلاع داده شود.',
      ),
      { reply_markup: cancelKb('TX hash') },
    );
    return;
  }
  let req;
  try {
    req = req0.kind === 'deposit' ? await approveDeposit(req0.id, c.from.id) : await approveWithdraw(req0.id, c.from.id);
  } catch (e) {
    if (e instanceof PaymentError) {
      await c.toast(e.message, true);
      return refresh(c, req0.id);
    }
    throw e;
  }
  await c.toast('✅ تایید شد');
  await refresh(c, req.id, `✅ تایید شد توسط ${esc(c.from.first_name || '')}`);
  await notifyUser(c, req);
}

async function refresh(c, id, banner = null) {
  const req = await getRequest(id);
  const user = await getById(req.user_id);
  await c.show(msg(banner ? `<b>${banner}</b>` : null, requestText(req, user, { forAdmin: true })), { reply_markup: adminRequestKb(req) });
}

async function rejectAsk(c, [id]) {
  const req = await getRequest(Number(id));
  if (!req) return c.toast('درخواست پیدا نشد', true);
  if (req.status !== 'pending') {
    await c.toast('این درخواست قبلاً بررسی شده است', true);
    return refresh(c, req.id);
  }
  await c.setState('admin.reject', { id: req.id, messageId: c.cb?.message?.message_id ?? null });
  await c.toast();
  await c.reply(msg(`📝 دلیل رد درخواست <code>#${req.id}</code> را بنویسید:`, hint('این توضیح برای کاربر فرستاده می‌شود.')), {
    reply_markup: replyKb([[NO_NOTE], ['✖️ انصراف']], { placeholder: 'دلیل رد' }),
  });
}

async function rejectWithNote(c) {
  const note = c.message.text === NO_NOTE ? '' : String(c.message.text || '').trim().slice(0, 300);
  const { id, messageId } = c.data;
  await c.clearState();
  const req0 = await getRequest(id);
  let req;
  try {
    req = req0.kind === 'deposit' ? await rejectDeposit(id, c.from.id, note) : await rejectWithdraw(id, c.from.id, note);
  } catch (e) {
    if (e instanceof PaymentError) return c.reply(`⚠️ ${esc(e.message)}`, { reply_markup: mainKb(true) });
    throw e;
  }
  await c.reply(`❌ درخواست <code>#${id}</code> رد شد.`, { reply_markup: mainKb(true) });
  const user = await getById(req.user_id);
  const text = msg(`<b>❌ رد شد توسط ${esc(c.from.first_name || '')}</b>`, requestText(req, user, { forAdmin: true }));
  if (messageId) await c.io.edit(c.chatId, messageId, text, { reply_markup: adminRequestKb(req) });
  else await c.reply(text, { reply_markup: adminRequestKb(req) });
  await notifyUser(c, req);
}

async function withdrawTx(c) {
  const tx = String(c.message.text || '').trim();
  const { id, messageId } = c.data;
  const req0 = await getRequest(id);
  if (!req0 || req0.kind !== 'withdraw') {
    await c.clearState();
    return c.reply('درخواست پیدا نشد.', { reply_markup: mainKb(true) });
  }
  if (!isValidTxid(req0.network, tx)) {
    return c.reply(req0.network !== 'bep20' ? '⚠️ کد تراکنش TRON باید ۶۴ کاراکتر هگز باشد. دوباره بفرستید یا انصراف بزنید.' : '⚠️ کد تراکنش BEP20 باید با 0x شروع شود و ۶۶ کاراکتر باشد. دوباره بفرستید یا انصراف بزنید.');
  }
  await c.clearState();
  let req;
  try {
    req = await approveWithdraw(id, c.from.id, tx);
  } catch (e) {
    if (e instanceof PaymentError) return c.reply(`⚠️ ${esc(e.message)}`, { reply_markup: mainKb(true) });
    throw e;
  }
  await c.reply(`✅ برداشت <code>#${id}</code> پرداخت‌شده ثبت شد.`, { reply_markup: mainKb(true) });
  const user = await getById(req.user_id);
  const text = msg(`<b>✅ پرداخت شد توسط ${esc(c.from.first_name || '')}</b>`, requestText(req, user, { forAdmin: true }));
  if (messageId) await c.io.edit(c.chatId, messageId, text, { reply_markup: adminRequestKb(req) });
  else await c.reply(text, { reply_markup: adminRequestKb(req) });
  await notifyUser(c, req);
}

export function register(r) {
  r.state('admin.wd_tx', withdrawTx, { admin: true });
  r.callback('Ap', list);
  r.callback('Apv', view);
  r.callback('Apa', approve);
  r.callback('Apr', rejectAsk);
  r.state('admin.reject', rejectWithNote, { admin: true });
}

