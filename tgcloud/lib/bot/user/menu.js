// Start, help, support, profile (with the notification switch), referral and /id.

import { InputFile } from 'sdk';
import { WELCOME_PNG_BASE64 } from '../../assets/welcome.js';
import { atUsername, esc, fa, faDate, fullName, usdtFa } from '../../core/format.js';
import { kvGet, kvSet } from '../../services/kv.js';
import { approvedOf, tierOf } from '../../services/media.js';
import { getSetting } from '../../services/settings.js';
import { countReferrals, setNotify, setReferrer, setSourceOnce } from '../../services/users.js';
import { balances } from '../../services/wallet.js';
import { botUsername } from '../../tg/io.js';
import { B, T, hint, ikb, mainKb, msg, quote, row, steps, title } from '../ui.js';

export async function showMain(c, text = T.BACK_TO_MAIN) {
  await c.reply(text, { reply_markup: mainKb(c.isAdmin) });
}

// ---------------------------------------------------------------- start

const BANNER_KEY = 'welcome.file_id';

function decodeBase64(s) {
  if (typeof atob === 'function') return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = s.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let o = 0;
  for (const ch of clean) {
    buf = ((buf << 6) | abc.indexOf(ch)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 0xff;
    }
  }
  return out;
}

/** Brand banner + caption. The photo is uploaded once, then reused by its Telegram file_id. */
async function sendWelcome(c, caption, markup) {
  try {
    const cached = await kvGet(BANNER_KEY);
    const photo = cached || new InputFile(decodeBase64(WELCOME_PNG_BASE64), 'welcome.png', { type: 'image/png' });
    const sent = await c.io.call('sendPhoto', { chat_id: c.chatId, photo, caption, parse_mode: 'HTML', reply_markup: markup });
    const sizes = sent?.photo;
    const fileId = Array.isArray(sizes) && sizes.length ? sizes[sizes.length - 1].file_id : null;
    if (!cached && fileId) await kvSet(BANNER_KEY, fileId);
  } catch (e) {
    console.warn('welcome banner failed', e?.message || e);
    await c.reply(caption, { reply_markup: markup });
  }
}

/**
 * Deep links, for brand-new users only:
 *   ?start=ref_<tg_id>  attaches a referrer
 *   ?start=src_<code>   records which of our posts brought them (first touch)
 */
async function attachStart(c, args) {
  if (!c.isNew || !args) return false;
  if (/^ref_\d{3,15}$/.test(args)) {
    const ok = await setReferrer(c.user, Number(args.slice(4)));
    if (ok) await setSourceOnce(c.user, 'referral');
    return ok;
  }
  if (args.startsWith('src_')) await setSourceOnce(c.user, args.slice(4));
  return false;
}

async function start(c, args) {
  await c.clearState();
  const referred = await attachStart(c, args);
  const name = esc(c.from.first_name || 'دوست');
  const caption = msg(
    `<b>سلام ${name}، به شبکه روشا خوش آمدید 👋</b>`,
    'از کانال، ربات یا سرور پروکسی خود با تبلیغ درآمد تتری داشته باشید.',
    steps('📡 رسانه‌تان را ثبت کنید', '🔥 لینک تبلیغ بگیرید و منتشر کنید', '💳 درآمدتان را برداشت کنید'),
    referred ? '🤝 با لینک دعوت یکی از دوستانتان عضو شدید.' : null,
  );
  await sendWelcome(c, caption, mainKb(c.isAdmin));
}

// ---------------------------------------------------------------- help, support

function helpText() {
  return msg(
    title('📘', 'راهنمای نمایش‌دهنده'),
    steps(
      'از «📡 رسانه‌های من» کانال، ربات یا سرور پروکسی‌تان را ثبت کنید. برای کانال، اول این ربات را ادمین کنید.',
      'بعد از تایید، از «🔥 تبلیغ‌های فعال» لینک اختصاصی بگیرید و در کانالتان منتشر کنید.',
      'صاحب ربات هستید؟ «🛠 اتصال ربات (API)» را ببینید.',
      'درآمد بعد از دوره نگهداری آزاد می‌شود و از «💳 امور مالی» ← «🏧 برداشت» تتر دریافت می‌کنید.',
    ),
    quote('اگر عضوی لفت بدهد، درآمد آن عضو برمی‌گردد و ممکن است جریمه داشته باشد.'),
    msg('<b>⌨️ دستورها</b>', ['/start شروع و منوی اصلی', '/cancel لغو عملیات جاری', '/id آیدی عددی شما', '/help همین راهنما'].join('\n')),
  );
}

