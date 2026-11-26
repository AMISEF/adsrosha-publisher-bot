// Finance: balance, history, transfer, charity, rate board.

import { AD_TYPES } from '../../core/adtypes.js';
import { atUsername, esc, faDateTime, fullName } from '../../core/format.js';
import { InsufficientFunds, LedgerError } from '../../core/ledger_rules.js';
import { MoneyError, formatUsdt, parseUsdt } from '../../core/money.js';
import { PAGE_SIZE } from '../../config.js';
import { DuplicateTransaction, history, historyCount } from '../../services/ledger.js';
import { getSetting } from '../../services/settings.js';
import { findUser, getByTgId } from '../../services/users.js';
import { balances, donate, transfer } from '../../services/wallet.js';
import { B, T, cancelKb, confirmKb, financeKb, hint, ikb, msg, pagerRow, pickUserKb, row, title } from '../ui.js';
import { showMain } from './menu.js';

export const TX_LABELS = {
  transfer: '💸 انتقال وجه',
  charity: '🕌 خیریه',
  admin_adjust: '🛠 اصلاح ادمین',
  deposit: '💵 واریز',
  withdraw: '🏧 برداشت',
  withdraw_hold: '🔒 رزرو برداشت',
  withdraw_refund: '↩️ بازگشت برداشت',
};

export function balanceText(bal) {
  return msg(
    title('💰', 'موجودی کیف پول'),
    [
      row('✅ قابل استفاده', `<b>${formatUsdt(bal.main)}</b>`, ''),
      row('⏳ در انتظار تایید', formatUsdt(bal.pending), ''),
      row('🔒 رزرو شده', formatUsdt(bal.locked), ''),
    ].join('\n'),
    hint('مبلغ «رزرو شده» شامل برداشت‌های در حال بررسی است.'),
  );
}

async function finance(c) {
  const bal = await balances(c.user.id);
  await c.reply(
    msg(title('💳', 'امور مالی'), row('💰 موجودی قابل استفاده', `<b>${formatUsdt(bal.main)}</b>`), 'یک گزینه را انتخاب کنید 👇'),
    { reply_markup: financeKb() },
  );
}

async function showBalance(c) {
  await c.reply(balanceText(await balances(c.user.id)), {
    reply_markup: ikb([[['🔄 به‌روزرسانی', 'uB:refresh']], [['📑 سوابق تراکنش', 'uH:0']]]),
  });
}

async function refreshBalance(c) {
  await c.toast('🔄 به‌روز شد');
  await c.show(balanceText(await balances(c.user.id)), {
    reply_markup: ikb([[['🔄 به‌روزرسانی', 'uB:refresh']], [['📑 سوابق تراکنش', 'uH:0']]]),
  });
}

/** History page for any user (also used by the admin user card). */
export async function historyView(userId, page, prefix, backRow = null) {
  const total = await historyCount(userId);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const rows = await history(userId, { limit: PAGE_SIZE, offset: p * PAGE_SIZE });
  const lines = rows.map((r) => {
    const sign = r.amount > 0 ? '🟢 +' : '🔴 −';
    const where = r.account_kind === 'main' ? '' : r.account_kind === 'locked' ? ' (رزرو)' : ' (در انتظار)';
    return `${sign}<b>${formatUsdt(Math.abs(r.amount))}</b>${where}\n      ${TX_LABELS[r.kind] || esc(r.kind)} · ${faDateTime(r.created_at)}`;
  });
  const text = msg(
    title('📑', 'سوابق تراکنش'),
    lines.length ? lines.join('\n\n') : '📭 هنوز تراکنشی ثبت نشده است.',
    total ? hint(`مجموع ${total} ردیف`) : null,
  );
  return { text, extra: { reply_markup: ikb([pagerRow(prefix, p, pages), backRow]) } };
}

async function showHistory(c, page = 0) {
  const v = await historyView(c.user.id, page, 'uH');
  if (c.cb) {
    await c.toast();
    await c.show(v.text, v.extra);
  } else {
    await c.reply(v.text, v.extra);
  }
}

// ---------------------------------------------------------------- transfer

async function transferStart(c) {
  const bal = await balances(c.user.id);
  if (bal.main <= 0) {
    await c.reply(msg(title('💸', 'انتقال وجه'), '😕 موجودی قابل انتقال ندارید.', row('💰 موجودی', formatUsdt(bal.main))), { reply_markup: financeKb() });
    return;
  }
  await c.setState('transfer.recipient', {});
  await c.reply(
    msg(
      title('💸', 'انتقال وجه'),
      '👤 گیرنده را مشخص کنید:',
      ['• آیدی عددی کاربر را بفرستید', '• یا یوزرنیم او (مثل @username)', '• یا با دکمه زیر از مخاطبین انتخاب کنید'].join('\n'),
      hint('گیرنده باید قبلاً ربات را استارت کرده باشد.'),
    ),
    { reply_markup: pickUserKb(1, 'آیدی عددی یا @یوزرنیم') },
  );
}

