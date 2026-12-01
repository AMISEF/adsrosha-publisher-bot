// "📡 رسانه‌های من": publishers register a channel, bot or proxy server for review.

import { esc, fa } from '../../core/format.js';
import { parseIntStrict } from '../../core/digits.js';
import { parseBotUsername, parseChannelRef } from '../../core/phase1.js';
import { KIND_ICON, MediaError, addBot, addChannel, addProxy, ofUser } from '../../services/media.js';
import { getSetting } from '../../services/settings.js';
import { botUsername } from '../../tg/io.js';
import { notifyAdminsText } from '../notify.js';
import { B, SUCCESS, T, cancelKb, ikb, msg, quote, steps, title } from '../ui.js';
import { showMain } from './menu.js';

const STATUS = { pending: '⏳ در حال بررسی', approved: '✅ فعال', rejected: '⛔️ ردشده' };

export function addMediaKb() {
  return ikb([
    [['📢 ثبت کانال', 'mdA:channel', SUCCESS]],
    [['🤖 ثبت ربات', 'mdA:bot'], ['🛡 ثبت پروکسی', 'mdA:proxy']],
  ]);
}

async function mediaMenu(c) {
  const items = await ofUser(c.user.id);
  const blocks = items.map((m) => {
    const size = m.kind === 'channel' ? `${fa(Number(m.members))} عضو` : `حدود ${fa(Number(m.declared_users))} کاربر`;
    let block = `${KIND_ICON[m.kind]} <b>${esc(m.title)}</b>\n      ${size} | ${STATUS[m.status] || esc(m.status)}`;
    if (m.status === 'rejected' && m.reject_reason) block += `\n      📝 ${esc(m.reject_reason)}`;
    return block;
  });
  await c.reply(msg(title('📡', 'رسانه‌های من'), blocks.length ? blocks.join('\n\n') : 'هنوز رسانه‌ای ثبت نکرده‌اید. از دکمه‌های زیر شروع کنید.'), {
    reply_markup: addMediaKb(),
  });
}

async function addStart(c, [kind]) {
  if (!['channel', 'bot', 'proxy'].includes(kind)) return c.toast(T.EXPIRED, true);
  await c.toast();
  await c.setState('media.ref', { kind });
  const me = await botUsername(c.io);
  const cards = {
    channel: msg(title('📢', 'ثبت کانال'), steps(`ربات @${esc(me)} را ادمین کانالتان کنید.`, 'یوزرنیم کانال را بفرستید (مثل @mychannel).')),
    bot: msg(title('🤖', 'ثبت ربات'), 'یوزرنیم رباتتان را بفرستید (مثل @mybot).'),
    proxy: msg(title('🛡', 'ثبت سرور پروکسی'), 'آدرس سرور را بفرستید (دامنه یا IP).'),
  };
  const placeholder = { channel: '@mychannel', bot: '@mybot', proxy: 'proxy.example.com' }[kind];
  await c.reply(cards[kind], { reply_markup: cancelKb(placeholder) });
}

async function askCategory(c, data) {
  const cats = await getSetting('ads.categories');
  if (!cats.length) return finish(c, { ...data, category: '' });
  await c.setState('media.category', data);
  const buttons = cats.map((cat, i) => [cat.slice(0, 40), `mdC:${i}`]);
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  await c.reply(msg(title('🏷', 'دسته‌بندی'), 'موضوع رسانه‌تان کدام است؟'), { reply_markup: ikb(rows) });
}

async function onRef(c) {
  const text = String(c.message.text || '').trim();
  const { kind } = c.data;
  if (kind === 'channel') {
    const ref = parseChannelRef(text);
    if (ref === null) return c.reply('یوزرنیم کانال معتبر نیست. مثل @mychannel بفرستید.');
    return askCategory(c, { kind, ref, declared: 0 });
  }
  if (kind === 'bot') {
    const name = parseBotUsername(text);
    if (!name) return c.reply('یوزرنیم ربات معتبر نیست؛ باید به bot ختم شود. مثل @mybot');
    await c.setState('media.declared', { kind, ref: name });
  } else {
    if (text.length < 4 || text.length > 128 || /\s/.test(text)) return c.reply('آدرس سرور معتبر نیست. دامنه یا IP را بدون فاصله بفرستید.');
    await c.setState('media.declared', { kind, ref: text });
  }
  await c.reply(msg(title('👥', 'تعداد کاربران'), 'حدوداً چند کاربر فعال ماهانه دارد؟'), { reply_markup: cancelKb('مثلاً ۵۰۰۰۰') });
}

async function onDeclared(c) {
  let n;
  try {
    n = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('فقط عدد بفرستید.');
  }
  await askCategory(c, { ...c.data, declared: Math.max(0, Math.min(n, 1_000_000_000)) });
}

async function onCategory(c, [idx]) {
  const data = await c.claimState('media.category');
  if (!data) return c.toast(T.EXPIRED, true);
  const cats = await getSetting('ads.categories');
  const i = Number(idx);
  if (!Number.isInteger(i) || i < 0 || i >= cats.length) {
    await c.setState('media.category', data);
    return c.toast('دسته نامعتبر', true);
  }
  await c.toast();
  await c.show('⏳ در حال بررسی…');
  return finish(c, { ...data, category: cats[i] });
}

async function finish(c, data) {
  await c.clearState();
  let m;
  try {
    if (data.kind === 'channel') m = await addChannel(c.io, c.user, data.ref, data.category);
    else if (data.kind === 'bot') m = await addBot(c.user, data.ref, data.declared, data.category);
    else m = await addProxy(c.user, data.ref, data.declared, data.category);
  } catch (e) {
    if (!(e instanceof MediaError)) throw e;
    await c.show(`❌ ${esc(e.message)}`);
    return showMain(c);
  }
  await c.show(msg(title('✅', 'ثبت شد'), `${KIND_ICON[m.kind]} <b>${esc(m.title)}</b>`, quote('بعد از بررسی تیم، نتیجه را همین‌جا خبرتان می‌کنیم.')));
  await showMain(c);
  await notifyAdminsText(c.io, '🗂 رسانه جدید در صف بررسی است.', ikb([[['🗂 بررسی رسانه‌ها', 'Amq']]]));
}

export function register(r) {
  r.button(B.MEDIA, mediaMenu);
  r.callback('mdA', addStart);
  r.callback('mdC', onCategory);
  r.state('media.ref', onRef);
  r.state('media.declared', onDeclared);
  r.state('media.category', (c) => c.reply('👆 لطفاً دسته را با دکمه‌های پیام بالا انتخاب کنید.'));
}
