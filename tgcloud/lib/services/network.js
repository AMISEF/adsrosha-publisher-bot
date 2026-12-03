// Running campaigns on the publisher network: joins, payouts, leaves, rechecks, release of
// held earnings. Ported from the Python app/net/network.py.
//
// The platform has no multi-statement transactions, so every step that must happen once is
// claimed by a single guarded statement first (a UNIQUE insert or an UPDATE … WHERE … RETURNING),
// and money only moves through ledger.post with an idempotency key.

import { BotApiError } from 'sdk';
import { USER_MAIN, USER_PENDING, InsufficientFunds, transferLegs } from '../core/ledger_rules.js';
import { JOIN_TYPES } from '../core/adtypes.js';
import { isMemberStatus, linkName, nextCheckAt } from '../core/phase1.js';
import { esc, nowUnix } from '../core/format.js';
import { audit } from './audit.js';
import { all, get, run } from './db.js';
import * as ledger from './ledger.js';
import { tierOf } from './media.js';
import { enqueue } from './outbox.js';
import { getSetting } from './settings.js';

export const CAMPAIGN_STATUS = {
  running: '🟢 در حال اجرا',
  paused: '⏸ متوقف',
  done: '✅ تمام‌شده',
  cancelled: '⛔️ لغوشده',
};

/** true/false from Telegram, null when Telegram could not answer (never punish on an error). */
export async function membership(io, chatId, userId) {
  try {
    return isMemberStatus(await io.call('getChatMember', { chat_id: chatId, user_id: userId }));
  } catch (e) {
    if (e instanceof BotApiError) return null;
    throw e;
  }
}

// ---------------------------------------------------------------- campaigns

export async function getCampaign(id) {
  return get('SELECT * FROM net_campaigns WHERE id = :id', { id });
}

/** A campaign received from the advertiser bot (bridge payload), keyed by its own id. */
export async function upsertCampaign(p) {
  const now = nowUnix();
  await run(
    `INSERT INTO net_campaigns (ext_id, ad_type, chat_id, username, title, unit_price, quota, status, grade, starts_at, ends_at, meta, updated_at)
     VALUES (:ext, :ad, :chat, :u, :t, :price, :q, :s, :grade, :sa, :ea, :meta, :now)
     ON CONFLICT (ext_id) DO UPDATE SET ad_type = excluded.ad_type, chat_id = excluded.chat_id, username = excluded.username,
       title = excluded.title, unit_price = excluded.unit_price, quota = excluded.quota, status = excluded.status,
       grade = excluded.grade, starts_at = excluded.starts_at, ends_at = excluded.ends_at, meta = excluded.meta,
       rotated = CASE WHEN excluded.status = 'running' THEN 0 ELSE net_campaigns.rotated END,
       updated_at = excluded.updated_at`,
    {
      ext: Number(p.id),
      ad: String(p.ad_type || 'member'),
      chat: Number(p.chat_id),
      u: p.username || null,
      t: String(p.title || '').slice(0, 256),
      price: Number(p.unit_price || 0),
      q: Number(p.quota || 0),
      s: String(p.status || 'running'),
      grade: p.grade || null,
      sa: p.starts_at ? Math.floor(Date.parse(p.starts_at) / 1000) : null,
      ea: p.ends_at ? Math.floor(Date.parse(p.ends_at) / 1000) : null,
      meta: JSON.stringify(p.meta || {}),
      now,
    },
  );
  return get('SELECT * FROM net_campaigns WHERE ext_id = :e', { e: Number(p.id) });
}

