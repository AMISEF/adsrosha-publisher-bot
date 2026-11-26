// Admins: the owner (fixed in config) plus admins the owner adds from the panel.

import { OWNER } from '../config.js';
import { nowUnix } from '../core/format.js';
import { audit } from './audit.js';
import { all, get, run } from './db.js';

export function isOwner(tgId) {
  return Number(tgId) === OWNER.tgId;
}

export async function isAdmin(tgId) {
  if (isOwner(tgId)) return true;
  const row = await get('SELECT 1 AS ok FROM admins WHERE tg_id = :t', { t: tgId });
  return Boolean(row);
}

/**
 * All admins, owner first. Name and username come from the users table when the admin has
 * used the bot (always fresh), otherwise from the snapshot saved when they were added.
 */
export async function listAdmins() {
  const rows = await all(
    `SELECT a.tg_id, a.added_by, a.created_at,
            COALESCE(u.first_name, a.first_name) AS first_name,
            COALESCE(u.last_name, a.last_name) AS last_name,
            COALESCE(u.username, a.username) AS username,
            u.id AS user_id
     FROM admins a LEFT JOIN users u ON u.tg_id = a.tg_id
     ORDER BY a.created_at, a.tg_id`,
  );
  const ownerUser = await get('SELECT first_name, last_name, username FROM users WHERE tg_id = :t', { t: OWNER.tgId });
  const owner = {
    tg_id: OWNER.tgId,
    first_name: ownerUser?.first_name || OWNER.firstName,
    last_name: ownerUser?.last_name || '',
    username: ownerUser?.username || OWNER.username,
    is_owner: true,
  };
  return [owner, ...rows.filter((r) => !isOwner(r.tg_id)).map((r) => ({ ...r, is_owner: false }))];
}

export async function getAdmin(tgId) {
  return (await listAdmins()).find((a) => Number(a.tg_id) === Number(tgId)) || null;
}

/** Add an admin. info: { first_name, last_name, username } (any may be missing). Returns false if already admin. */
export async function addAdmin(tgId, info, byTgId) {
  if (isOwner(tgId)) return false;
  const res = await run(
    `INSERT INTO admins (tg_id, username, first_name, last_name, added_by, created_at)
     VALUES (:t, :u, :f, :l, :by, :now) ON CONFLICT (tg_id) DO NOTHING`,
    {
      t: tgId,
      u: info?.username || null,
      f: String(info?.first_name || '').slice(0, 128),
      l: String(info?.last_name || '').slice(0, 128),
      by: byTgId,
      now: nowUnix(),
    },
  );
  if (res.rowsAffected) await audit(byTgId, 'admin_add', `admin:${tgId}`, null, { username: info?.username || null });
  return Boolean(res.rowsAffected);
}

export async function removeAdmin(tgId, byTgId) {
  if (isOwner(tgId)) return false;
  const res = await run('DELETE FROM admins WHERE tg_id = :t', { t: tgId });
  if (res.rowsAffected) await audit(byTgId, 'admin_remove', `admin:${tgId}`, null, null);
  return Boolean(res.rowsAffected);
}

/** Telegram ids of everyone who should get admin notifications. */
export async function adminIds() {
  const rows = await all('SELECT tg_id FROM admins');
  return [OWNER.tgId, ...rows.map((r) => Number(r.tg_id)).filter((id) => id !== OWNER.tgId)];
}