async function support(c) {
  const username = await getSetting('support.username');
  if (!username) {
    await c.reply(msg(title('💬', 'پشتیبانی'), 'پشتیبانی به‌زودی فعال می‌شود.'));
    return;
  }
  await c.reply(
    msg(
      title('💬', 'پشتیبانی'),
      `سؤال یا مشکلی دارید؟ به @${esc(username)} پیام بدهید.`,
      row('🆔 آیدی شما برای پیگیری', `<code>${c.user.tg_id}</code>`, ''),
      quote('پاسخ‌گویی همه‌روزه'),
    ),
    { reply_markup: ikb([[{ text: '💬 گفتگو با پشتیبانی', url: `https://t.me/${username}`, style: 'primary' }]]) },
  );
}

// ---------------------------------------------------------------- profile

async function profileView(c) {
  const u = c.user;
  const [refs, tier, active, bal] = await Promise.all([countReferrals(u), tierOf(u), approvedOf(u.id), balances(u.id)]);
  const on = u.notify;
  return {
    text: msg(
      title('👤', 'پروفایل'),
      [
        row('نام', esc(fullName(u)), '🙂'),
        row('یوزرنیم', esc(atUsername(u.username)), '🔗'),
        row('آیدی عددی', `<code>${u.tg_id}</code>`, '🆔'),
        row('سطح', `<b>${esc(tier || '—')}</b>`, '⭐️'),
        row('رسانه‌های فعال', fa(active.length), '📡'),
        row('دعوت‌شده‌ها', fa(refs), '🎁'),
        row('قابل برداشت', usdtFa(bal.main), '💰'),
        row('عضویت از', faDate(u.created_at), '📅'),
        row('اطلاعیه‌های ربات', on ? 'روشن' : 'خاموش', on ? '🔔' : '🔕'),
      ].join('\n'),
      u.is_founding ? '🏅 <b>نمایش‌دهنده مؤسس روشا</b>' : null,
    ),
    extra: { reply_markup: ikb([[[on ? '🔕 خاموش کردن اطلاعیه‌ها' : '🔔 روشن کردن اطلاعیه‌ها', 'uS:notify']]]) },
  };
}

async function profile(c) {
  const v = await profileView(c);
  await c.reply(v.text, v.extra);
}

async function toggleNotify(c) {
  c.user.notify = !c.user.notify;
  await setNotify(c.user.id, c.user.notify);
  await c.toast(c.user.notify ? '🔔 اطلاعیه‌ها روشن شد' : '🔕 اطلاعیه‌ها خاموش شد');
  const v = await profileView(c);
  await c.show(v.text, v.extra);
}

// ---------------------------------------------------------------- referral

async function referral(c) {
  const [username, count, pct] = await Promise.all([botUsername(c.io), countReferrals(c.user), getSetting('referral.percent')]);
  const link = `https://t.me/${username}?start=ref_${c.user.tg_id}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('با این لینک عضو شبکه روشا شو 👇')}`;
  await c.reply(
    msg(
      title('🎁', 'دعوت دوستان'),
      `از هر خرید یا درآمد دوستانی که دعوت می‌کنید، <b>${fa(pct)}٪</b> به کیف پول شما می‌رسد.`,
      row('دعوت‌شده‌ها', fa(count), '👥'),
      `🔗 لینک اختصاصی شما:\n<code>${esc(link)}</code>`,
      quote('لینک را لمس کنید تا کپی شود.'),
    ),
    { reply_markup: ikb([[{ text: '📤 اشتراک‌گذاری لینک', url: share, style: 'primary' }]]) },
  );
}

async function myId(c) {
  await c.reply(msg(title('🆔', 'آیدی شما'), `<code>${c.user.tg_id}</code>`, hint('روی عدد بزنید تا کپی شود.')));
}

export function register(r) {
  r.command('start', (c, args) => start(c, args));
  r.command('menu', (c) => showMain(c));
  r.command('help', (c) => c.reply(helpText(), { reply_markup: mainKb(c.isAdmin) }));
  r.command('id', myId);
  r.button(B.HELP, (c) => c.reply(helpText()));
  r.button(B.SUPPORT, support);
  r.button(B.PROFILE, profile);
  r.button(B.REFERRAL, referral);
  r.callback('uS', (c, [what]) => (what === 'notify' ? toggleNotify(c) : c.toast()));
}
