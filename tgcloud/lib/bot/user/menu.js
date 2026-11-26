// Main menu, start, help, support, profile, referral, user settings and ad placeholders.

import { AD_TYPES } from '../../core/adtypes.js';
import { atUsername, esc, faDate, fullName, num } from '../../core/format.js';
import { formatUsdt } from '../../core/money.js';
import { getSetting } from '../../services/settings.js';
import { countReferrals, setNotify, setReferrer } from '../../services/users.js';
import { balances } from '../../services/wallet.js';
import { botUsername } from '../../tg/io.js';
import { B, T, adTypesKb, hint, ikb, mainKb, msg, row, title } from '../ui.js';

export async function showMain(c, text = T.BACK_TO_MAIN) {
  await c.reply(text, { reply_markup: mainKb(c.isAdmin) });
}

async function myTier(user) {
  const tiers = await getSetting('publisher.tiers');
  return user.publisher_tier || (tiers[0] ?? '—');
}

async function start(c, args) {
  await c.clearState();
  let referred = false;
  if (c.isNew && args && /^ref_\d{3,15}$/.test(args)) {
    referred = await setReferrer(c.user, Number(args.slice(4)));
  }
  const name = esc(c.from.first_name || 'دوست');
  const text = msg(
    `👋 سلام <b>${name}</b>، خوش آمدی!`,
    c.isNew ? '🎉 حساب کاربری و کیف پول شما ساخته شد.' : '🌟 خوشحالیم که دوباره اینجایی.',
    referred ? '🤝 با لینک دعوت یکی از دوستانتان عضو شدید.' : null,
    msg(
      title('📡', 'پنل نمایش‌دهنده'),
      ['📊 وضعیت و 🟢 تبلیغ‌های فعال را ببینید', '💳 کیف پول، انتقال، واریز و برداشت', '👥 با دعوت دوستان پورسانت بگیرید'].join('\n'),
    ),
    hint('از دکمه‌های پایین صفحه یکی را انتخاب کنید.'),
  );
  await c.reply(text, { reply_markup: mainKb(c.isAdmin) });
}

function helpText() {
  return msg(
    title('🧑‍🏫', 'راهنمای ربات'),
    [
      '1️⃣ از «📡 رسانه‌های من» کانال، ربات یا سرور پروکسی‌تان را ثبت کنید.',
      '2️⃣ بعد از تایید، تبلیغ‌ها خودکار روی رسانه‌تان اجرا می‌شوند.',
      '3️⃣ درآمدتان را در «💳 امور مالی» ببینید و برداشت کنید.',
    ].join('\n\n'),
    msg(
      '<b>💳 امور مالی</b>',
      [
        '💰 موجودی: مانده قابل استفاده، در انتظار و رزرو شده',
        '💸 انتقال وجه: انتقال آنی به کاربر دیگر ربات',
        '💵 واریز: شارژ کیف پول با USDT (TRC20 / BEP20)',
        '🏧 برداشت: انتقال موجودی به کیف پول شخصی',
        '🕌 خیریه: اهدا به صندوق خیریه',
      ].join('\n'),
    ),
    msg(
      '<b>⌨️ دستورها</b>',
      ['/start — شروع و منوی اصلی', '/menu — نمایش منو', '/cancel — لغو عملیات جاری', '/id — نمایش آیدی عددی شما', '/help — همین راهنما'].join('\n'),
    ),
    hint('هر جای کار با «✖️ انصراف» یا /cancel می‌توانید برگردید.'),
  );
}

async function support(c) {
  const username = await getSetting('support.username');
  if (!username) {
    await c.reply(msg(title('✉️', 'پشتیبانی'), 'پشتیبانی به‌زودی فعال می‌شود. 🙏'));
    return;
  }
  await c.reply(
    msg(
      title('✉️', 'پشتیبانی'),
      `برای ارتباط با پشتیبانی پیام بدهید به:\n👤 @${esc(username)}`,
      row('🆔 آیدی شما برای پیگیری', `<code>${c.user.tg_id}</code>`, ''),
      hint('لطفاً آیدی عددی خود را در پیام ذکر کنید.'),
    ),
    { reply_markup: ikb([[{ text: '💬 گفتگو با پشتیبانی', url: `https://t.me/${username}` }]]) },
  );
}

async function profile(c) {
  const u = c.user;
  const [refs, bal, tier] = await Promise.all([countReferrals(u), balances(u.id), myTier(u)]);
  await c.reply(
    msg(
      title('👤', 'پروفایل من'),
      [
        row('🆔 آیدی عددی', `<code>${u.tg_id}</code>`, ''),
        row('📝 نام', esc(fullName(u)), ''),
        row('🔗 یوزرنیم', esc(atUsername(u.username)), ''),
        row('🏅 سطح', esc(tier), ''),
        row('👥 زیرمجموعه‌ها', num(refs), ''),
        row('📅 عضویت از', faDate(u.created_at), ''),
      ].join('\n'),
      msg(
        '<b>💰 کیف پول</b>',
        [row('✅ قابل استفاده', `<b>${formatUsdt(bal.main)}</b>`), row('⏳ در انتظار', formatUsdt(bal.pending)), row('🔒 رزرو شده', formatUsdt(bal.locked))].join('\n'),
      ),
    ),
  );
}