/** An admin starts a campaign directly in this bot (no advertiser bot behind it). */
export async function createCampaign({ chatId, username, title, quota, unitPrice = 0, adType = 'member', adminTgId, grade = null, startsAt = null, endsAt = null, meta = {} }) {
  const ins = await run(
    `INSERT INTO net_campaigns (ad_type, chat_id, username, title, unit_price, quota, status, created_by, grade, starts_at, ends_at, meta)
     VALUES (:ad, :chat, :u, :t, :price, :q, 'running', :by, :grade, :sa, :ea, :meta) RETURNING *`,
    {
      ad: adType,
      chat: chatId,
      u: username || null,
      t: String(title || '').slice(0, 256),
      price: unitPrice,
      q: quota,
      by: adminTgId,
      grade,
      sa: startsAt,
      ea: endsAt,
      meta: JSON.stringify(meta || {}),
    },
  );
  const c = ins.rows[0];
  await audit(adminTgId, 'campaign_create', `campaign:${c.id}`, null, { ad_type: adType, chat_id: chatId, quota, unit_price: unitPrice, grade });
  return c;
}

const NEXT_STATUS = { paused: ['running'], running: ['paused'], cancelled: ['running', 'paused'] };

export async function setCampaignStatus(id, status, adminTgId) {
  const from = NEXT_STATUS[status];
  if (!from) return null;
  const res = await run(
    `UPDATE net_campaigns SET status = :s, updated_at = :now, rotated = CASE WHEN :s = 'running' THEN 0 ELSE rotated END
     WHERE id = :id AND status IN (${from.map((_, i) => `:f${i}`).join(', ')})
       ${status === 'running' ? 'AND delivered < quota' : ''}
     RETURNING *`,
    { s: status, now: nowUnix(), id, ...Object.fromEntries(from.map((f, i) => [`f${i}`, f])) },
  );
  const c = res.rows?.[0] || null;
  if (c) await audit(adminTgId, 'campaign_status', `campaign:${id}`, null, { status });
  return c;
}

/** Open campaigns, highest bid first. */
export async function running(adType = 'member', limit = 20) {
  return all(
    `SELECT * FROM net_campaigns WHERE status = 'running' AND ad_type = :ad AND delivered < quota
     ORDER BY unit_price DESC, id LIMIT :lim`,
    { ad: adType, lim: limit },
  );
}

export async function listCampaigns(limit = 20) {
  return all(
    `SELECT * FROM net_campaigns ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, unit_price DESC, id DESC LIMIT :lim`,
    { lim: limit },
  );
}

/** What this publisher earns per unit at their tier (0 = not set: the campaign is not offered). */
export async function payoutFor(user, adType = 'member') {
  const rates = await getSetting('publisher.rate', { adType });
  return Number(rates?.[await tierOf(user)] || 0);
}

/** The publisher's own invite link for a campaign, created once per (campaign, channel). */
export async function inviteLinkFor(io, camp, media) {
  const row = await get('SELECT link FROM invite_links WHERE campaign_id = :c AND media_id = :m', { c: camp.id, m: media.id });
  if (row) return row.link;
  const link = await io.call('createChatInviteLink', { chat_id: camp.chat_id, name: linkName(media.id, camp.id) });
  const url = link?.invite_link;
  if (!url) throw new Error('createChatInviteLink returned no link');
  await run(`INSERT INTO invite_links (campaign_id, media_id, link) VALUES (:c, :m, :l) ON CONFLICT DO NOTHING`, { c: camp.id, m: media.id, l: url });
  const saved = await get('SELECT link FROM invite_links WHERE campaign_id = :c AND media_id = :m', { c: camp.id, m: media.id });
  return saved?.link || url;
}

// ---------------------------------------------------------------- joins

function joinEvent(camp, type, extra) {
  if (camp?.ext_id == null) return null; // created here: no advertiser bot to tell
  return { events: [{ type, campaign_id: Number(camp.ext_id), ...extra }] };
}

/**
 * Credit one verified join to the publisher. Returns the join row, or null when it does not count
 * (media not approved, campaign closed or full, user already counted, no rate for the tier).
 */
