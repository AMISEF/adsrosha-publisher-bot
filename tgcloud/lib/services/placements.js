// View, daily-post and proxy campaigns on the publisher side (update 2).
// Ported from the Python app/net/placements.py.
//
// A placement is one medium running one campaign: reserved → live (posted) → paid | failed.
// Proxy placements go reserved (assigned) → reported (owner says done) → paid | failed (admin decides).
// Posts are detected from the channel's own updates (channel_post: the bot is admin of every
// registered channel); views and deletions come from the channel's public page (counter.js).
//
// No transactions on this platform: every state change is one guarded UPDATE … RETURNING, and
// money moves only through ledger.post with an idempotency key.

import { GRADES, SLOTS } from '../core/adtypes.js';
import { esc, faDateTime, fa, nowUnix, usdtFa } from '../core/format.js';
import { USER_MAIN, transferLegs } from '../core/ledger_rules.js';
import { contentFingerprint, gradeOf, neighborsAverage, onTime, publicSource } from '../core/phase1.js';
import * as counter from './counter.js';
import { all, get, parseJson, run } from './db.js';
import * as ledger from './ledger.js';
import { enqueue } from './outbox.js';
import { getGlobals, getSetting } from './settings.js';

export const OPEN = ['reserved', 'live'];

export class PlacementError extends Error {}

export const PLACEMENT_STATUS = {
  reserved: '⏳ رزرو',
  live: '🟢 منتشرشده',
  reported: '📨 گزارش‌شده',
  paid: '💰 پرداخت‌شده',
  failed: '⛔️ ناموفق',
};

const metaOf = (camp) => (typeof camp?.meta === 'string' ? parseJson(camp.meta, {}) : camp?.meta || {}) || {};

// ---------------------------------------------------------------- eligibility

export async function gradeLists() {
  const g = await getGlobals(GRADES.map((x) => `grade.${x}`));
  return Object.fromEntries(GRADES.map((x) => [x, g[`grade.${x}`] || []]));
}

export async function mediaGrade(media) {
  return gradeOf(media.category, await gradeLists());
}

/** Approved public channels of this user (view and daily need a page the counter can read). */
export async function eligibleChannels(userId, grade = null) {
  const rows = await all(
    `SELECT * FROM media WHERE owner_user_id = :u AND kind = 'channel' AND status = 'approved'
       AND username IS NOT NULL AND username != '' ORDER BY id`,
    { u: userId },
  );
  if (grade == null) return rows;
  const lists = await gradeLists();
  return rows.filter((m) => gradeOf(m.category, lists) === grade);
}

/** campaign id → { n: open placements, est: sum of their view estimates }. */
async function counts(ids) {
  if (!ids.length) return {};
  const params = Object.fromEntries(ids.map((id, i) => [`c${i}`, id]));
  const rows = await all(
    `SELECT campaign_id, count(*) AS n, COALESCE(SUM(estimate), 0) AS est FROM placements
     WHERE campaign_id IN (${ids.map((_, i) => `:c${i}`).join(', ')}) AND status IN ('reserved', 'live')
     GROUP BY campaign_id`,
    params,
  );
  return Object.fromEntries(rows.map((r) => [r.campaign_id, { n: Number(r.n), est: Number(r.est) }]));
}

/** View and daily campaigns that still take new placements for this grade. */
export async function openCampaigns(adType, grade) {
  const rows = await all(
    `SELECT * FROM net_campaigns WHERE ad_type = :ad AND status = 'running' AND grade = :g
     ORDER BY unit_price DESC, id LIMIT 20`,
    { ad: adType, g: grade },
  );
  const cnt = await counts(rows.map((c) => c.id));
  const now = nowUnix();
  const tolerance = (await getSetting('daily.tolerance_minutes')) * 60;
  return rows.filter((c) => {
    const { n = 0, est = 0 } = cnt[c.id] || {};
    if (adType === 'view') return c.delivered + est < c.quota;
    if (adType === 'daily') return c.starts_at && now <= c.starts_at + tolerance && c.delivered + n < c.quota;
    return false;
  });
}