async function referral(c) {
  const [username, count, percent] = await Promise.all([botUsername(c.io), countReferrals(c.user), getSetting('referral.percent')]);
  const link = `https://t.me/${username}?start=ref_${c.user.tg_id}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('با این لینک عضو ربات شو 👇')}`;
  await c.reply(
    msg(
      title('👥', 'زیرمجموعه‌گیری'),
      `🔗 لینک اختصاصی شما:\n<code>${esc(link)}</code>`,
      [row('👥 تعداد زیرمجموعه‌ها', `<b>${num(count)}</b>`), row('💸 پورسانت شما', `<b>${esc(percent)}٪</b>`)].join('\n'),
      hint('لینک را برای دوستانتان بفرستید؛ از فعالیت آن‌ها پورسانت می‌گیرید.'),
    ),
    { reply_markup: ikb([[{ text: '📤 اشتراک‌گذاری لینک', url: share }]]) },
  );
}

function settingsView(c) {
  const on = c.user.notify;
  return {
    text: msg(
      title('⚙️', 'تنظیمات'),
      row('🔔 دریافت اطلاعیه‌های ربات', on ? 'روشن ✅' : 'خاموش 🔕'),
      hint('اطلاعیه‌های مالی (واریز، برداشت، انتقال) همیشه ارسال می‌شوند.'),
    ),
    extra: { reply_markup: ikb([[[on ? '🔕 خاموش کردن اطلاعیه‌ها' : '🔔 روشن کردن اطلاعیه‌ها', 'uS:notify']]]) },
  };
}

async function settings(c) {
  const v = settingsView(c);
  await c.reply(v.text, v.extra);
}

async function toggleNotify(c) {
  c.user.notify = !c.user.notify;
  await setNotify(c.user.id, c.user.notify);
  await c.toast(c.user.notify ? '🔔 اطلاعیه‌ها روشن شد' : '🔕 اطلاعیه‌ها خاموش شد');
  const v = settingsView(c);
  await c.show(v.text, v.extra);
}

async function adTypes(c) {
  await c.reply(msg(title('📊', 'تبلیغ‌ها'), 'نوع تبلیغ را انتخاب کنید 👇'), { reply_markup: adTypesKb() });
}

async function noActiveAds(c) {
  const ad = { [B.AD_MEMBER]: AD_TYPES.member, [B.AD_VIEW]: AD_TYPES.view, [B.AD_BOT]: AD_TYPES.bot_start }[c.message.text];
  await c.reply(
    msg(title(ad?.emoji || '📭', `تبلیغ ${ad?.label || ''}`), '📭 در حال حاضر تبلیغ فعالی وجود ندارد.', hint('به محض ثبت تبلیغ جدید، اینجا نمایش داده می‌شود.')),
  );
}

async function top(c) {
  await c.reply(msg(title('🏆', 'نفرات برتر'), 'جدول نفرات برتر بعد از شروع تبلیغ‌ها فعال می‌شود.'));
}

async function comingSoon(c) {
  await c.reply(T.COMING_SOON);
}

async function myId(c) {
  await c.reply(msg(title('🆔', 'آیدی شما'), `<code>${c.user.tg_id}</code>`, hint('روی عدد بزنید تا کپی شود.')));
}

export function register(r) {
  r.command('start', (c, args) => start(c, args));
  r.command('menu', (c) => showMain(c, msg(title('🏠', 'منوی اصلی'), 'یک گزینه را انتخاب کنید 👇')));
  r.command('help', (c) => c.reply(helpText(), { reply_markup: mainKb(c.isAdmin) }));
  r.command('id', myId);
  r.button(B.HELP, (c) => c.reply(helpText()));
  r.button(B.SUPPORT, support);
  r.button(B.PROFILE, profile);
  r.button(B.REFERRAL, referral);
  r.button(B.SETTINGS, settings);
  r.callback('uS', (c, [what]) => (what === 'notify' ? toggleNotify(c) : c.toast()));
  r.button(B.AD_STATUS, adTypes);
  r.button(B.ACTIVE_ADS, adTypes);
  r.button(B.AD_MEMBER, noActiveAds);
  r.button(B.AD_VIEW, noActiveAds);
  r.button(B.AD_BOT, noActiveAds);
  r.button(B.AD_TOP, top);
  r.button(B.TOOLBOX, comingSoon);
  r.button(B.MEDIA, comingSoon);
  r.button(B.CHECK, comingSoon);
}