export async function recordJoin({ campaignId, userTgId, media, chatId, via = 'link' }) {
  if (!media || media.status !== 'approved') return null;
  const camp = await getCampaign(campaignId);
  if (!camp || !JOIN_TYPES.includes(camp.ad_type) || camp.status !== 'running' || camp.delivered >= camp.quota) return null;
  // The join must happen in the campaign's own channel: a link with a forged name in any
  // other channel (e.g. the publisher's own, where this bot is admin) never counts.
  if (Number(chatId) !== Number(camp.chat_id)) return null;
  const publisher = await get('SELECT * FROM users WHERE id = :id', { id: media.owner_user_id });
  if (!publisher) return null;
  const amount = await payoutFor(publisher, camp.ad_type);
  if (amount <= 0) {
    console.warn(`no publisher.rate for the tier of user ${publisher.id}; join not credited`);
    return null;
  }
  const [holdDays, recheckOn, hours] = await Promise.all([
    getSetting('hold.days', { adType: camp.ad_type }),
    getSetting('recheck.enabled', { adType: camp.ad_type }),
    getSetting('recheck.hours', { adType: camp.ad_type }),
  ]);
  const now = nowUnix();

  // 1. One join per (campaign, user), ever.
  const ins = await run(
    `INSERT INTO joins (campaign_id, chat_id, user_tg_id, media_id, publisher_user_id, via, amount, released, held_until, next_check_at, joined_at)
     VALUES (:c, :chat, :u, :m, :p, :via, :amt, :rel, :held, :next, :now)
     ON CONFLICT (campaign_id, user_tg_id) DO NOTHING RETURNING *`,
    {
      c: camp.id,
      chat: camp.chat_id,
      u: userTgId,
      m: media.id,
      p: publisher.id,
      via,
      amt: amount,
      rel: holdDays === 0,
      held: now + holdDays * 86400,
      next: recheckOn ? nextCheckAt(now, hours, 0) : null,
      now,
    },
  );
  const join = ins.rows?.[0];
  if (!join) return null;

  // 2. Take one unit of the quota; the campaign closes itself when full.
  const took = await run(
    `UPDATE net_campaigns SET delivered = delivered + 1, updated_at = :now,
       status = CASE WHEN delivered + 1 >= quota THEN 'done' ELSE status END
     WHERE id = :id AND status = 'running' AND delivered < quota RETURNING id`,
    { id: camp.id, now },
  );
  if (!took.rows?.length) {
    await run('DELETE FROM joins WHERE id = :id', { id: join.id });
    return null;
  }

  // 3. Pay the publisher from the network, held in "pending" unless there is no hold period.
  const payouts = await ledger.systemAccountId('network:payouts');
  const target = await ledger.userAccountId(publisher.id, holdDays === 0 ? USER_MAIN : USER_PENDING);
  try {
    await ledger.post({
      kind: 'join_earning',
      legs: transferLegs(payouts, target, amount),
      idempotencyKey: `join:${camp.id}:${userTgId}`,
      description: `عضو جدید کمپین ${camp.id}`,
      meta: { campaign_id: camp.id, media_id: media.id, join_id: join.id },
    });
  } catch (e) {
    if (!(e instanceof ledger.DuplicateTransaction)) throw e;
  }

  // 4. Tell the advertiser bot (if this campaign came from it).
  const ev = joinEvent(camp, 'join', { event_id: `join:${camp.ext_id}:${userTgId}`, joined_at: new Date(now * 1000).toISOString() });
  if (ev) await enqueue('/bridge/events', ev);
  return join;
}