async function transferRecipient(c) {
  const m = c.message;
  let recipient = null;
  if (m.users_shared?.users?.length) recipient = await getByTgId(m.users_shared.users[0].user_id);
  else if (m.text) recipient = await findUser(m.text);
  else {
    await c.reply('✍️ لطفاً آیدی عددی یا یوزرنیم گیرنده را بفرستید.');
    return;
  }
  if (!recipient) {
    await c.reply(msg('🔍 کاربر پیدا نشد.', 'این کاربر هنوز عضو ربات نشده یا آیدی اشتباه است. دوباره بفرستید یا «✖️ انصراف» را بزنید.'));
    return;
  }
  if (recipient.tg_id === c.user.tg_id) {
    await c.reply('🙃 نمی‌توانید به خودتان انتقال بدهید. گیرنده دیگری وارد کنید.');
    return;
  }
  if (recipient.is_banned) {
    await c.reply('⛔️ حساب این کاربر مسدود است و امکان انتقال به او وجود ندارد.');
    return;
  }
  const [bal, min] = await Promise.all([balances(c.user.id), getSetting('transfer.min')]);
  await c.setState('transfer.amount', { to: recipient.tg_id });
  await c.reply(
    msg(
      title('💸', 'انتقال وجه'),
      [
        row('👤 گیرنده', `<b>${esc(fullName(recipient))}</b>`, ''),
        row('🔗 یوزرنیم', esc(atUsername(recipient.username)), ''),
        row('🆔 آیدی', `<code>${recipient.tg_id}</code>`, ''),
      ].join('\n'),
      row('💰 موجودی قابل انتقال', `<b>${formatUsdt(bal.main)}</b>`),
      min > 0 ? row('📉 حداقل انتقال', formatUsdt(min)) : null,
      '✍️ مبلغ انتقال را به USDT وارد کنید:',
      hint('مثال: 2.5'),
    ),
    { reply_markup: cancelKb('مبلغ به USDT') },
  );
}

async function transferAmount(c) {
  let amount;
  try {
    amount = parseUsdt(c.message.text || '', { allowZero: false });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    await c.reply(`⚠️ ${e.message}. دوباره وارد کنید.`);
    return;
  }
  const [bal, min, recipient] = await Promise.all([balances(c.user.id), getSetting('transfer.min'), getByTgId(c.data.to)]);
  if (!recipient) {
    await c.clearState();
    await showMain(c, '🔍 گیرنده دیگر پیدا نمی‌شود. عملیات لغو شد.');
    return;
  }
  if (min > 0 && amount < min) {
    await c.reply(`📉 حداقل مبلغ انتقال ${formatUsdt(min)} است. مبلغ بیشتری وارد کنید.`);
    return;
  }
  if (amount > bal.main) {
    await c.reply(msg('😕 موجودی کافی نیست.', row('💰 موجودی شما', formatUsdt(bal.main)), 'مبلغ کمتری وارد کنید.'));
    return;
  }
  await c.setState('transfer.confirm', { to: recipient.tg_id, amount, key: `transfer:${c.user.tg_id}:${crypto.randomUUID()}` });
  await c.reply(
    msg(
      title('🧾', 'تایید انتقال'),
      [
        row('👤 گیرنده', `<b>${esc(fullName(recipient))}</b> (${esc(atUsername(recipient.username))})`, ''),
        row('🆔 آیدی', `<code>${recipient.tg_id}</code>`, ''),
        row('💵 مبلغ', `<b>${formatUsdt(amount)}</b>`, ''),
        row('💰 موجودی بعد از انتقال', formatUsdt(bal.main - amount), ''),
      ].join('\n'),
      '❓ آیا انتقال را تایید می‌کنید؟',
    ),
    { reply_markup: confirmKb('uT:ok', 'uT:no') },
  );
}

async function transferConfirm(c, [answer]) {
  const data = await c.claimState('transfer.confirm');
  if (!data) {
    await c.toast(T.EXPIRED, true);
    return;
  }
  await c.toast();
  if (answer !== 'ok') {
    await c.show('❌ انتقال لغو شد.');
    await showMain(c);
    return;
  }
  const recipient = await getByTgId(data.to);
  try {
    await transfer(c.user, recipient, data.amount, data.key);
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.show('❌ موجودی کافی نیست. انتقال انجام نشد.');
    if (e instanceof DuplicateTransaction) return c.show('ℹ️ این انتقال قبلاً انجام شده است.');
    if (e instanceof LedgerError) return c.show(`❌ ${esc(e.message)}`);
    throw e;
  }
  const bal = await balances(c.user.id);
  await c.show(
    msg(
      title('✅', 'انتقال انجام شد'),
      [row('💵 مبلغ', `<b>${formatUsdt(data.amount)}</b>`), row('👤 به', `${esc(fullName(recipient))} (<code>${recipient.tg_id}</code>)`), row('💰 موجودی فعلی', formatUsdt(bal.main))].join('\n'),
    ),
  );
  await showMain(c);
  await c.io.trySend(
    recipient.tg_id,
    msg(
      title('💸', 'واریز به کیف پول'),
      [row('💵 مبلغ', `<b>${formatUsdt(data.amount)}</b>`), row('👤 از طرف', `${esc(fullName(c.user))} (<code>${c.user.tg_id}</code>)`)].join('\n'),
    ),
  );
}

