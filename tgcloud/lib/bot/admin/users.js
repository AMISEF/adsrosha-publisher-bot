// Admin: find users, user card, ban/unban, balance adjustment, history, direct message.

import { PAGE_SIZE } from '../../config.js';
import { atUsername, clip, esc, faDate, faDateTime, fullName, num } from '../../core/format.js';
import { InsufficientFunds } from '../../core/ledger_rules.js';
import { MoneyError, formatUsdt, parseUsdt } from '../../core/money.js';
import { isAdmin, isOwner } from '../../services/admins.js';
import { audit } from '../../services/audit.js';
import { DuplicateTransaction } from '../../services/ledger.js';
import { countReferrals, countUsers, findUser, getById, getByTgId, listUsers, searchUsers, setBanned } from '../../services/users.js';
import { adminAdjust, balances } from '../../services/wallet.js';
import { historyView } from '../user/wallet.js';
import { cancelKb, confirmKb, hint, ikb, mainKb, msg, pagerRow, pickUserKb, row, title } from '../ui.js';
import { backHome } from './panel.js';

function userButton(u) {
  return [[clip(`${u.is_banned ? '🚫 ' : ''}${fullName(u)} · ${u.username ? '@' + u.username : u.tg_id}`, 56), `Au:${u.tg_id}`]];
}

export async function cardView(u) {
  const [bal, refs, admin] = await Promise.all([balances(u.id), countReferrals(u), isAdmin(u.tg_id)]);
  const referrer = u.referrer_id ? await getById(u.referrer_id) : null;
  const text = msg(
    title('👤', 'پرونده کاربر'),
    [
      row('📝 نام', `<b>${esc(fullName(u))}</b>`, ''),
      row('🔗 یوزرنیم', esc(atUsername(u.username)), ''),
      row('🆔 آیدی', `<code>${u.tg_id}</code>`, ''),
      row('🏅 سطح', esc(u.publisher_tier || 'پیش‌فرض'), ''),
      row('📅 عضویت', faDate(u.created_at), ''),
      row('🕒 آخرین فعالیت', faDateTime(u.last_seen_at), ''),
      row('👥 زیرمجموعه‌ها', num(refs), ''),
      referrer ? row('🤝 معرف', `${esc(fullName(referrer))} (<code>${referrer.tg_id}</code>)`, '') : null,
      row('📌 وضعیت', u.is_banned ? '🚫 مسدود' : '✅ فعال', ''),
      admin ? row('👑 نقش', isOwner(u.tg_id) ? 'مالک' : 'ادمین', '') : null,
    ]
      .filter(Boolean)
      .join('\n'),
    ['<b>💰 کیف پول</b>', row('قابل استفاده', `<b>${formatUsdt(bal.main)}</b>`), row('در انتظار', formatUsdt(bal.pending)), row('رزرو شده', formatUsdt(bal.locked))].join('\n'),
  );
  const rows = [
    [['💰 اصلاح موجودی', `Aua:${u.tg_id}`], ['📑 تراکنش‌ها', `Auh:${u.tg_id}:0`]],
    [['✉️ ارسال پیام', `Aum:${u.tg_id}`], admin ? null : [u.is_banned ? '✅ رفع مسدودی' : '🚫 مسدود کردن', `Aub:${u.tg_id}`]],
    [['🔙 لیست کاربران', 'Al:0'], backHome],
  ];
  return { text, extra: { reply_markup: ikb(rows) } };
}

async function card(c, [tgId]) {
  const u = await getByTgId(Number(tgId));
  if (!u) return c.toast('کاربر پیدا نشد', true);
  await c.toast();
  const v = await cardView(u);
  await c.show(v.text, v.extra);
}

async function list(c, [page]) {
  const total = await countUsers();
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const p = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  const rows = (await listUsers({ limit: PAGE_SIZE, offset: p * PAGE_SIZE })).map(userButton);
  rows.push(pagerRow('Al', p, pages));
  rows.push([['🔎 جستجو', 'Asr'], backHome]);
  await c.toast();
  await c.show(msg(title('📋', 'لیست کاربران'), row('👥 تعداد کل', `<b>${num(total)}</b>`), hint('جدیدترین‌ها اول. روی هر کاربر بزنید تا پرونده‌اش باز شود.')), {
    reply_markup: ikb(rows),
  });
}

async function searchPrompt(c) {
  await c.setState('admin.search', {});
  await c.toast();
  await c.reply(msg('🔎 آیدی عددی، یوزرنیم یا بخشی از نام کاربر را بفرستید:', hint('یا با دکمه زیر از مخاطبین انتخاب کنید.')), {
    reply_markup: pickUserKb(2, 'آیدی، @یوزرنیم یا نام'),
  });
}

