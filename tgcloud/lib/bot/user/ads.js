// Member ads for publishers: active campaigns, personal invite links, stats, weekly top, API keys.

import { BotApiError } from 'sdk';
import { JOIN_MEDIA, JOIN_TYPES, SLOTS } from '../../core/adtypes.js';
import { bar, clip, esc, fa, faDateTime, percent, usdtFa } from '../../core/format.js';
import { gradeOf } from '../../core/phase1.js';
import { parseJson } from '../../services/db.js';
import { KIND_ICON, approvedOf } from '../../services/media.js';
import {
  PlacementError, eligibleChannels, gradeLists, instructions, openCampaigns, payoutRate, placementsOf, postLink, proxyInstructions, proxyReport, reserve,
} from '../../services/placements.js';
import { notifyAdminsText } from '../notify.js';
import { getCampaign, inviteLinkFor, payoutFor, publisherStats, running, topWeek } from '../../services/network.js';
import { balances } from '../../services/wallet.js';
import { B, PRIMARY, SUCCESS, ikb, msg, quote, row, steps, title } from '../ui.js';
import { addMediaKb } from './media.js';

const MEDALS = ['🥇', '🥈', '🥉'];

const HUB = ['🔙 تبلیغ‌های فعال', 'ah'];
const SECTION_TITLE = { member: '👥 تبلیغ‌های ممبری', uploader: '📥 تبلیغ‌های آپلودری', view: '👁 تبلیغ‌های بازدید', daily: '🗓 پست‌های روزانه' };

async function hubView(c) {
  const media = await approvedOf(c.user.id);
  const kinds = new Set(media.map((m) => m.kind));
  const lines = [];
  const rows = [];
  if (kinds.has('channel')) {
    const n = (await running('member', 20)).length;
    lines.push(`👥 ممبری: <b>${fa(n)}</b> تبلیغ`);
    rows.push([[`👥 ممبری (${fa(n)})`, 'as:member', n ? PRIMARY : undefined]]);
    const pub = await eligibleChannels(c.user.id);
    if (pub.length) {
      const lists = await gradeLists();
      const grades = [...new Set(pub.map((m) => gradeOf(m.category, lists)))];
      let nv = 0;
      let nd = 0;
      for (const g of grades) {
        nv += (await openCampaigns('view', g)).length;
        nd += (await openCampaigns('daily', g)).length;
      }
      lines.push(`👁 بازدید پست: <b>${fa(nv)}</b> تبلیغ`, `🗓 پست روزانه: <b>${fa(nd)}</b> تبلیغ`);
      rows.push([[`👁 بازدید (${fa(nv)})`, 'as:view'], [`🗓 پست روزانه (${fa(nd)})`, 'as:daily']]);
    }
  }
  if (kinds.has('bot')) {
    const n = (await running('uploader', 20)).length;
    lines.push(`📥 آپلودری: <b>${fa(n)}</b> تبلیغ`);
    rows.push([[`📥 آپلودری (${fa(n)})`, 'as:uploader', n ? PRIMARY : undefined]]);
  }
  if (kinds.has('proxy')) {
    const n = (await placementsOf(c.user.id, ['reserved', 'reported'], 'proxy')).length;
    lines.push(`🛡 سفارش پروکسی من: <b>${fa(n)}</b>`);
    rows.push([[`🛡 سفارش‌های پروکسی (${fa(n)})`, 'as:proxy']]);
  }
  return { text: msg(title('🔥', 'تبلیغ‌های فعال'), lines.join('\n'), quote('یک بخش را انتخاب کنید.')), extra: { reply_markup: ikb(rows) } };
}

async function activeAds(c) {
  if (!(await approvedOf(c.user.id)).length) {
    await c.reply(msg(title('🔥', 'تبلیغ‌های فعال'), 'برای دریافت تبلیغ، اول یک رسانه ثبت کنید تا تایید شود.'), { reply_markup: addMediaKb() });
    return;
  }
  const v = await hubView(c);
  await c.reply(v.text, v.extra);
}

async function hub(c) {
  await c.toast();
  const v = await hubView(c);
  await c.show(v.text, v.extra);
}