// ---------------------------------------------------------------- charity

async function charityStart(c) {
  const bal = await balances(c.user.id);
  if (bal.main <= 0) {
    await c.reply(msg(title('🕌', 'خیریه'), '😕 موجودی قابل استفاده ندارید.'), { reply_markup: financeKb() });
    return;
  }
  await c.setState('charity.amount', {});
  await c.reply(
    msg(
      title('🕌', 'خیریه'),
      'مبلغی که می‌خواهید به صندوق خیریه اهدا کنید را به USDT وارد کنید:',
      row('💰 موجودی قابل استفاده', `<b>${formatUsdt(bal.main)}</b>`),
      hint('هر مبلغی، هرچقدر کوچک، ارزشمند است 🤍'),
    ),
    { reply_markup: cancelKb('مبلغ به USDT') },
  );
}

async function charityAmount(c) {
  let amount;
  try {
    amount = parseUsdt(c.message.text || '', { allowZero: false });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    await c.reply(`⚠️ ${e.message}. دوباره وارد کنید.`);
    return;
  }
  const bal = await balances(c.user.id);
  if (amount > bal.main) {
    await c.reply(msg('😕 موجودی کافی نیست.', row('💰 موجودی شما', formatUsdt(bal.main)), 'مبلغ کمتری وارد کنید.'));
    return;
  }
  await c.setState('charity.confirm', { amount, key: `charity:${c.user.tg_id}:${crypto.randomUUID()}` });
  await c.reply(msg(title('🧾', 'تایید اهدا'), row('💵 مبلغ', `<b>${formatUsdt(amount)}</b>`), '❓ آیا اهدا را تایید می‌کنید؟'), {
    reply_markup: confirmKb('uC:ok', 'uC:no'),
  });
}

async function charityConfirm(c, [answer]) {
  const data = await c.claimState('charity.confirm');
  if (!data) {
    await c.toast(T.EXPIRED, true);
    return;
  }
  await c.toast();
  if (answer !== 'ok') {
    await c.show('❌ اهدا لغو شد.');
    await showMain(c);
    return;
  }
  try {
    await donate(c.user, data.amount, data.key);
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.show('❌ موجودی کافی نیست.');
    if (e instanceof DuplicateTransaction) return c.show('ℹ️ این اهدا قبلاً ثبت شده است.');
    throw e;
  }
  await c.show(msg(title('✅', 'اهدا انجام شد'), `${formatUsdt(data.amount)} به صندوق خیریه اهدا شد.`, 'از همراهی شما سپاسگزاریم 🤍'));
  await showMain(c);
}

// ---------------------------------------------------------------- rate board

async function rateBoard(c) {
  const tiers = await getSetting('publisher.tiers');
  const mine = c.user.publisher_tier || tiers[0];
  const blocks = [];
  for (const [code, ad] of Object.entries(AD_TYPES)) {
    const rates = await getSetting('publisher.rate', { adType: code });
    const lines = tiers.filter((t) => t in rates).map((t) => `${t === mine ? '👉' : '▫️'} ${esc(t)}: <b>${formatUsdt(rates[t])}</b>`);
    if (lines.length) blocks.push(`${ad.emoji} <b>${ad.label}</b> <i>(${ad.unit})</i>\n${lines.join('\n')}`);
  }
  await c.reply(
    msg(
      title('📈', 'تابلوی نرخ‌ها'),
      row('🏅 سطح شما', `<b>${esc(mine || '—')}</b>`),
      blocks.length ? blocks.join('\n\n') : '📭 نرخ‌ها هنوز اعلام نشده است.',
    ),
  );
}

export function register(r) {
  r.button(B.FINANCE, finance);
  r.button(B.BALANCE, showBalance);
  r.button(B.HISTORY, (c) => showHistory(c, 0));
  r.callback('uH', (c, [page]) => showHistory(c, Number(page) || 0));
  r.callback('uB', refreshBalance);
  r.button(B.TRANSFER, transferStart);
  r.state('transfer.recipient', transferRecipient);
  r.state('transfer.amount', transferAmount);
  r.state('transfer.confirm', (c) => c.reply('👆 لطفاً با دکمه‌های «تایید» یا «انصراف» پیام بالا پاسخ دهید.'));
  r.callback('uT', transferConfirm);
  r.button(B.CHARITY, charityStart);
  r.state('charity.amount', charityAmount);
  r.state('charity.confirm', (c) => c.reply('👆 لطفاً با دکمه‌های «تایید» یا «انصراف» پیام بالا پاسخ دهید.'));
  r.callback('uC', charityConfirm);
  r.button(B.RATE_BOARD, rateBoard);
}

