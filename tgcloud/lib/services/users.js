// Users: registration on first contact, profile sync, lookup, referrals, bans.
// Every user row stores the Telegram user id, account name (first/last) and username.

import { normalize } from '../core/digits.js';
import { nowUnix } from '../core/format.js';
import { ensureUserAccounts } from './ledger.js';
import { all, get, run } from './db.js';

const SEEN_EVERY = 10 * 60; // avoid a database write on every message

function clean(s, max) {
  return String(s ?? '').slice(0, max);
}

export function rowToUser(r) {
  if (!r) return null;
  return {
    ...r,
    is_banned: Boolean(r.is_banned),
    notify: Boolean(r.notify),
    is_founding: Boolean(r.is_founding),
  };
}

/** Create the user on first contact, keep name/username fresh. Returns [user, isNew]. */
export async function upsertUser(tg) {
  const username = tg.username ? clean(tg.username, 64) : null;
  const first = clean(tg.first_name, 128);
  const last = clean(tg.last_name, 128);
  const lang = tg.language_code ? clean(tg.language_code, 16) : null;

  let row = await get('SELECT * FROM users WHERE tg_id = :t', { t: tg.id });
  if (!row) {
    const ins = await run(
      `INSERT INTO users (tg_id, username, first_name, last_name, language_code)
       VALUES (:t, :u, :f, :l, :lang)
       ON CONFLICT (tg_id) DO NOTHING
       RETURNING *`,
      { t: tg.id, u: username, f: first, l: last, lang },
    );
    if (ins.rows?.length) {
      row = ins.rows[0];
      await ensureUserAccounts(row.id);
      return [rowToUser(row), true];
    }
    row = await get('SELECT * FROM users WHERE tg_id = :t', { t: tg.id }); // lost a race: someone else inserted
  }
  const now = nowUnix();
  const changed = row.username !== username || row.first_name !== first || row.last_name !== last;
  if (changed || now - Number(row.last_seen_at) > SEEN_EVERY) {
    await run(
      `UPDATE users SET username = :u, first_name = :f, last_name = :l, language_code = COALESCE(:lang, language_code),
       last_seen_at = :now WHERE id = :id`,
      { u: username, f: first, l: last, lang, now, id: row.id },
    );
    row = { ...row, username, first_name: first, last_name: last, last_seen_at: now };
  }
  return [rowToUser(row), false];
}

export async function getByTgId(tgId) {
  return rowToUser(await get('SELECT * FROM users WHERE tg_id = :t', { t: tgId }));
}

export async function getById(id) {
  return rowToUser(await get('SELECT * FROM users WHERE id = :id', { id }));
}

export async function getByUsername(username) {
  const u = String(username || '').replace(/^@/, '').trim().toLowerCase();
  if (!u) return null;
  return rowToUser(await get('SELECT * FROM users WHERE lower(username) = :u', { u }));
}

/** Find a user by numeric id, @username or t.me link. */
export async function findUser(query) {
  const q = normalize(query).replace(/^https?:\/\/t\.me\//i, '').trim();
  if (/^\d{3,15}$/.test(q)) return getByTgId(Number(q));
  if (/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(q)) return getByUsername(q);
  return null;
}

/** Search by name/username fragment (admin). */
export async function searchUsers(query, limit = 8) {
  const q = `%${normalize(query).replace(/^@/, '').replace(/[%_]/g, '')}%`;
  const rows = await all(
    `SELECT * FROM users WHERE username LIKE :q OR first_name LIKE :q OR last_name LIKE :q
     ORDER BY last_seen_at DESC LIMIT :lim`,
    { q, lim: limit },
  );
  return rows.map(rowToUser);
}

/** Attach a referrer once, only for brand-new users. */
export async function setReferrer(user, referrerTgId) {
  if (user.referrer_id != null || referrerTgId === user.tg_id) return false;
  const referrer = await getByTgId(referrerTgId);
  if (!referrer) return false;
  const res = await run('UPDATE users SET referrer_id = :r WHERE id = :id AND referrer_id IS NULL', { r: referrer.id, id: user.id });
  if (res.rowsAffected) user.referrer_id = referrer.id;
  return Boolean(res.rowsAffected);
}

/** First touch only: which of our posts (start=src_<code>) or a referral brought this user. */
export async function setSourceOnce(user, source) {
  const code = String(source || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!code) return false;
  const res = await run('UPDATE users SET source = :s WHERE id = :id AND source IS NULL', { s: code, id: user.id });
  if (res.rowsAffected) user.source = code;
  return Boolean(res.rowsAffected);
}

export async function countReferrals(user) {
  const row = await get('SELECT count(*) AS n FROM users WHERE referrer_id = :id', { id: user.id });
  return Number(row?.n || 0);
}

export async function setBanned(userId, banned) {
  await run('UPDATE users SET is_banned = :b WHERE id = :id', { b: banned ? 1 : 0, id: userId });
}

export async function setNotify(userId, notify) {
  await run('UPDATE users SET notify = :n WHERE id = :id', { n: notify ? 1 : 0, id: userId });
}

export async function setTier(userId, tier) {
  await run('UPDATE users SET publisher_tier = :t WHERE id = :id', { t: tier, id: userId });
}

export async function listUsers({ limit = 8, offset = 0 } = {}) {
  const rows = await all('SELECT * FROM users ORDER BY id DESC LIMIT :lim OFFSET :off', { lim: limit, off: offset });
  return rows.map(rowToUser);
}

export async function countUsers() {
  const row = await get('SELECT count(*) AS n FROM users');
  return Number(row?.n || 0);
}