/** A user left a campaign channel: take back held earnings, apply the penalty, tell the advertiser bot. */
export async function recordLeave(chatId, userTgId) {
  const rows = await all(`SELECT id FROM joins WHERE chat_id = :c AND user_tg_id = :u AND status = 'active'`, { c: chatId, u: userTgId });
  let count = 0;
  for (const { id } of rows) {
    const now = nowUnix();
    const res = await run(
      `UPDATE joins SET status = 'left', left_at = :now, next_check_at = NULL WHERE id = :id AND status = 'active' RETURNING *`,
      { id, now },
    );
    const j = res.rows?.[0];
    if (!j) continue; // someone else handled this leave
    count++;
    const camp = await getCampaign(j.campaign_id);
    const payouts = await ledger.systemAccountId('network:payouts');
    if (!Number(j.released)) {
      // Still in the hold period: the earning is taken back.
      await run('UPDATE joins SET released = 1 WHERE id = :id', { id: j.id });
      const pending = await ledger.userAccountId(j.publisher_user_id, USER_PENDING);
      try {
        await ledger.post({
          kind: 'join_reversal',
          legs: transferLegs(pending, payouts, Number(j.amount)),
          idempotencyKey: `reverse:${j.id}`,
          description: `لفت عضو کمپین ${j.campaign_id}`,
        });
      } catch (e) {
        if (!(e instanceof InsufficientFunds || e instanceof ledger.DuplicateTransaction)) throw e;
      }
    }
    const penalty = await getSetting('leave.penalty', { adType: camp?.ad_type || 'member' });
    if (penalty > 0) {
      const main = await ledger.userAccountId(j.publisher_user_id, USER_MAIN);
      try {
        await ledger.post({
          kind: 'leave_penalty',
          legs: transferLegs(main, await ledger.systemAccountId('platform:penalties'), penalty),
          idempotencyKey: `penalty:${j.id}`,
          description: `جریمه لفت کمپین ${j.campaign_id}`,
        });
      } catch (e) {
        if (!(e instanceof InsufficientFunds || e instanceof ledger.DuplicateTransaction)) throw e;
      }
    }
    const ev = joinEvent(camp, 'leave', {
      event_id: `leave:${j.id}`,
      joined_at: new Date(Number(j.joined_at) * 1000).toISOString(),
      left_at: new Date(now * 1000).toISOString(),
    });
    if (ev) await enqueue('/bridge/events', ev);
  }
  return count;
}

// ---------------------------------------------------------------- background jobs

/** Move earnings whose hold period ended from "pending" to "available". */
export async function releaseDue({ limit = 50, userId = null } = {}) {
  const rows = await all(
    `SELECT id FROM joins WHERE status = 'active' AND released = 0 AND held_until <= :now
     ${userId != null ? 'AND publisher_user_id = :u' : ''} ORDER BY id LIMIT :lim`,
    userId != null ? { now: nowUnix(), lim: limit, u: userId } : { now: nowUnix(), lim: limit },
  );
  let done = 0;
  for (const { id } of rows) {
    const res = await run(`UPDATE joins SET released = 1 WHERE id = :id AND released = 0 AND status = 'active' RETURNING *`, { id });
    const j = res.rows?.[0];
    if (!j) continue;
    const pending = await ledger.userAccountId(j.publisher_user_id, USER_PENDING);
    const main = await ledger.userAccountId(j.publisher_user_id, USER_MAIN);
    try {
      await ledger.post({
        kind: 'hold_release',
        legs: transferLegs(pending, main, Number(j.amount)),
        idempotencyKey: `release:${j.id}`,
        description: 'آزاد شدن درآمد',
      });
      done++;
    } catch (e) {
      if (e instanceof ledger.DuplicateTransaction) continue;
      if (e instanceof InsufficientFunds) {
        console.error(`release of join ${j.id} failed: pending balance too low`);
        await run('UPDATE joins SET released = 0 WHERE id = :id', { id: j.id });
        continue;
      }
      throw e;
    }
  }
  return done;
}