/** What the publisher gets for one placement (view: per 1000 views). */
export async function payoutRate(camp) {
  const m = metaOf(camp);
  if (camp.ad_type === 'view') return Number((await getSetting('view.payout'))?.[camp.grade] || 0);
  if (camp.ad_type === 'daily') return Number((await getSetting(`daily.payout.${m.slot}`))?.[camp.grade] || 0);
  if (camp.ad_type === 'proxy') return (await getSetting('proxy.payout')) * Number(m.thousands || 0) * Number(m.hours || 0);
  return 0;
}

// ---------------------------------------------------------------- reserve (a publisher takes a campaign)

export async function getPlacement(id) {
  return get('SELECT * FROM placements WHERE id = :id', { id });
}

export async function reserve(camp, media) {
  if (!camp || camp.status !== 'running' || !['view', 'daily'].includes(camp.ad_type)) throw new PlacementError('این تبلیغ دیگر فعال نیست.');
  if (media.kind !== 'channel' || media.status !== 'approved' || !media.username) {
    throw new PlacementError('این تبلیغ فقط برای کانال‌های عمومی تاییدشده است.');
  }
  if ((await mediaGrade(media)) !== camp.grade) throw new PlacementError('گرید این کانال با این تبلیغ جور نیست.');
  const existing = await get('SELECT * FROM placements WHERE campaign_id = :c AND media_id = :m', { c: camp.id, m: media.id });
  if (existing) return existing;
  if (!(await openCampaigns(camp.ad_type, camp.grade)).some((c) => c.id === camp.id)) throw new PlacementError('ظرفیت این تبلیغ پر شده است.');
  let estimate = 0;
  if (camp.ad_type === 'view') estimate = (await counter.recentAverage(media.username)) || Math.max(Math.floor(Number(media.members) / 10), 1);
  await run(
    `INSERT INTO placements (campaign_id, media_id, publisher_user_id, chat_id, estimate) VALUES (:c, :m, :p, :chat, :e)
     ON CONFLICT (campaign_id, media_id) DO NOTHING`,
    { c: camp.id, m: media.id, p: media.owner_user_id, chat: media.chat_id, e: estimate },
  );
  return get('SELECT * FROM placements WHERE campaign_id = :c AND media_id = :m', { c: camp.id, m: media.id });
}

export function postLink(camp) {
  const post = metaOf(camp).post || {};
  if (post.mode === 'forward' && post.src_username) return `https://t.me/${post.src_username}/${post.src_msg_id}`;
  return null;
}

