// Admin tools for the publisher network: media review queue, acquisition report, campaigns.
// Ported from the Python app/bots/net_admin.py. Campaigns can also be started here, because
// this serverless bot cannot receive the advertiser bot's HTTP calls.

import { BotApiError } from 'sdk';
import { parseIntStrict } from '../../core/digits.js';
import { bar, clip, esc, fa, faDate, faDateTime, fullName, num, usdtFa } from '../../core/format.js';
import { MoneyError, formatUsdt, parseUsdt } from '../../core/money.js';
import { AD_TYPES, GRADES, JOIN_TYPES, SLOTS } from '../../core/adtypes.js';
import { contentFingerprint, parseChannelRef, publicSource, slotBounds, tehranDay, tehranUnix } from '../../core/phase1.js';
import { PLACEMENT_STATUS, PlacementError, assignProxy, proxyCancel, proxyInstructions, proxyFinish, proxyQueue } from '../../services/placements.js';
import { all, get } from '../../services/db.js';
import { KINDS, KIND_ICON, approve, countPending, getMedia, nextPending, reject } from '../../services/media.js';
import { CAMPAIGN_STATUS, acquisitionReport, createCampaign, getCampaign, listCampaigns, setCampaignStatus } from '../../services/network.js';
import { pendingCount as outboxPending } from '../../services/outbox.js';
import { getGlobals, getSetting } from '../../services/settings.js';
import { getById } from '../../services/users.js';
import { DANGER, SUCCESS, T, cancelKb, confirmKb, hint, ikb, mainKb, msg, quote, row, title } from '../ui.js';
import { backHome } from './panel.js';

// ---------------------------------------------------------------- media review