/** Fallback for missed leave updates: re-check membership on the configured schedule. */
export async function recheckDue(io, { limit = 10 } = {}) {
  const rows = await all(
    `SELECT j.*, c.ad_type FROM joins j LEFT JOIN net_campaigns c ON c.id = j.campaign_id
     WHERE j.status = 'active' AND j.next_check_at IS NOT NULL AND j.next_check_at <= :now
     ORDER BY j.next_check_at LIMIT :lim`,
    { now: nowUnix(), lim: limit },
  );
  let checked = 0;
  for (const j of rows) {
    const still = await membership(io, j.chat_id, j.user_tg_id);
    if (still === null) {
      // Telegram did not answer: never punish on an error, try again in an hour.
      await run('UPDATE joins SET next_check_at = :t WHERE id = :id', { t: nowUnix() + 3600, id: j.id });
    } else if (!still) {
      await recordLeave(j.chat_id, j.user_tg_id);
    } else {
      const hours = await getSetting('recheck.hours', { adType: j.ad_type || 'member' });
      const done = Number(j.checks_done) + 1;
      await run('UPDATE joins SET checks_done = :d, next_check_at = :n WHERE id = :id AND status = \'active\'', {
        d: done,
        n: nextCheckAt(Number(j.joined_at), hours, done),
        id: j.id,
      });
    }
    checked++;
  }
  return checked;
}

// ---------------------------------------------------------------- next link when a campaign ends

/**
 * When a member/uploader campaign ends, revoke its links and send each publisher who had one the
 * link of the next campaign of the same type. Returns how many publishers were told.
 */
export async function rotateFinished(io, { limit = 3 } = {}) {
  const ended = await all(
    `SELECT * FROM net_campaigns WHERE ad_type IN ('member', 'uploader') AND status IN ('done', 'cancelled') AND rotated = 0 ORDER BY id LIMIT :lim`,
    { lim: limit },
  );
  let told = 0;
  for (const camp of ended) {
    const claimed = await run(`UPDATE net_campaigns SET rotated = 1 WHERE id = :id AND rotated = 0 RETURNING id`, { id: camp.id });
    if (!claimed.rows?.length) continue;
    const links = await all('SELECT * FROM invite_links WHERE campaign_id = :c', { c: camp.id });
    for (const old of links) {
      try {
        await io.call('revokeChatInviteLink', { chat_id: camp.chat_id, invite_link: old.link });
      } catch (e) {
        if (!(e instanceof BotApiError)) throw e;
      }
      const media = await get('SELECT * FROM media WHERE id = :id', { id: old.media_id });
      if (!media || media.status !== 'approved') continue;
      const owner = await get('SELECT tg_id FROM users WHERE id = :id', { id: media.owner_user_id });
      if (!owner) continue;
      const nxt = await get(
        `SELECT * FROM net_campaigns WHERE ad_type = :ad AND status = 'running' AND delivered < quota
           AND id NOT IN (SELECT campaign_id FROM invite_links WHERE media_id = :m)
         ORDER BY unit_price DESC, id LIMIT 1`,
        { ad: camp.ad_type, m: media.id },
      );
      let text;
      if (!nxt) {
        text = [
          '<b>🏁 تبلیغ تمام شد</b>',
          `تبلیغ «${esc(camp.title)}» برای ${esc(media.title)} تمام شد.`,
          '<i>فعلاً تبلیغ دیگری نیست؛ به محض شروع تبلیغ جدید، لینکش را برایتان می‌فرستیم.</i>',
        ].join('\n\n');
      } else {
        let link;
        try {
          link = await inviteLinkFor(io, nxt, media);
        } catch (e) {
          if (e instanceof BotApiError) {
            console.warn(`could not create next link for media ${media.id} campaign ${nxt.id}`);
            continue;
          }
          throw e;
        }
        text = [
          '<b>🔁 لینک تبلیغ بعدی</b>',
          `تبلیغ «${esc(camp.title)}» تمام شد. لینک قبلی را با این لینک عوض کنید:`,
          `<code>${esc(link)}</code>`,
          `📢 تبلیغ جدید: <b>${esc(nxt.title)}</b>\n📡 برای: <b>${esc(media.title)}</b>`,
        ].join('\n\n');
      }
      await io.trySend(owner.tg_id, text);
      told++;
    }
  }
  return told;
}