async function searchText(c) {
  const m = c.message;
  let found = [];
  if (m.users_shared?.users?.length) {
    const u = await getByTgId(m.users_shared.users[0].user_id);
    if (u) found = [u];
  } else if (m.text) {
    const exact = await findUser(m.text);
    found = exact ? [exact] : await searchUsers(m.text, PAGE_SIZE);
  }
  if (!found.length) return c.reply('🔍 کاربری پیدا نشد. دوباره جستجو کنید یا «✖️ انصراف» را بزنید.');
  await c.clearState();
  await c.reply('🔎 نتیجه جستجو:', { reply_markup: mainKb(true) });
  if (found.length === 1) {
    const v = await cardView(found[0]);
    return c.reply(v.text, v.extra);
  }
  await c.reply(msg(title('🔎', `${found.length} کاربر پیدا شد`), 'یکی را انتخاب کنید 👇'), { reply_markup: ikb([...found.map(userButton), [backHome]]) });
}

async function toggleBan(c, [tgId]) {
  const u = await getByTgId(Number(tgId));
  if (!u) return c.toast('کاربر پیدا نشد', true);
  if (await isAdmin(u.tg_id)) return c.toast('ادمین‌ها را نمی‌توان مسدود کرد', true);
  await setBanned(u.id, !u.is_banned);
  await audit(c.from.id, u.is_banned ? 'user_unban' : 'user_ban', `user:${u.tg_id}`);
  await c.toast(u.is_banned ? '✅ رفع مسدودی شد' : '🚫 کاربر مسدود شد');
  const v = await cardView(await getByTgId(u.tg_id));
  await c.show(v.text, v.extra);
  await c.io.trySend(u.tg_id, u.is_banned ? '✅ حساب شما فعال شد. برای شروع /start را بزنید.' : '⛔️ حساب شما توسط مدیریت مسدود شد.');
}

async function userHistory(c, [tgId, page]) {
  const u = await getByTgId(Number(tgId));
  if (!u) return c.toast('کاربر پیدا نشد', true);
  const v = await historyView(u.id, Number(page) || 0, `Auh:${u.tg_id}`, [['🔙 پرونده کاربر', `Au:${u.tg_id}`]]);
  await c.toast();
  await c.show(msg(`👤 <b>${esc(fullName(u))}</b> (<code>${u.tg_id}</code>)`, v.text), v.extra);
}

// ---------------------------------------------------------------- balance adjustment

async function adjustStart(c) {
  await c.setState('admin.adjust.user', {});
  await c.toast();
  await c.reply('💰 آیدی عددی یا یوزرنیم کاربر را بفرستید:', { reply_markup: pickUserKb(3, 'آیدی یا @یوزرنیم') });
}

async function adjustFor(c, [tgId]) {
  const u = await getByTgId(Number(tgId));
  if (!u) return c.toast('کاربر پیدا نشد', true);
  await c.toast();
  await askAdjustAmount(c, u);
}

async function askAdjustAmount(c, u) {
  const bal = await balances(u.id);
  await c.setState('admin.adjust.amount', { tgId: u.tg_id });
  await c.reply(
    msg(
      title('💰', 'اصلاح موجودی'),
      [row('👤 کاربر', `${esc(fullName(u))} (<code>${u.tg_id}</code>)`), row('💰 موجودی فعلی', `<b>${formatUsdt(bal.main)}</b>`)].join('\n'),
      '✍️ مبلغ را بفرستید: مثبت برای افزایش، منفی برای کاهش.',
      hint('مثال: 5 یا -2.5'),
    ),
    { reply_markup: cancelKb('مثلاً 5 یا -2.5') },
  );
}

async function adjustUser(c) {
  const m = c.message;
  const u = m.users_shared?.users?.length ? await getByTgId(m.users_shared.users[0].user_id) : await findUser(m.text || '');
  if (!u) return c.reply('🔍 کاربر پیدا نشد. دوباره بفرستید یا «✖️ انصراف» را بزنید.');
  await askAdjustAmount(c, u);
}

async function adjustAmount(c) {
  let amount;
  try {
    amount = parseUsdt(c.message.text || '', { allowNegative: true, allowZero: false });
  } catch (e) {
    if (!(e instanceof MoneyError)) throw e;
    return c.reply(`⚠️ ${e.message}. دوباره بفرستید.`);
  }
  await c.setState('admin.adjust.reason', { ...c.data, amount });
  await c.reply('📝 دلیل این اصلاح را بنویسید (در گزارش تغییرات ثبت می‌شود):', { reply_markup: cancelKb('دلیل') });
}

