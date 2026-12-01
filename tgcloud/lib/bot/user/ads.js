// Member ads for publishers: active campaigns, personal invite links, stats, weekly top, API keys.

import { BotApiError } from 'sdk';
import { bar, clip, esc, fa, percent, usdtFa } from '../../core/format.js';
import { approvedOf } from '../../services/media.js';
import { getCampaign, inviteLinkFor, payoutFor, publisherStats, running, topWeek } from '../../services/network.js';
import { balances } from '../../services/wallet.js';
import { B, PRIMARY, SUCCESS, ikb, msg, quote, row, steps, title } from '../ui.js';
import { addMediaKb } from './media.js';

const MEDALS = ['🥇', '🥈', '🥉'];

async function activeAds(c) {
  if (!(await approvedOf(c.user.id)).length) {
    await c.reply(msg(title('🔥', 'تبلیغ‌های فعال'), 'برای دریافت تبلیغ، اول یک رسانه ثبت کنید تا تایید شود.'), { reply_markup: addMediaKb() });
    return;
  }
  const [camps, rate] = await Promise.all([running('member', 10), payoutFor(c.user, 'member')]);
  if (!camps.length || !rate) {
    await c.reply(msg(title('🔥', 'تبلیغ‌های فعال'), 'الان تبلیغ فعالی نیست. به محض شروع تبلیغ جدید اینجا می‌بینید.'));
    return;
  }
  const blocks = camps.map((x) => `📢 <b>${esc(x.title)}</b>\n      ${bar(x.delivered, x.quota)} | ${fa(x.quota - x.delivered)} عضو باقی‌مانده`);
  const rows = camps.map((x) => [[clip(`🔗 دریافت لینک | ${x.title}`, 48), `lk:${x.id}`, PRIMARY]]);
  await c.reply(
    msg(
      title('🔥', 'تبلیغ‌های ممبری فعال'),
      `💰 درآمد شما برای هر عضو جدید: <b>${usdtFa(rate)}</b>`,
      blocks.join('\n\n'),
      quote('لینک اختصاصی را در کانالتان منتشر کنید؛ هر عضو جدید از لینک شما به حسابتان ثبت می‌شود.'),
    ),
    { reply_markup: ikb(rows) },
  );
}

async function getLink(c, [cid, mid]) {
  const channels = await approvedOf(c.user.id, 'channel');
  if (!channels.length) {
    return c.toast('لینک برای کانال‌های تاییدشده ساخته می‌شود. صاحب ربات هستید؟ «اتصال ربات (API)» را ببینید.', true);
  }
  if (!mid && channels.length > 1) {
    await c.toast();
    await c.reply('لینک را برای کدام کانال می‌خواهید؟', {
      reply_markup: ikb(channels.map((m) => [[clip(`📢 ${m.title}`, 48), `lk:${Number(cid)}:${m.id}`]])),
    });
    return;
  }
  const media = channels.find((m) => m.id === Number(mid)) || channels[0];
  const camp = await getCampaign(Number(cid));
  if (!camp || camp.status !== 'running') return c.toast('این تبلیغ دیگر فعال نیست.', true);
  let link;
  try {
    link = await inviteLinkFor(c.io, camp, media);
  } catch (e) {
    if (e instanceof BotApiError) return c.toast('ساخت لینک ممکن نشد. به پشتیبانی خبر بدهید.', true);
    throw e;
  }
  await c.toast();
  await c.reply(
    msg(
      title('🔗', 'لینک اختصاصی شما'),
      [row('تبلیغ', `<b>${esc(camp.title)}</b>`, '📢'), row('برای کانال', `<b>${esc(media.title)}</b>`, '📡')].join('\n'),
      `<code>${esc(link)}</code>`,
      quote('لینک را بدون تغییر در پست تبلیغ بگذارید؛ در غیر این صورت عضوها به حسابتان ثبت نمی‌شوند.'),
    ),
  );
}

async function adStatus(c) {
  const [s, bal] = await Promise.all([publisherStats(c.user.id), balances(c.user.id)]);
  const stay = s.total ? 100 - percent(s.lefts, s.total) : 100;
  await c.reply(
    msg(
      title('📊', 'آمار من'),
      [row('عضو جدید امروز', fa(s.today), '🆕'), row('این هفته', fa(s.week), '📅'), row('از ابتدا', fa(s.total), '👥'), row('ماندگاری عضوها', `${fa(stay)}٪`, '🧲')].join('\n'),
      [row('در انتظار آزادسازی', usdtFa(bal.pending), '⏳'), row('قابل برداشت', usdtFa(bal.main), '💰')].join('\n'),
    ),
  );
}

async function top(c) {
  const rows = await topWeek(10);
  if (!rows.length) {
    await c.reply(msg(title('🏆', 'برترین‌های هفته'), 'این هفته هنوز رتبه‌بندی‌ای نداریم. اولین نفر باشید!'));
    return;
  }
  const lines = rows.map((r, i) => {
    const medal = i < 3 ? MEDALS[i] : `${fa(i + 1)}.`;
    const masked = esc([...(r.first_name || '?')].slice(0, 2).join('')) + '•••';
    const me = r.id === c.user.id ? ' ← شما' : '';
    return `${medal} ${masked} | <b>${fa(Number(r.n))}</b> عضو${me}`;
  });
  await c.reply(msg(title('🏆', 'برترین‌های هفته'), lines.join('\n')));
}

async function toolbox(c) {
  const bots = await approvedOf(c.user.id, 'bot');
  if (!bots.length) {
    await c.reply(
      msg(
        title('🛠', 'اتصال ربات (API)'),
        'این بخش برای صاحبان ربات است: با جوین اجباری، هر عضو جدید درآمد شماست. اول رباتتان را ثبت کنید تا تایید شود.',
      ),
      { reply_markup: ikb([[['🤖 ثبت ربات', 'mdA:bot', SUCCESS]]]) },
    );
    return;
  }
  const keys = bots.map((m) => `🤖 @${esc(m.username || '')}\n<code>${esc(m.api_key || '')}</code>`).join('\n\n');
  await c.reply(
    msg(
      title('🛠', 'اتصال ربات (API)'),
      `🔑 <b>کلیدهای شما</b>\n${keys}`,
      steps(
        'قبل از سرویس‌دادن به هر کاربر، یک تبلیغ برای او بگیرید (offer).',
        'اگر تبلیغی بود، دکمه عضویت (join_url) را به کاربر نشان دهید.',
        'بعد از «عضو شدم»، عضویت را چک کنید (check) و سرویس را بدهید.',
      ),
      quote('سرویس API جوین اجباری به‌زودی روی این ربات فعال می‌شود و آدرس آن همین‌جا اعلام می‌شود. کلید را به هیچ‌کس ندهید.'),
    ),
  );
}

export function register(r) {
  r.button(B.ACTIVE_ADS, activeAds);
  r.callback('lk', getLink);
  r.button(B.AD_STATUS, adStatus);
  r.button(B.TOP, top);
  r.button(B.TOOLBOX, toolbox);
}