// ---------------------------------------------------------------- reports

export async function publisherStats(userId) {
  const now = nowUnix();
  const row = await get(
    `SELECT count(*) AS total,
            COALESCE(SUM(CASE WHEN joined_at >= :d1 THEN 1 ELSE 0 END), 0) AS today,
            COALESCE(SUM(CASE WHEN joined_at >= :d7 THEN 1 ELSE 0 END), 0) AS week,
            COALESCE(SUM(CASE WHEN status = 'left' THEN 1 ELSE 0 END), 0) AS lefts
     FROM joins WHERE publisher_user_id = :u`,
    { u: userId, d1: now - 86400, d7: now - 7 * 86400 },
  );
  return {
    total: Number(row?.total || 0),
    today: Number(row?.today || 0),
    week: Number(row?.week || 0),
    lefts: Number(row?.lefts || 0),
  };
}

/** Top publishers of the last 7 days by active joins. */
export async function topWeek(limit = 10) {
  return all(
    `SELECT u.id, u.first_name, count(j.id) AS n FROM joins j JOIN users u ON u.id = j.publisher_user_id
     WHERE j.joined_at >= :since AND j.status = 'active'
     GROUP BY u.id, u.first_name ORDER BY n DESC, u.id LIMIT :lim`,
    { since: nowUnix() - 7 * 86400, lim: limit },
  );
}

/** Phase 1 KPI: how many publishers and how much reach the network has. */
export async function acquisitionReport() {
  const now = nowUnix();
  const m = await get(
    `SELECT count(DISTINCT owner_user_id) AS pubs,
            COALESCE(SUM(CASE WHEN kind = 'channel' THEN 1 ELSE 0 END), 0) AS channels,
            COALESCE(SUM(CASE WHEN kind = 'bot' THEN 1 ELSE 0 END), 0) AS bots,
            COALESCE(SUM(CASE WHEN kind = 'proxy' THEN 1 ELSE 0 END), 0) AS proxies,
            COALESCE(SUM(CASE WHEN kind = 'channel' THEN members ELSE 0 END), 0) AS members,
            COALESCE(SUM(CASE WHEN kind != 'channel' THEN declared_users ELSE 0 END), 0) AS declared,
            COALESCE(SUM(CASE WHEN approved_at >= :d7 THEN 1 ELSE 0 END), 0) AS week
     FROM media WHERE status = 'approved'`,
    { d7: now - 7 * 86400 },
  );
  const founding = await get('SELECT count(*) AS n FROM users WHERE is_founding = 1');
  const joins24 = await get('SELECT count(*) AS n FROM joins WHERE joined_at >= :d1', { d1: now - 86400 });
  const sources = await all(
    `SELECT COALESCE(u.source, 'مستقیم') AS src, count(DISTINCT u.id) AS users,
            count(DISTINCT CASE WHEN m.status = 'approved' THEN m.owner_user_id END) AS pubs
     FROM users u LEFT JOIN media m ON m.owner_user_id = u.id
     GROUP BY src ORDER BY users DESC LIMIT 10`,
  );
  const n = (v) => Number(v || 0);
  return {
    publishers: n(m?.pubs),
    channels: n(m?.channels),
    bots: n(m?.bots),
    proxies: n(m?.proxies),
    members: n(m?.members),
    declared: n(m?.declared),
    week: n(m?.week),
    founding: n(founding?.n),
    joins24: n(joins24?.n),
    paid: -(await ledger.systemBalance('network:payouts')),
    penalties: await ledger.systemBalance('platform:penalties'),
    fees: await ledger.systemBalance('platform:revenue'),
    sources: sources.map((s) => ({ src: s.src, users: n(s.users), pubs: n(s.pubs) })),
  };
}