async function section(c, [kind]) {
  await c.toast();
  if (JOIN_TYPES.includes(kind)) return joinList(c, kind);
  if (kind === 'view' || kind === 'daily') return postList(c, kind);
  if (kind === 'proxy') return proxyJobs(c);
  return null;
}

async function joinList(c, kind) {
  const [camps, rate] = await Promise.all([running(kind, 10), payoutFor(c.user, kind)]);
  if (!camps.length || !rate) {
    await c.show(msg(title('', SECTION_TITLE[kind]), 'الان تبلیغ فعالی نیست. به محض شروع تبلیغ جدید اینجا می‌بینید.'), { reply_markup: ikb([[HUB]]) });
    return;
  }
  const blocks = camps.map((x) => `📢 <b>${esc(x.title)}</b>\n      ${bar(x.delivered, x.quota)} | ${fa(x.quota - x.delivered)} عضو باقی‌مانده`);
  const rows = camps.map((x) => [[clip(`🔗 دریافت لینک | ${x.title}`, 48), `lk:${x.id}`, PRIMARY]]);
  const where = kind === 'member' ? 'در کانالتان منتشر کنید' : 'در جوین اجباری رباتتان بگذارید';
  await c.show(
    msg(title('', SECTION_TITLE[kind]), `💰 درآمد شما برای هر عضو جدید: <b>${usdtFa(rate)}</b>`, blocks.join('\n\n'), quote(`لینک اختصاصی را ${where}؛ هر عضو جدید از لینک شما به حسابتان ثبت می‌شود.`)),
    { reply_markup: ikb([...rows, [HUB]]) },
  );
}

async function getLink(c, [cid, mid]) {
  const camp = await getCampaign(Number(cid));
  if (!camp || camp.status !== 'running' || !JOIN_TYPES.includes(camp.ad_type)) return c.toast('این تبلیغ دیگر فعال نیست.', true);
  const kind = JOIN_MEDIA[camp.ad_type];
  const mine = await approvedOf(c.user.id, kind);
  if (!mine.length) return c.toast(kind === 'channel' ? 'این تبلیغ برای کانال‌ها است.' : 'این تبلیغ برای ربات‌ها است.', true);
  if (!mid && mine.length > 1) {
    await c.toast();
    await c.reply('لینک را برای کدام رسانه می‌خواهید؟', {
      reply_markup: ikb(mine.map((m) => [[clip(`${KIND_ICON[m.kind]} ${m.title}`, 48), `lk:${camp.id}:${m.id}`]])),
    });
    return;
  }
  const media = mine.find((m) => m.id === Number(mid)) || mine[0];
  let link;
  try {
    link = await inviteLinkFor(c.io, camp, media);
  } catch (e) {
    if (e instanceof BotApiError) return c.toast('ساخت لینک ممکن نشد. به پشتیبانی خبر بدهید.', true);
    throw e;
  }
  const where = kind === 'channel' ? 'در پست تبلیغ کانالتان بگذارید' : 'در تنظیمات جوین اجباری رباتتان بگذارید';
  await c.toast();
  await c.reply(
    msg(
      title('🔗', 'لینک اختصاصی شما'),
      [row('تبلیغ', `<b>${esc(camp.title)}</b>`, '📢'), row('برای', `<b>${esc(media.title)}</b>`, KIND_ICON[media.kind])].join('\n'),
      `<code>${esc(link)}</code>`,
      quote(`لینک را بدون تغییر ${where}. وقتی این تبلیغ تمام شود، لینک تبلیغ بعدی را خودکار برایتان می‌فرستیم.`),
    ),
  );
}

