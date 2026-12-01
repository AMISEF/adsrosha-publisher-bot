// Publishers' channels, bots and proxy servers: registration, review, founding program.
// Ported from the Python app/net/media.py. Telegram calls go through `io` (lib/tg/io.js).

import { BotApiError } from 'sdk';
import { newApiKey } from '../core/phase1.js';
import { nowUnix } from '../core/format.js';
import { audit } from './audit.js';
import { all, get, run } from './db.js';
import { getGlobals, getSetting } from './settings.js';

export const KINDS = { channel: 'کانال', bot: 'ربات', proxy: 'سرور پروکسی' };
export const KIND_ICON = { channel: '📢', bot: '🤖', proxy: '🛡' };

export class MediaError extends Error {}

const adminStatus = (m) => m?.status === 'administrator' || m?.status === 'creator';

async function botMe(io) {
  return io.call('getMe');
}

/** The bot must be an admin of the channel, and the user must be its owner or an admin. */
export async function addChannel(io, user, ref, category) {
  let chat;
  try {
    chat = await io.call('getChat', { chat_id: ref });
  } catch (e) {
    if (e instanceof BotApiError) throw new MediaError('کانال پیدا نشد. یوزرنیم را بررسی کنید.');
    throw e;
  }
  if (chat.type !== 'channel') throw new MediaError('این یک کانال نیست.');
  const me = await botMe(io);
  const needAdmin = `اول @${me.username} را ادمین کانال کنید، بعد دوباره بفرستید.`;
  let mine;
  let theirs;
  try {
    mine = await io.call('getChatMember', { chat_id: chat.id, user_id: me.id });
    theirs = await io.call('getChatMember', { chat_id: chat.id, user_id: user.tg_id });
  } catch (e) {
    if (e instanceof BotApiError) throw new MediaError(needAdmin);
    throw e;
  }
  if (mine?.status !== 'administrator') throw new MediaError(needAdmin);
  if (!adminStatus(theirs)) throw new MediaError('فقط مالک یا ادمین کانال می‌تواند آن را ثبت کند.');
  if (await get('SELECT id FROM media WHERE chat_id = :c', { c: chat.id })) throw new MediaError('این کانال قبلاً ثبت شده.');
  const members = Number(await io.call('getChatMemberCount', { chat_id: chat.id })) || 0;
  const minimum = await getSetting('media.min_members');
  if (minimum && members < minimum) {
    throw new MediaError(`حداقل عضو لازم ${minimum.toLocaleString('en-US')} است؛ این کانال ${members.toLocaleString('en-US')} عضو دارد.`);
  }
  const ins = await run(
    `INSERT INTO media (owner_user_id, kind, chat_id, username, title, category, members)
     VALUES (:o, 'channel', :c, :u, :t, :cat, :m)
     ON CONFLICT DO NOTHING RETURNING *`,
    { o: user.id, c: chat.id, u: chat.username || null, t: String(chat.title || '').slice(0, 256), cat: category, m: members },
  );
  if (!ins.rows?.length) throw new MediaError('این کانال قبلاً ثبت شده.');
  return ins.rows[0];
}

export async function addBot(user, username, declared, category) {
  const name = String(username).replace(/^@/, '');
  if (await get(`SELECT id FROM media WHERE kind = 'bot' AND lower(username) = lower(:u) AND status != 'rejected'`, { u: name })) {
    throw new MediaError('این ربات قبلاً ثبت شده.');
  }
  const ins = await run(
    `INSERT INTO media (owner_user_id, kind, username, title, category, declared_users, api_key)
     VALUES (:o, 'bot', :u, :t, :cat, :d, :k) RETURNING *`,
    { o: user.id, u: name, t: '@' + name, cat: category, d: declared, k: newApiKey() },
  );
  return ins.rows[0];
}

export async function addProxy(user, address, declared, category) {
  const a = String(address).trim().slice(0, 128);
  const ins = await run(
    `INSERT INTO media (owner_user_id, kind, username, title, category, declared_users)
     VALUES (:o, 'proxy', :a, :a, :cat, :d) RETURNING *`,
    { o: user.id, a, cat: category, d: declared },
  );
  return ins.rows[0];
}

export async function getMedia(id) {
  return get('SELECT * FROM media WHERE id = :id', { id });
}

export async function ofUser(userId) {
  return all('SELECT * FROM media WHERE owner_user_id = :u ORDER BY id', { u: userId });
}

export async function approvedOf(userId, kind = null) {
  return all(
    `SELECT * FROM media WHERE owner_user_id = :u AND status = 'approved' ${kind ? 'AND kind = :k' : ''} ORDER BY id`,
    kind ? { u: userId, k: kind } : { u: userId },
  );
}

export async function nextPending() {
  return get(`SELECT * FROM media WHERE status = 'pending' ORDER BY id LIMIT 1`);
}

export async function countPending() {
  const row = await get(`SELECT count(*) AS n FROM media WHERE status = 'pending'`);
  return Number(row?.n || 0);
}

/**
 * Approve. Returns { media, founding } or null if it was already reviewed.
 * The founding badge is granted by one guarded UPDATE, so the slots can never be exceeded.
 */
export async function approve(id, adminTgId) {
  const res = await run(
    `UPDATE media SET status = 'approved', approved_at = :now WHERE id = :id AND status = 'pending' RETURNING *`,
    { id, now: nowUnix() },
  );
  const m = res.rows?.[0];
  if (!m) return null;
  let founding = false;
  const cfg = await getGlobals(['founding.enabled', 'founding.slots', 'founding.tier']);
  if (cfg['founding.enabled'] && cfg['founding.slots'] > 0) {
    const granted = await run(
      `UPDATE users SET is_founding = 1, publisher_tier = :tier
       WHERE id = :u AND is_founding = 0
         AND (SELECT count(*) FROM users WHERE is_founding = 1) < :slots
       RETURNING id`,
      { u: m.owner_user_id, tier: cfg['founding.tier'], slots: cfg['founding.slots'] },
    );
    founding = Boolean(granted.rows?.length);
  }
  await audit(adminTgId, 'media_approve', `media:${id}`, null, { founding });
  return { media: m, founding };
}

export async function reject(id, adminTgId, reason) {
  const res = await run(
    `UPDATE media SET status = 'rejected', reject_reason = :r WHERE id = :id AND status = 'pending' RETURNING *`,
    { id, r: String(reason || '').slice(0, 500) },
  );
  const m = res.rows?.[0] || null;
  if (m) await audit(adminTgId, 'media_reject', `media:${id}`, null, null, m.reject_reason);
  return m;
}

/** The publisher's tier: their own, or the lowest one. */
export async function tierOf(user) {
  const tiers = await getSetting('publisher.tiers');
  return user.publisher_tier || tiers[0] || '';
}