async function adjustReason(c) {
  const reason = String(c.message.text || '').trim();
  if (reason.length < 3) return c.reply('✍️ دلیل را کامل‌تر بنویسید (حداقل ۳ حرف).');
  const u = await getByTgId(c.data.tgId);
  const data = { ...c.data, reason: reason.slice(0, 300), key: `adjust:${c.from.id}:${crypto.randomUUID()}` };
  await c.setState('admin.adjust.confirm', data);
  await c.reply(
    msg(
      title('🧾', 'تایید اصلاح موجودی'),
      [
        row('👤 کاربر', `${esc(fullName(u))} (<code>${u.tg_id}</code>)`),
        row(data.amount > 0 ? '➕ افزایش' : '➖ کاهش', `<b>${formatUsdt(Math.abs(data.amount))}</b>`),
        row('📝 دلیل', esc(data.reason)),
      ].join('\n'),
      '❓ تایید می‌کنید؟',
    ),
    { reply_markup: confirmKb('Auc:ok', 'Auc:no') },
  );
}

async function adjustConfirm(c, [answer]) {
  const data = await c.claimState('admin.adjust.confirm');
  if (!data) return c.toast('⌛️ منقضی شده', true);
  await c.toast();
  if (answer !== 'ok') {
    await c.show('❌ اصلاح موجودی لغو شد.');
    return c.reply('👑', { reply_markup: mainKb(true) });
  }
  const u = await getByTgId(data.tgId);
  try {
    await adminAdjust({ adminTgId: c.from.id, user: u, amount: data.amount, reason: data.reason, idempotencyKey: data.key });
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.show('❌ موجودی کاربر برای این کاهش کافی نیست.');
    if (e instanceof DuplicateTransaction) return c.show('ℹ️ قبلاً ثبت شده است.');
    throw e;
  }
  const bal = await balances(u.id);
  await c.show(msg('✅ <b>انجام شد.</b>', row('💰 موجودی جدید کاربر', `<b>${formatUsdt(bal.main)}</b>`)), {
    reply_markup: ikb([[['👤 پرونده کاربر', `Au:${u.tg_id}`], backHome]]),
  });
  await c.reply('👑', { reply_markup: mainKb(true) });
  await c.io.trySend(
    u.tg_id,
    msg(
      title(data.amount > 0 ? '💰' : '📉', data.amount > 0 ? 'افزایش موجودی' : 'کاهش موجودی'),
      [row('💵 مبلغ', `<b>${formatUsdt(Math.abs(data.amount))}</b>`), row('📝 توضیح', esc(data.reason)), row('💰 موجودی فعلی', formatUsdt(bal.main))].join('\n'),
    ),
  );
}

// ---------------------------------------------------------------- direct message

async function dmStart(c, [tgId]) {
  const u = await getByTgId(Number(tgId));
  if (!u) return c.toast('کاربر پیدا نشد', true);
  await c.setState('admin.dm', { tgId: u.tg_id });
  await c.toast();
  await c.reply(msg(`✉️ پیام خود برای <b>${esc(fullName(u))}</b> را بفرستید:`, hint('متن، عکس، ویدیو یا فایل؛ همان پیام برای کاربر فرستاده می‌شود.')), {
    reply_markup: cancelKb('پیام شما'),
  });
}

async function dmSend(c) {
  const to = c.data.tgId;
  const m = c.message;
  let ok;
  if (m.text) ok = await c.io.trySend(to, msg(title('📩', 'پیام از طرف مدیریت'), esc(m.text)));
  else ok = await c.io.tryCall('copyMessage', { chat_id: to, from_chat_id: c.chatId, message_id: m.message_id });
  await c.clearState();
  await c.reply(ok ? '✅ پیام ارسال شد.' : '⚠️ ارسال نشد (احتمالاً کاربر ربات را مسدود کرده است).', { reply_markup: mainKb(true) });
}

export function register(r) {
  r.callback('Au', card);
  r.callback('Al', list);
  r.callback('Asr', searchPrompt);
  r.callback('Aub', toggleBan);
  r.callback('Auh', userHistory);
  r.callback('Aadj', adjustStart);
  r.callback('Aua', adjustFor);
  r.callback('Auc', adjustConfirm);
  r.callback('Aum', dmStart);
  r.state('admin.search', searchText, { admin: true });
  r.state('admin.adjust.user', adjustUser, { admin: true });
  r.state('admin.adjust.amount', adjustAmount, { admin: true });
  r.state('admin.adjust.reason', adjustReason, { admin: true });
  r.state('admin.adjust.confirm', (c) => c.reply('👆 لطفاً با دکمه‌های پیام بالا پاسخ دهید.'), { admin: true });
  r.state('admin.dm', dmSend, { admin: true, anyMessage: true });
}