async function mediaQueueView() {
  const m = await nextPending();
  if (!m) return { text: msg(title('🗂', 'بررسی رسانه‌ها'), '✅ رسانه‌ای در انتظار بررسی نیست.'), extra: { reply_markup: ikb([[backHome]]) } };
  const [owner, remaining] = await Promise.all([getById(m.owner_user_id), countPending()]);
  const size = m.kind === 'channel' ? `${num(m.members)} عضو (اندازه‌گیری‌شده)` : `${num(m.declared_users)} کاربر (اعلام‌شده)`;
  const link = m.username && m.kind !== 'proxy' ? `https://t.me/${m.username}` : m.username || '';
  return {
    text: msg(
      title('🗂', `بررسی رسانه (${num(remaining)} در صف)`),
      [
        row('نوع', `${KIND_ICON[m.kind]} ${KINDS[m.kind]}`),
        row('عنوان', `<b>${esc(m.title)}</b>`),
        link ? row('آدرس', esc(link)) : null,
        row('اندازه', size),
        row('دسته', esc(m.category || '—')),
        row('مالک', `${esc(fullName(owner))} (<code>${owner?.tg_id ?? '?'}</code>)`),
        row('ثبت', faDateTime(m.created_at)),
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    extra: { reply_markup: ikb([[['✅ تایید', `Ama:${m.id}`, SUCCESS], ['⛔️ رد', `Amr:${m.id}`, DANGER]], [['🔄 بعدی', 'Amq'], backHome]]) },
  };
}

async function mediaQueue(c) {
  await c.toast();
  const v = await mediaQueueView();
  await c.show(v.text, v.extra);
}

async function mediaApprove(c, [id]) {
  const res = await approve(Number(id), c.from.id);
  if (!res) {
    await c.toast('قبلاً بررسی شده.', true);
    return mediaQueue(c);
  }
  const owner = await getById(res.media.owner_user_id);
  let text = msg(title('✅', 'رسانه شما تایید شد'), `<b>${esc(res.media.title)}</b>`, 'از «🔥 تبلیغ‌های فعال» لینک بگیرید و درآمد را شروع کنید.');
  if (res.founding) {
    text += '\n\n' + quote(`🏅 تبریک! شما جزو نمایش‌دهنده‌های مؤسس روشا هستید و از همین امروز سطح «${esc(owner?.publisher_tier || '')}» را دارید.`);
  }
  if (owner) await c.io.trySend(owner.tg_id, text);
  await c.toast(res.founding ? 'تایید شد (مؤسس)' : 'تایید شد');
  const v = await mediaQueueView();
  await c.show(v.text, v.extra);
}

async function mediaRejectAsk(c, [id]) {
  const m = await getMedia(Number(id));
  if (!m || m.status !== 'pending') {
    await c.toast('قبلاً بررسی شده.', true);
    return mediaQueue(c);
  }
  await c.setState('admin.media_reject', { id: m.id });
  await c.toast();
  await c.reply(msg(`📝 دلیل رد «${esc(m.title)}» را بنویسید:`, hint('برای صاحب رسانه فرستاده می‌شود.')), { reply_markup: cancelKb('دلیل رد') });
}

async function mediaRejectReason(c) {
  const reason = String(c.message.text || '').trim();
  if (!reason) return c.reply('دلیل را به صورت متن بفرستید.');
  const { id } = c.data;
  await c.clearState();
  const m = await reject(id, c.from.id, reason);
  if (!m) return c.reply('قبلاً بررسی شده.', { reply_markup: mainKb(true) });
  const owner = await getById(m.owner_user_id);
  if (owner) {
    await c.io.trySend(
      owner.tg_id,
      msg(title('⛔️', 'رسانه تایید نشد'), `<b>${esc(m.title)}</b>\n📝 دلیل: ${esc(m.reject_reason)}`, quote('بعد از رفع مشکل می‌توانید دوباره ثبت کنید.')),
    );
  }
  await c.reply('⛔️ رد شد.', { reply_markup: mainKb(true) });
  const v = await mediaQueueView();
  await c.reply(v.text, v.extra);
}

// ---------------------------------------------------------------- acquisition report

async function acquisition(c) {
  const [r, cfg] = await Promise.all([acquisitionReport(), getGlobals(['founding.slots'])]);
  await c.toast();
  await c.show(
    msg(
      title('📈', 'گزارش جذب نمایش‌دهنده'),
      [
        row('نمایش‌دهنده تاییدشده', `<b>${num(r.publishers)}</b> (این هفته: ${num(r.week)} رسانه)`),
        row('کانال | ربات | پروکسی', `${num(r.channels)} | ${num(r.bots)} | ${num(r.proxies)}`),
        row('مجموع عضو کانال‌های تاییدشده', num(r.members)),
        row('کاربران اعلام‌شده ربات‌ها و پروکسی‌ها', num(r.declared)),
        row('مؤسس‌ها', `${num(r.founding)} از ${num(cfg['founding.slots'])}`),
        row('عضو جدید ثبت‌شده در ۲۴ ساعت', num(r.joins24)),
      ].join('\n'),
      [
        row('درآمد ثبت‌شده برای نمایش‌دهنده‌ها (خالص)', formatUsdt(r.paid)),
        row('جریمه لفت', formatUsdt(r.penalties)),
        row('درآمد پلتفرم (کارمزدها)', formatUsdt(r.fees)),
      ].join('\n'),
      msg('<b>منبع ورود</b> (کاربران | نمایش‌دهنده تاییدشده)', r.sources.map((s) => `• ${esc(s.src)}: ${num(s.users)} | ${num(s.pubs)}`).join('\n') || '—'),
    ),
    { reply_markup: ikb([[['🔄 به‌روزرسانی', 'Aacq']], [backHome]]) },
  );
}

// ---------------------------------------------------------------- campaigns

async function campaignsView() {
  const [rows, waiting] = await Promise.all([listCampaigns(20), outboxPending()]);
  const lines = rows.map((x) => `${CAMPAIGN_STATUS[x.status] || esc(x.status)} <code>#${x.id}</code> <b>${esc(x.title)}</b>\n      ${bar(x.delivered, x.quota)} ${fa(x.delivered)}/${fa(x.quota)}${x.ext_id != null ? ' · 🔗 تبلیغ‌دهنده' : ''}`);
  const buttons = rows.slice(0, 12).map((x) => [[clip(`#${x.id} ${x.title}`, 48), `Acv:${x.id}`]]);
  return {
    text: msg(
      title('📣', 'کمپین‌ها'),
      lines.length ? lines.join('\n\n') : '📭 هنوز کمپینی نیست.',
      waiting ? hint(`${fa(waiting)} رویداد در صف ارسال به ربات تبلیغ‌دهنده`) : null,
    ),
    extra: { reply_markup: ikb([[['➕ کمپین جدید', 'Acn', SUCCESS]], ...buttons, [backHome]]) },
  };
}

async function campaigns(c) {
  await c.clearState();
  await c.toast();
  const v = await campaignsView();
  await c.show(v.text, v.extra);
}

async function campaignView(c, id, banner = null) {
  const x = await getCampaign(id);
  if (!x) return c.toast('کمپین پیدا نشد', true);
  const places = await all(
    `SELECT p.*, m.title AS mtitle FROM placements p LEFT JOIN media m ON m.id = p.media_id WHERE p.campaign_id = :c ORDER BY p.id DESC LIMIT 15`,
    { c: x.id },
  );
  const actions = [];
  if (x.status === 'running' && x.ad_type === 'proxy') {
    // proxy orders close through the proxy queue (pay or cancel)
  } else if (x.status === 'running') actions.push(['⏸ توقف', `Acs:${x.id}:paused`]);
  if (x.status === 'paused' && x.delivered < x.quota) actions.push(['▶️ ادامه', `Acs:${x.id}:running`, SUCCESS]);
  if (x.status === 'running' || x.status === 'paused') actions.push(['⛔️ پایان', `Acs:${x.id}:cancelled`, DANGER]);
  await c.toast();
  await c.show(
    msg(
      banner ? `<b>${banner}</b>` : null,
      title('📣', `کمپین #${x.id}`),
      [
        row('نوع', `${AD_TYPES[x.ad_type]?.emoji || ''} ${esc(AD_TYPES[x.ad_type]?.label || x.ad_type)}`),
        x.grade ? row('گرید', x.grade) : null,
        x.starts_at ? row('زمان', `${faDateTime(x.starts_at)} تا ${faDateTime(x.ends_at)}`) : null,
        row('عنوان', `<b>${esc(x.title)}</b>`),
        row('کانال', x.username ? `@${esc(x.username)}` : `<code>${x.chat_id}</code>`),
        row('وضعیت', CAMPAIGN_STATUS[x.status] || esc(x.status)),
        row('پیشرفت', `${bar(x.delivered, x.quota)} (${fa(x.delivered)} از ${fa(x.quota)})`),
        row('پیشنهاد هر عضو', x.unit_price ? usdtFa(x.unit_price) : '—'),
        row('منبع', x.ext_id != null ? `ربات تبلیغ‌دهنده (#${x.ext_id})` : 'ساخته‌شده در همین ربات'),
        row('ثبت', faDateTime(x.created_at)),
      ]
        .filter(Boolean)
        .join('\n'),
      places.length ? places.map((p) => `${PLACEMENT_STATUS[p.status] || esc(p.status)} ${esc(p.mtitle || '')}${p.views ? ` · ${fa(p.views)} بازدید` : ''}${p.amount ? ` · ${usdtFa(p.amount)}` : ''}`).join('\n') : null,
    ),
    { reply_markup: ikb([actions, x.ad_type === 'proxy' && x.status === 'running' ? [['🛡 صف پروکسی', 'Axq']] : null, [['🔙 کمپین‌ها', 'Acp']]]) },
  );
}

async function campaignStatus(c, [id, status]) {
  const x = await setCampaignStatus(Number(id), status, c.from.id);
  if (!x) await c.toast('این تغییر ممکن نیست.', true);
  return campaignView(c, Number(id), x ? `✅ ${CAMPAIGN_STATUS[x.status]}` : null);
}

async function newCampaign(c) {
  await c.toast();
  await c.clearState();
  await c.show(msg(title('➕', 'کمپین جدید'), 'نوع تبلیغ را انتخاب کنید:'), {
    reply_markup: ikb([
      [['👥 ممبری', 'Act:member'], ['📥 آپلودری', 'Act:uploader']],
      [['👁 بازدید', 'Act:view'], ['🗓 پست روزانه', 'Act:daily']],
      [['🛡 اسپانسری پروکسی', 'Act:proxy']],
      [['🔙 کمپین‌ها', 'Acp']],
    ]),
  });
}

async function newCampaignType(c, [type]) {
  await c.toast();
  if (type === 'view' || type === 'daily') {
    await c.setState('admin.camp.title', { adType: type });
    return c.reply(msg(title('➕', `کمپین ${AD_TYPES[type].label}`), '1️⃣ عنوان تبلیغ را بفرستید (برای نمایش به نمایش‌دهنده‌ها):'), { reply_markup: cancelKb('عنوان') });
  }
  if (type === 'proxy') {
    await c.setState('admin.camp.pxref', { adType: 'proxy' });
    return c.reply(msg(title('➕', 'اسپانسری پروکسی'), '1️⃣ یوزرنیم کانال عمومی اسپانسر را بفرستید (مثل @channel):'), { reply_markup: cancelKb('@channel') });
  }
  if (!JOIN_TYPES.includes(type)) return null;
  await c.setState('admin.camp.ref', { adType: type });
  const me = await c.io.call('getMe');
  await c.reply(
    msg(
      title('➕', `کمپین ${AD_TYPES[type].label} جدید`),
      `1️⃣ ربات @${esc(me.username)} را ادمین کانال تبلیغ‌دهنده کنید (با دسترسی «دعوت کاربران با لینک»).`,
      '2️⃣ یوزرنیم کانال را بفرستید (مثل @channel یا -100…).',
    ),
    { reply_markup: cancelKb('@channel') },
  );
}

async function campRef(c) {
  const ref = parseChannelRef(c.message.text || '');
  if (ref === null) return c.reply('آدرس کانال معتبر نیست. مثل @channel بفرستید.');
  let chat;
  let mine;
  try {
    chat = await c.io.call('getChat', { chat_id: ref });
    const me = await c.io.call('getMe');
    mine = await c.io.call('getChatMember', { chat_id: chat.id, user_id: me.id });
  } catch (e) {
    if (e instanceof BotApiError) return c.reply('⚠️ کانال پیدا نشد یا ربات عضو آن نیست. ربات را ادمین کنید و دوباره بفرستید.');
    throw e;
  }
  if (chat.type !== 'channel') return c.reply('⚠️ این یک کانال نیست.');
  if (mine?.status !== 'administrator' || !mine.can_invite_users) {
    return c.reply('⚠️ ربات باید ادمین کانال باشد و دسترسی «دعوت کاربران با لینک» داشته باشد. درست کنید و دوباره بفرستید.');
  }
  await c.setState('admin.camp.quota', { ...c.data, chatId: chat.id, username: chat.username || null, title: String(chat.title || '').slice(0, 200) });
  await c.reply(msg(`📢 <b>${esc(chat.title || '')}</b>`, '3️⃣ چند عضو باید جذب شود؟'), { reply_markup: cancelKb('مثلاً ۱۰۰۰') });
}

async function campQuota(c) {
  let n;
  try {
    n = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('فقط عدد بفرستید.');
  }
  if (n < 1 || n > 10_000_000) return c.reply('تعداد باید بین ۱ و ۱۰٬۰۰۰٬۰۰۰ باشد.');
  await c.setState('admin.camp.price', { ...c.data, quota: n });
  await c.reply(msg('4️⃣ مبلغ پیشنهادی هر عضو (فقط برای اولویت نمایش؛ ۰ یعنی پیش‌فرض):', hint('پرداخت به نمایش‌دهنده از «نرخ پرداخت هر سطح» در تنظیمات است.')), {
    reply_markup: cancelKb('مثلاً 0.02'),
  });
}

async function campPrice(c) {
  let price;
  try {
    price = parseUsdt(c.message.text || '');
  } catch (e) {
    if (e instanceof MoneyError) return c.reply(`⚠️ ${esc(e.message)}. دوباره بفرستید.`);
    throw e;
  }
  const data = { ...c.data, unitPrice: price };
  await c.setState('admin.camp.confirm', data);
  await c.reply(
    msg(
      title('🧾', 'تایید کمپین'),
      [row('نوع', esc(AD_TYPES[data.adType || 'member'].label)), row('کانال', `<b>${esc(data.title)}</b>`), row('تعداد', fa(data.quota)), row('پیشنهاد هر عضو', price ? usdtFa(price) : '—')].join('\n'),
      'شروع شود؟ نمایش‌دهنده‌ها بلافاصله آن را در «🔥 تبلیغ‌های فعال» می‌بینند.',
    ),
    { reply_markup: confirmKb('Acc:ok', 'Acc:no', '🚀 شروع کمپین') },
  );
}

async function campConfirm(c, [answer]) {
  const data = await c.claimState('admin.camp.confirm');
  if (!data) return c.toast(T.EXPIRED, true);
  await c.toast();
  if (answer !== 'ok') {
    await c.show('✖️ لغو شد.');
    return c.reply(T.BACK_TO_MAIN, { reply_markup: mainKb(true) });
  }
  const x = await createCampaign({ ...data, adType: data.adType || 'member', adminTgId: c.from.id });
  await c.reply('🚀 کمپین شروع شد.', { reply_markup: mainKb(true) });
  return campaignView(c, x.id);
}

// ---------------------------------------------------------------- view / daily campaigns

async function campTitle(c) {
  const t = String(c.message.text || '').trim();
  if (!t || t.length > 200) return c.reply('عنوان را به صورت متن (حداکثر ۲۰۰ کاراکتر) بفرستید.');
  await c.setState('admin.camp.grade', { ...c.data, title: t });
  await c.reply('2️⃣ گرید کانال‌هایی که این تبلیغ را می‌گیرند:', { reply_markup: ikb([GRADES.map((g) => [`گرید ${g}`, `Acg:${g}`])]) });
}

async function campGrade(c, [g]) {
  const data = await c.claimState('admin.camp.grade');
  if (!data || !GRADES.includes(g)) return c.toast(T.EXPIRED, true);
  await c.toast();
  if (data.adType === 'view') {
    await c.setState('admin.camp.quota2', { ...data, grade: g });
    return c.reply('3️⃣ چند بازدید لازم است؟', { reply_markup: cancelKb('مثلاً 50000') });
  }
  await c.setState('admin.camp.slot', { ...data, grade: g });
  await c.reply('3️⃣ بازه پست:', { reply_markup: ikb([Object.entries(SLOTS).map(([k, v]) => [v, `Acl:${k}`])]) });
}

async function campSlot(c, [slot]) {
  const data = await c.claimState('admin.camp.slot');
  if (!data || !SLOTS[slot]) return c.toast(T.EXPIRED, true);
  await c.toast();
  const days = Math.max(1, Math.min(14, await getSetting('daily.days_ahead')));
  const today = tehranDay(nowUnixLocal());
  const rows = [];
  for (let i = 0; i <= days; i++) {
    const ymd = tehranDay(tehranUnix(today, '12:00') + i * 86400);
    rows.push([[faDate(tehranUnix(ymd, '12:00')), `Acd:${ymd}`]]);
  }
  await c.setState('admin.camp.date', { ...data, slot });
  await c.reply('4️⃣ تاریخ:', { reply_markup: ikb(rows) });
}

async function campDate(c, [ymd]) {
  const data = await c.claimState('admin.camp.date');
  if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return c.toast(T.EXPIRED, true);
  await c.toast();
  const g = await getGlobals(['daily.time.day', 'daily.time.prenight', 'daily.time.night', 'daily.night_end']);
  const [startsAt, endsAt] = slotBounds(data.slot, ymd, {
    day: g['daily.time.day'],
    prenight: g['daily.time.prenight'],
    night: g['daily.time.night'],
    night_end: g['daily.night_end'],
  });
  if (startsAt <= nowUnixLocal()) {
    await c.setState('admin.camp.date', data);
    return c.reply('⚠️ این زمان گذشته است. تاریخ دیگری انتخاب کنید.');
  }
  await c.setState('admin.camp.quota2', { ...data, startsAt, endsAt });
  await c.reply(msg(`⏰ ${faDateTime(startsAt)} تا ${faDateTime(endsAt)}`, '5️⃣ در چند کانال منتشر شود؟'), { reply_markup: cancelKb('مثلاً 10') });
}

async function campQuota2(c) {
  let n;
  try {
    n = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('فقط عدد بفرستید.');
  }
  if (n < 1 || n > 100_000_000) return c.reply('عدد معتبر نیست.');
  await c.setState('admin.camp.post', { ...c.data, quota: n });
  await c.reply(
    msg(
      '6️⃣ پست تبلیغ را بفرستید:',
      hint('فوروارد از یک کانال عمومی ← نمایش‌دهنده‌ها همان پست را فوروارد می‌کنند (بازدید با میانگین پست‌های اطراف).\nارسال مستقیم ← نمایش‌دهنده‌ها کپی آن را منتشر می‌کنند. این پیام را از گفت‌وگو با ربات پاک نکنید.'),
    ),
    { reply_markup: cancelKb('پست تبلیغ') },
  );
}

async function campPost(c) {
  const m = c.message;
  const src = publicSource(m);
  const post = src
    ? { mode: 'forward', src_chat_id: src.chatId, src_username: src.username, src_msg_id: src.messageId }
    : { mode: 'copy', store_chat_id: m.chat.id, store_msg_id: m.message_id, fp: await contentFingerprint(m) };
  const data = { ...c.data, post };
  await c.setState('admin.camp.confirm2', data);
  await c.reply(
    msg(
      title('🧾', 'تایید کمپین'),
      [
        row('نوع', esc(AD_TYPES[data.adType].label)),
        row('عنوان', `<b>${esc(data.title)}</b>`),
        row('گرید', data.grade),
        data.slot ? row('بازه', `${SLOTS[data.slot]} | ${faDateTime(data.startsAt)}`) : null,
        row(data.adType === 'view' ? 'بازدید' : 'کانال', fa(data.quota)),
        row('حالت پست', post.mode === 'forward' ? `فوروارد از @${esc(post.src_username)}` : 'کپی'),
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    { reply_markup: confirmKb('Acx:ok', 'Acx:no', '🚀 شروع کمپین') },
  );
}

async function campConfirm2(c, [answer]) {
  const data = await c.claimState('admin.camp.confirm2');
  if (!data) return c.toast(T.EXPIRED, true);
  await c.toast();
  if (answer !== 'ok') {
    await c.show('✖️ لغو شد.');
    return c.reply(T.BACK_TO_MAIN, { reply_markup: mainKb(true) });
  }
  const meta = data.adType === 'proxy' ? { username: data.username, thousands: data.thousands, hours: data.hours } : { post: data.post, slot: data.slot || null };
  const x = await createCampaign({
    chatId: data.chatId || 0,
    username: data.username || null,
    title: data.title,
    quota: data.quota,
    adType: data.adType,
    adminTgId: c.from.id,
    grade: data.grade || null,
    startsAt: data.startsAt || null,
    endsAt: data.endsAt || null,
    meta,
  });
  await c.reply('🚀 کمپین شروع شد.', { reply_markup: mainKb(true) });
  return campaignView(c, x.id);
}

// ---------------------------------------------------------------- proxy sponsorship

async function pxRef(c) {
  const ref = parseChannelRef(c.message.text || '');
  if (typeof ref !== 'string') return c.reply('یوزرنیم کانال عمومی را مثل @channel بفرستید.');
  let chat;
  try {
    chat = await c.io.call('getChat', { chat_id: ref });
  } catch (e) {
    if (e instanceof BotApiError) return c.reply('⚠️ کانال پیدا نشد.');
    throw e;
  }
  await c.setState('admin.camp.pxk', { ...c.data, chatId: chat.id, username: chat.username || ref.slice(1), title: String(chat.title || ref).slice(0, 200) });
  await c.reply('2️⃣ چند هزار کانکشن؟', { reply_markup: cancelKb('مثلاً 5') });
}

async function pxThousands(c) {
  let n;
  try {
    n = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('فقط عدد بفرستید.');
  }
  if (n < 1 || n > 100_000) return c.reply('عدد معتبر نیست.');
  await c.setState('admin.camp.pxh', { ...c.data, thousands: n });
  await c.reply('3️⃣ چند ساعت؟', { reply_markup: cancelKb('مثلاً 24') });
}

async function pxHours(c) {
  let n;
  try {
    n = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('فقط عدد بفرستید.');
  }
  if (n < 1 || n > 24 * 60) return c.reply('عدد معتبر نیست.');
  await c.setState('admin.camp.pxs', { ...c.data, hours: n });
  await c.reply('4️⃣ زمان شروع به وقت تهران (مثل 1405-09-20 14:00 میلادی: 2026-12-10 14:00):', { reply_markup: cancelKb('2026-12-10 14:00') });
}

async function pxStart(c) {
  const m = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})$/.exec(String(c.message.text || '').trim());
  if (!m) return c.reply('به شکل 2026-12-10 14:00 بفرستید.');
  const startsAt = tehranUnix(m[1], m[2]);
  if (!Number.isFinite(startsAt) || startsAt < nowUnixLocal() - 3600) return c.reply('این زمان معتبر نیست یا گذشته است.');
  const data = { ...c.data, startsAt, endsAt: startsAt + c.data.hours * 3600, quota: 1 };
  await c.setState('admin.camp.confirm2', data);
  await c.reply(
    msg(
      title('🧾', 'تایید سفارش پروکسی'),
      [row('کانال', `@${esc(data.username)}`), row('کانکشن', `${fa(data.thousands)} هزار`), row('مدت', `${fa(data.hours)} ساعت`), row('شروع', faDateTime(startsAt))].join('\n'),
    ),
    { reply_markup: confirmKb('Acx:ok', 'Acx:no', '🚀 ثبت سفارش') },
  );
}

async function proxyQueueView(c) {
  await c.toast();
  const rows = await proxyQueue();
  if (!rows.length) return c.show(msg(title('🛡', 'صف پروکسی'), '✅ سفارش پروکسی بازی نیست.'), { reply_markup: ikb([[backHome]]) });
  const lines = [];
  const buttons = [];
  for (const x of rows) {
    const media = x.pmedia ? await get('SELECT title FROM media WHERE id = :id', { id: x.pmedia }) : null;
    lines.push(`<code>#${x.id}</code> @${esc(x.username || '')} | ${faDateTime(x.starts_at)}\n      ${x.pid ? `${PLACEMENT_STATUS[x.pstatus]} ${esc(media?.title || '')}` : '⚪️ سپرده نشده'}`);
    const r = [[`👤 سپردن #${x.id}`, `Axa:${x.id}`]];
    if (x.pid) r.push(['✅ پرداخت', `Axf:${x.pid}:ok`, SUCCESS], ['⛔️ ناموفق', `Axf:${x.pid}:no`, DANGER]);
    buttons.push(r, [[`✖️ لغو سفارش #${x.id}`, `Axc:${x.id}`]]);
  }
  await c.show(msg(title('🛡', 'صف پروکسی'), lines.join('\n\n')), { reply_markup: ikb([...buttons, [backHome]]) });
}

async function proxyAssignPick(c, [cid, mid]) {
  const camp = await getCampaign(Number(cid));
  if (!mid) {
    await c.toast();
    const servers = await all(`SELECT * FROM media WHERE kind = 'proxy' AND status = 'approved' ORDER BY declared_users DESC LIMIT 20`);
    if (!servers.length) return c.toast('سرور پروکسی تاییدشده‌ای نیست.', true);
    return c.reply(`سفارش #${camp?.id} به کدام سرور سپرده شود؟`, {
      reply_markup: ikb(servers.map((m) => [[clip(`🛡 ${m.title} (${num(m.declared_users)})`, 48), `Axa:${cid}:${m.id}`]])),
    });
  }
  const media = await getMedia(Number(mid));
  let p;
  try {
    p = await assignProxy(camp, media);
  } catch (e) {
    if (e instanceof PlacementError) return c.toast(e.message, true);
    throw e;
  }
  const owner = await getById(p.publisher_user_id);
  if (owner) {
    await c.io.trySend(owner.tg_id, proxyInstructions(camp), { reply_markup: ikb([[['✅ انجام شد', `px:${p.id}`, SUCCESS]]]) });
  }
  await c.toast('سپرده شد.');
  return proxyQueueView(c);
}

async function proxyDecide(c, [pid, answer]) {
  let res;
  try {
    res = await proxyFinish(Number(pid), answer === 'ok');
  } catch (e) {
    if (e instanceof PlacementError) return c.toast(e.message, true);
    throw e;
  }
  const owner = await getById(res.placement.publisher_user_id);
  if (owner) {
    await c.io.trySend(
      owner.tg_id,
      answer === 'ok'
        ? msg(title('💰', 'درآمد اسپانسری پروکسی ثبت شد'), `📢 ${esc(res.camp.title)}`, row('درآمد', usdtFa(res.placement.amount), '💵'))
        : msg(title('⛔️', 'اسپانسری پروکسی تایید نشد'), `📢 ${esc(res.camp.title)}`),
    );
  }
  await c.toast(answer === 'ok' ? 'پرداخت شد.' : 'ثبت شد.');
  return proxyQueueView(c);
}

async function proxyCancelOrder(c, [cid]) {
  try {
    await proxyCancel(Number(cid));
  } catch (e) {
    if (e instanceof PlacementError) return c.toast(e.message, true);
    throw e;
  }
  await c.toast('لغو شد.');
  return proxyQueueView(c);
}

function nowUnixLocal() {
  return Math.floor(Date.now() / 1000);
}

export function register(r) {
  r.callback('Act', newCampaignType);
  r.callback('Acg', campGrade);
  r.callback('Acl', campSlot);
  r.callback('Acd', campDate);
  r.callback('Acx', campConfirm2);
  r.callback('Axq', proxyQueueView);
  r.callback('Axa', proxyAssignPick);
  r.callback('Axf', proxyDecide);
  r.callback('Axc', proxyCancelOrder);
  r.state('admin.camp.title', campTitle, { admin: true });
  r.state('admin.camp.quota2', campQuota2, { admin: true });
  r.state('admin.camp.post', campPost, { admin: true, anyMessage: true });
  r.state('admin.camp.pxref', pxRef, { admin: true });
  r.state('admin.camp.pxk', pxThousands, { admin: true });
  r.state('admin.camp.pxh', pxHours, { admin: true });
  r.state('admin.camp.pxs', pxStart, { admin: true });
  for (const st of ['admin.camp.grade', 'admin.camp.slot', 'admin.camp.date', 'admin.camp.confirm2']) {
    r.state(st, (c) => c.reply('👆 لطفاً با دکمه‌های پیام بالا پاسخ دهید.'), { admin: true });
  }
  r.callback('Amq', mediaQueue);
  r.callback('Ama', mediaApprove);
  r.callback('Amr', mediaRejectAsk);
  r.state('admin.media_reject', mediaRejectReason, { admin: true });
  r.callback('Aacq', acquisition);
  r.callback('Acp', campaigns);
  r.callback('Acv', (c, [id]) => campaignView(c, Number(id)));
  r.callback('Acs', campaignStatus);
  r.callback('Acn', newCampaign);
  r.callback('Acc', campConfirm);
  r.state('admin.camp.ref', campRef, { admin: true });
  r.state('admin.camp.quota', campQuota, { admin: true });
  r.state('admin.camp.price', campPrice, { admin: true });
  r.state('admin.camp.confirm', (c) => c.reply('👆 لطفاً با دکمه‌های پیام بالا پاسخ دهید.'), { admin: true });
}