export async function instructions(camp, media) {
  const link = postLink(camp);
  const lines = [
    link
      ? `این پست را از لینک زیر در کانال <b>${esc(media.title)}</b> فوروارد کنید:\n${link}`
      : `پستی که همین الان فرستادیم را در کانال <b>${esc(media.title)}</b> فوروارد کنید (بدون نام فرستنده) یا کپی کنید.`,
  ];
  if (camp.ad_type === 'daily') {
    const tolerance = await getSetting('daily.tolerance_minutes');
    lines.push(`⏰ زمان انتشار: <b>${faDateTime(camp.starts_at)}</b> (حداکثر ${fa(tolerance)} دقیقه زودتر یا دیرتر)`);
    lines.push(`📌 پست باید تا <b>${faDateTime(camp.ends_at)}</b> بماند.`);
    if (metaOf(camp).slot === 'night') lines.push('🌙 تا پایان بازه، پست دیگری بعد از این پست نگذارید.');
  } else {
    lines.push('📊 بازدید پست شمرده و درآمدتان خودکار ثبت می‌شود.');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------- channel posts (detection)

async function matches(camp, message) {
  const post = metaOf(camp).post || {};
  if (post.mode === 'forward') {
    const src = publicSource(message);
    return Boolean(src) && Number(src.chatId) === Number(post.src_chat_id) && Number(src.messageId) === Number(post.src_msg_id);
  }
  return Boolean(post.fp) && (await contentFingerprint(message)) === post.fp;
}

const card = (head, name, body) => [`<b>${head}</b>`, `📢 ${esc(name)}`, body].filter(Boolean).join('\n\n');

/** Mark matching placements live; catch posts that break a night slot. Returns [{ userId, text }]. */
export async function onChannelPost(message) {
  const notices = [];
  const rows = await all(
    `SELECT p.id AS pid, p.status AS pstatus, p.message_id AS pmsg, p.publisher_user_id, c.*
     FROM placements p JOIN net_campaigns c ON c.id = p.campaign_id
     WHERE p.chat_id = :chat AND p.status IN ('reserved', 'live') AND c.ad_type IN ('view', 'daily')`,
    { chat: message.chat.id },
  );
  if (!rows.length) return notices;
  const now = Number(message.date) || nowUnix();
  const tolerance = await getSetting('daily.tolerance_minutes');
  for (const r of rows) {
    const camp = r;
    if (r.pstatus === 'reserved' && (await matches(camp, message))) {
      const late = camp.ad_type === 'daily' && !onTime(now, camp.starts_at, tolerance);
      const res = await run(
        `UPDATE placements SET message_id = :msg, posted_at = :now, status = :s, note = :note
         WHERE id = :id AND status = 'reserved' RETURNING id`,
        { msg: message.message_id, now, s: late ? 'failed' : 'live', note: late ? 'خارج از زمان مجاز منتشر شد' : '', id: r.pid },
      );
      if (!res.rows?.length) continue;
      notices.push({
        userId: r.publisher_user_id,
        text: late
          ? card('⚠️ پست خارج از زمان', camp.title, 'این پست در بازه مجاز منتشر نشد و درآمدی ندارد.')
          : card('✅ پست تبلیغ ثبت شد', camp.title, '<i>آن را تا پایان زمان تبلیغ حذف نکنید.</i>'),
      });
    } else if (
      r.pstatus === 'live' && camp.ad_type === 'daily' && metaOf(camp).slot === 'night' &&
      Number(message.message_id) !== Number(r.pmsg) && camp.ends_at && now < camp.ends_at
    ) {
      const res = await run(
        `UPDATE placements SET status = 'failed', note = 'پست دیگری در بازه شبانه منتشر شد' WHERE id = :id AND status = 'live' RETURNING id`,
        { id: r.pid },
      );
      if (res.rows?.length) {
        notices.push({
          userId: r.publisher_user_id,
          text: card('⚠️ قانون پست شبانه رعایت نشد', camp.title, 'بعد از پست شبانه تا پایان بازه پست دیگری منتشر شد؛ این تبلیغ درآمدی ندارد.'),
        });
      }
    }
  }
  return notices;
}

// ---------------------------------------------------------------- paying and reporting

async function events(camp, list) {
  if (camp?.ext_id == null || !list.length) return; // created here: no advertiser bot to tell
  await enqueue('/bridge/events', { events: list.map((e) => ({ ...e, campaign_id: Number(camp.ext_id) })) });
}

const progressEv = (camp, delivered) => ({ event_id: `progress:${camp.ext_id}:${delivered}`, type: 'progress', delivered });
const closeEv = (camp) => ({ event_id: `close:${camp.ext_id}`, type: 'close' });

async function pay(p, amount, kind, what) {
  if (amount <= 0) return 0;
  const payouts = await ledger.systemAccountId('network:payouts');
  const main = await ledger.userAccountId(p.publisher_user_id, USER_MAIN);
  try {
    await ledger.post({
      kind,
      legs: transferLegs(payouts, main, amount),
      idempotencyKey: `${kind}:${p.id}`,
      description: `${what} کمپین ${p.campaign_id}`,
      meta: { campaign_id: p.campaign_id, media_id: p.media_id, placement_id: p.id },
    });
  } catch (e) {
    if (!(e instanceof ledger.DuplicateTransaction)) throw e;
  }
  return amount;
}

/** Claim a placement for settling: live → settling (only one invocation wins). */
async function claim(id, from = 'live') {
  const res = await run(`UPDATE placements SET status = 'settling' WHERE id = :id AND status = :f RETURNING *`, { id, f: from });
  return res.rows?.[0] || null;
}

async function finish(id, fields) {
  const keys = Object.keys(fields);
  await run(`UPDATE placements SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id`, { ...fields, id });
}

/** Add delivered units; closes the campaign when full. Returns the updated campaign. */
async function deliver(campId, n, { close = false } = {}) {
  const res = await run(
    `UPDATE net_campaigns SET delivered = MIN(quota, delivered + :n), updated_at = :now,
       status = CASE WHEN status = 'running' AND (:close = 1 OR delivered + :n >= quota) THEN 'done' ELSE status END
     WHERE id = :id RETURNING *`,
    { n, id: campId, now: nowUnix(), close: close ? 1 : 0 },
  );
  return res.rows?.[0] || null;
}

async function measure(camp, p, media, neighbors) {
  const alive = await counter.exists(media.username, p.message_id);
  if (alive === null) return ['wait', 0];
  if (!alive) return ['gone', 0];
  if ((metaOf(camp).post || {}).mode === 'forward') {
    const near = await counter.around(media.username, p.message_id);
    if (near === null) return ['wait', 0];
    return ['ok', neighborsAverage(near, Number(p.message_id), neighbors) || 0];
  }
  const views = await counter.postViews(media.username, p.message_id);
  return views === null ? ['wait', 0] : ['ok', views];
}

/** View posts older than view.settle_hours: count, pay, report. Returns [{ userId, text }]. */
export async function settleViews({ limit = 5 } = {}) {
  const [hours, neighbors] = await Promise.all([getSetting('view.settle_hours'), getSetting('view.neighbors')]);
  const due = await all(
    `SELECT p.id FROM placements p JOIN net_campaigns c ON c.id = p.campaign_id
     WHERE c.ad_type = 'view' AND p.status = 'live' AND p.posted_at <= :t ORDER BY p.posted_at LIMIT :lim`,
    { t: nowUnix() - hours * 3600, lim: limit },
  );
  const notices = [];
  for (const { id } of due) {
    let p = await getPlacement(id);
    const camp = await get('SELECT * FROM net_campaigns WHERE id = :id', { id: p.campaign_id });
    const media = await get('SELECT * FROM media WHERE id = :id', { id: p.media_id });
    const [status, views] = await measure(camp, p, media, neighbors);
    if (status === 'wait') continue;
    p = await claim(id);
    if (!p) continue;
    if (status === 'gone') {
      await finish(id, { status: 'failed', note: 'پست قبل از شمارش حذف شد' });
      notices.push({ userId: p.publisher_user_id, text: card('⚠️ پست تبلیغ حذف شده بود', camp.title, 'این تبلیغ درآمدی ندارد.') });
      continue;
    }
    const fresh = await get('SELECT * FROM net_campaigns WHERE id = :id', { id: camp.id });
    const credited = Math.max(0, Math.min(views, fresh.quota - fresh.delivered));
    const amount = await pay(p, Math.floor((credited * (await payoutRate(fresh))) / 1000), 'view_earning', 'بازدید');
    await finish(id, { status: 'paid', views: credited, amount });
    if (credited) {
      const after = await deliver(camp.id, credited);
      const list = [progressEv(after, after.delivered)];
      if (after.status === 'done' && fresh.status === 'running') list.push(closeEv(after));
      await events(after, list);
    }
    notices.push({
      userId: p.publisher_user_id,
      text: card('💰 درآمد بازدید ثبت شد', camp.title, `👁 بازدید: <b>${fa(credited)}</b>\n💵 درآمد: <b>${usdtFa(amount)}</b>`),
    });
  }
  return notices;
}

/** Every minute: daily-post reminders, no-shows, payments; closing finished campaigns. */
export async function tick({ limit = 10 } = {}) {
  const now = nowUnix();
  const notices = [];
  const tolerance = (await getSetting('daily.tolerance_minutes')) * 60;

  // reminders 30 minutes before, no-shows after the tolerance
  const reserved = await all(
    `SELECT p.id, p.publisher_user_id, p.reminded, c.title, c.starts_at FROM placements p JOIN net_campaigns c ON c.id = p.campaign_id
     WHERE c.ad_type = 'daily' AND p.status = 'reserved'`,
  );
  for (const r of reserved) {
    if (!Number(r.reminded) && r.starts_at - 1800 <= now && now < r.starts_at) {
      const res = await run(`UPDATE placements SET reminded = 1 WHERE id = :id AND reminded = 0 RETURNING id`, { id: r.id });
      if (res.rows?.length) notices.push({ userId: r.publisher_user_id, text: card('⏰ یادآوری پست تبلیغ', r.title, `ساعت <b>${faDateTime(r.starts_at)}</b> پست را منتشر کنید.`) });
    } else if (now > r.starts_at + tolerance) {
      await run(`UPDATE placements SET status = 'failed', note = 'در زمان مقرر منتشر نشد' WHERE id = :id AND status = 'reserved'`, { id: r.id });
    }
  }

  // pay daily posts whose slot has ended
  const due = await all(
    `SELECT p.id FROM placements p JOIN net_campaigns c ON c.id = p.campaign_id
     WHERE c.ad_type = 'daily' AND p.status = 'live' AND c.ends_at <= :now LIMIT :lim`,
    { now, lim: limit },
  );
  for (const { id } of due) {
    const p0 = await getPlacement(id);
    const media = await get('SELECT * FROM media WHERE id = :id', { id: p0.media_id });
    const alive = await counter.exists(media.username, p0.message_id);
    if (alive === null && now < (await get('SELECT ends_at FROM net_campaigns WHERE id = :id', { id: p0.campaign_id })).ends_at + 3 * 3600) {
      continue; // page hiccup: try again next minute (after 3h, pay without the check)
    }
    const p = await claim(id);
    if (!p) continue;
    const camp = await get('SELECT * FROM net_campaigns WHERE id = :id', { id: p.campaign_id });
    if (alive === false) {
      await finish(id, { status: 'failed', note: 'قبل از پایان زمان حذف شد' });
      notices.push({ userId: p.publisher_user_id, text: card('⚠️ پست تبلیغ زودتر حذف شده بود', camp.title, 'این تبلیغ درآمدی ندارد.') });
      continue;
    }
    const amount = await pay(p, await payoutRate(camp), 'daily_earning', 'پست روزانه');
    await finish(id, { status: 'paid', amount });
    const after = await deliver(camp.id, 1);
    await events(after, [progressEv(after, after.delivered)]);
    notices.push({ userId: p.publisher_user_id, text: card('💰 درآمد پست روزانه ثبت شد', camp.title, `💵 درآمد: <b>${usdtFa(amount)}</b>`) });
  }

  // close campaigns with nothing left to do
  const maxDays = await getSetting('view.max_days');
  const camps = await all(`SELECT * FROM net_campaigns WHERE status = 'running' AND ad_type IN ('view', 'daily')`);
  const cnt = await counts(camps.map((c) => c.id));
  for (const c of camps) {
    const busy = (cnt[c.id]?.n || 0) > 0;
    const ended = (c.ad_type === 'daily' && c.ends_at && now >= c.ends_at + 900) || (c.ad_type === 'view' && now >= c.created_at + maxDays * 86400);
    if (ended && !busy) {
      const res = await run(`UPDATE net_campaigns SET status = 'done', updated_at = :now WHERE id = :id AND status = 'running' RETURNING *`, { id: c.id, now });
      if (res.rows?.length) await events(res.rows[0], [closeEv(res.rows[0])]);
    }
  }
  // view reservations never posted within two days free their estimate
  await run(
    `UPDATE placements SET status = 'failed', note = 'منتشر نشد'
     WHERE status = 'reserved' AND created_at <= :t AND campaign_id IN (SELECT id FROM net_campaigns WHERE ad_type = 'view')`,
    { t: now - 2 * 86400 },
  );
  return notices;
}

// ---------------------------------------------------------------- lists

export async function placementsOf(userId, statuses = ['reserved', 'live', 'reported'], adType = null) {
  return all(
    `SELECT p.*, c.title, c.ad_type, c.starts_at, c.ends_at, c.meta, c.grade FROM placements p JOIN net_campaigns c ON c.id = p.campaign_id
     WHERE p.publisher_user_id = :u AND p.status IN (${statuses.map((_, i) => `:s${i}`).join(', ')}) ${adType ? 'AND c.ad_type = :ad' : ''}
     ORDER BY p.id DESC LIMIT 20`,
    { u: userId, ...Object.fromEntries(statuses.map((s, i) => [`s${i}`, s])), ...(adType ? { ad: adType } : {}) },
  );
}

// ---------------------------------------------------------------- proxy sponsorship (admin-assigned)

export async function proxyQueue() {
  return all(
    `SELECT c.*, p.id AS pid, p.status AS pstatus, p.media_id AS pmedia FROM net_campaigns c
     LEFT JOIN placements p ON p.campaign_id = c.id AND p.status IN ('reserved', 'reported')
     WHERE c.ad_type = 'proxy' AND c.status = 'running' ORDER BY c.starts_at, c.id LIMIT 20`,
  );
}

export async function assignProxy(camp, media) {
  if (!camp || camp.ad_type !== 'proxy' || camp.status !== 'running') throw new PlacementError('این سفارش فعال نیست.');
  if (media?.kind !== 'proxy' || media.status !== 'approved') throw new PlacementError('این رسانه سرور پروکسی تاییدشده نیست.');
  const busy = await get(`SELECT id FROM placements WHERE campaign_id = :c AND status IN ('reserved', 'reported') AND media_id != :m`, { c: camp.id, m: media.id });
  if (busy) await run(`UPDATE placements SET status = 'failed', note = 'به سرور دیگری سپرده شد' WHERE id = :id AND status IN ('reserved', 'reported')`, { id: busy.id });
  await run(
    `INSERT INTO placements (campaign_id, media_id, publisher_user_id, status) VALUES (:c, :m, :p, 'reserved')
     ON CONFLICT (campaign_id, media_id) DO UPDATE SET status = 'reserved', note = ''`,
    { c: camp.id, m: media.id, p: media.owner_user_id },
  );
  return get('SELECT * FROM placements WHERE campaign_id = :c AND media_id = :m', { c: camp.id, m: media.id });
}

export function proxyInstructions(camp) {
  const m = metaOf(camp);
  return [
    '<b>🛡 سفارش اسپانسری پروکسی</b>',
    `📢 ${esc(camp.title)}`,
    [
      `📢 کانال اسپانسر: @${esc(m.username || camp.username || '')}`,
      `🛡 کانکشن: ${fa(m.thousands || 0)} هزار`,
      `⏰ شروع: ${faDateTime(camp.starts_at)}`,
      `🏁 پایان: ${faDateTime(camp.ends_at)}`,
    ].join('\n'),
    '<i>سر ساعت شروع، کانال بالا را از طریق @MTProxybot اسپانسر پروکسی‌تان کنید و بعد از پایان، «✅ انجام شد» را بزنید.</i>',
  ].join('\n\n');
}

/** Owner says the sponsorship is done (only after the window ended). */
export async function proxyReport(placementId, userId) {
  const p = await getPlacement(placementId);
  if (!p || p.publisher_user_id !== userId || p.status !== 'reserved') throw new PlacementError('قبلاً ثبت شده.');
  const camp = await get('SELECT * FROM net_campaigns WHERE id = :id', { id: p.campaign_id });
  if (camp.ends_at && nowUnix() < camp.ends_at) throw new PlacementError(`بعد از پایان اسپانسری (${faDateTime(camp.ends_at)}) بزنید.`);
  const res = await run(`UPDATE placements SET status = 'reported' WHERE id = :id AND status = 'reserved' RETURNING *`, { id: p.id });
  if (!res.rows?.length) throw new PlacementError('قبلاً ثبت شده.');
  return camp;
}

/** Admin decision after the window: pay the owner and close, or mark failed. */
export async function proxyFinish(placementId, ok) {
  const p = await get(`SELECT * FROM placements WHERE id = :id AND status IN ('reserved', 'reported')`, { id: placementId });
  if (!p) throw new PlacementError('قبلاً بررسی شده.');
  const claimed = await claim(p.id, p.status);
  if (!claimed) throw new PlacementError('قبلاً بررسی شده.');
  const camp = await get('SELECT * FROM net_campaigns WHERE id = :id', { id: p.campaign_id });
  if (!ok) {
    await finish(p.id, { status: 'failed', note: 'انجام نشد' });
    return { camp, placement: { ...p, status: 'failed' } };
  }
  const amount = await pay(p, await payoutRate(camp), 'proxy_earning', 'اسپانسری پروکسی');
  await finish(p.id, { status: 'paid', amount });
  const after = await deliver(camp.id, 1, { close: true });
  await events(after, [progressEv(after, after.delivered), closeEv(after)]);
  return { camp: after, placement: { ...p, status: 'paid', amount } };
}

/** Close an unfulfilled proxy order: the advertiser gets the whole budget back. */
export async function proxyCancel(campId) {
  const res = await run(`UPDATE net_campaigns SET status = 'done', updated_at = :now WHERE id = :id AND ad_type = 'proxy' AND status = 'running' RETURNING *`, {
    id: campId,
    now: nowUnix(),
  });
  const camp = res.rows?.[0];
  if (!camp) throw new PlacementError('این سفارش فعال نیست.');
  await run(`UPDATE placements SET status = 'failed', note = 'سفارش لغو شد' WHERE campaign_id = :c AND status IN ('reserved', 'reported')`, { c: campId });
  await events(camp, [closeEv(camp)]);
  return camp;
}

export const SLOT_LABELS = SLOTS;