async function postList(c, kind) {
  const pub = await eligibleChannels(c.user.id);
  const lists = await gradeLists();
  const grades = [...new Set(pub.map((m) => gradeOf(m.category, lists)))].sort();
  const camps = [];
  for (const g of grades) camps.push(...(await openCampaigns(kind, g)));
  if (!camps.length) {
    await c.show(msg(title('', SECTION_TITLE[kind]), 'الان تبلیغ بازی برای گرید کانال‌های شما نیست.'), { reply_markup: ikb([[HUB]]) });
    return;
  }
  const blocks = [];
  const rows = [];
  for (const x of camps.slice(0, 10)) {
    const pay = await payoutRate(x);
    const meta = parseJson(x.meta, {}) || {};
    blocks.push(
      kind === 'view'
        ? `📢 <b>${esc(x.title)}</b> | گرید ${x.grade}\n      💰 ${usdtFa(pay)} هر ۱۰۰۰ بازدید`
        : `📢 <b>${esc(x.title)}</b> | گرید ${x.grade}\n      ${SLOTS[meta.slot] || ''} | ${faDateTime(x.starts_at)} | 💰 ${usdtFa(pay)}`,
    );
    rows.push([[clip(`📌 دریافت | ${x.title}`, 48), `rs:${x.id}`, PRIMARY]]);
  }
  await c.show(msg(title('', SECTION_TITLE[kind]), blocks.join('\n\n')), { reply_markup: ikb([...rows, [HUB]]) });
}

async function takePost(c, [cid, mid]) {
  const camp = await getCampaign(Number(cid));
  if (!camp || camp.status !== 'running') return c.toast('این تبلیغ دیگر فعال نیست.', true);
  const mine = await eligibleChannels(c.user.id, camp.grade);
  if (!mine.length) return c.toast('کانال عمومی تاییدشده‌ای با این گرید ندارید.', true);
  if (!mid && mine.length > 1) {
    await c.toast();
    await c.reply('برای کدام کانال؟', { reply_markup: ikb(mine.map((m) => [[clip(`📢 ${m.title}`, 48), `rs:${camp.id}:${m.id}`]])) });
    return;
  }
  const media = mine.find((m) => m.id === Number(mid)) || mine[0];
  try {
    await reserve(camp, media);
  } catch (e) {
    if (e instanceof PlacementError) return c.toast(e.message, true);
    throw e;
  }
  if (!postLink(camp)) {
    const post = (parseJson(camp.meta, {}) || {}).post || {};
    try {
      await c.io.call('copyMessage', { chat_id: c.from.id, from_chat_id: post.store_chat_id, message_id: post.store_msg_id });
    } catch (e) {
      if (e instanceof BotApiError) return c.toast('ارسال پست ممکن نشد. به پشتیبانی خبر بدهید.', true);
      throw e;
    }
  }
  await c.toast();
  await c.reply(msg(title('📌', 'تبلیغ برای شما ثبت شد'), await instructions(camp, media), quote('انتشار خودکار تشخیص داده می‌شود؛ بعد از انتشار پیام تایید می‌گیرید.')));
}

async function proxyJobs(c) {
  const jobs = await placementsOf(c.user.id, ['reserved', 'reported'], 'proxy');
  if (!jobs.length) {
    await c.show(msg(title('🛡', 'سفارش‌های پروکسی'), 'سفارشی به شما سپرده نشده. سفارش‌ها را تیم روشا به سرورها می‌سپارد.'), { reply_markup: ikb([[HUB]]) });
    return;
  }
  await c.show(msg(title('🛡', 'سفارش‌های پروکسی شما')), { reply_markup: ikb([[HUB]]) });
  for (const p of jobs) {
    const camp = { ...p, id: p.campaign_id };
    const done = p.status === 'reported';
    await c.reply(
      proxyInstructions(camp) + (done ? '\n\n⏳ <i>گزارش شما ثبت شده؛ منتظر تایید تیم.</i>' : ''),
      done ? {} : { reply_markup: ikb([[['✅ انجام شد', `px:${p.id}`, SUCCESS]]]) },
    );
  }
}

async function proxyDone(c, [pid]) {
  let camp;
  try {
    camp = await proxyReport(Number(pid), c.user.id);
  } catch (e) {
    if (e instanceof PlacementError) return c.toast(e.message, true);
    throw e;
  }
  await notifyAdminsText(c.io, `🛡 سفارش پروکسی #${camp.id} انجام شده اعلام شد؛ منتظر تایید است. /admin`);
  await c.toast('✅ ثبت شد؛ بعد از تایید تیم درآمدتان واریز می‌شود.', true);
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
  r.callback('ah', hub);
  r.callback('as', section);
  r.callback('rs', takePost);
  r.callback('px', proxyDone);
  r.button(B.AD_STATUS, adStatus);
  r.button(B.TOP, top);
  r.button(B.TOOLBOX, toolbox);
}
