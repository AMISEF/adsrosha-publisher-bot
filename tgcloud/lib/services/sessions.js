// Conversation state for multi-step forms (replaces aiogram's FSM + Redis).

import { SESSION_TTL } from '../config.js';
import { nowUnix } from '../core/format.js';
import { get, parseJson, run } from './db.js';

/** Returns { state, data } — state is null when there is no live form. */
export async function getSession(tgId) {
  const row = await get('SELECT state, data, updated_at FROM sessions WHERE tg_id = :t', { t: tgId });
  if (!row || !row.state) return { state: null, data: {} };
  if (nowUnix() - Number(row.updated_at) > SESSION_TTL) {
    await clearSession(tgId);
    return { state: null, data: {}, expired: true };
  }
  return { state: row.state, data: parseJson(row.data, {}) || {} };
}

export async function setSession(tgId, state, data = {}) {
  await run(
    `INSERT INTO sessions (tg_id, state, data, updated_at) VALUES (:t, :s, :d, :now)
     ON CONFLICT (tg_id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`,
    { t: tgId, s: state, d: JSON.stringify(data || {}), now: nowUnix() },
  );
}

/**
 * Atomically end a form that is in `state` and return its data, or null if it is not (anymore).
 * Used by confirm buttons so a double tap can only act once.
 */
export async function claimSession(tgId, state) {
  const res = await run(
    // RETURNING yields the row *after* the update, so only `state` is cleared here; the old
    // data stays in the row (it is overwritten by the next form) and comes back to the caller.
    `UPDATE sessions SET state = NULL, updated_at = :now
     WHERE tg_id = :t AND state = :s AND updated_at >= :min
     RETURNING data`,
    { t: tgId, s: state, now: nowUnix(), min: nowUnix() - SESSION_TTL },
  );
  if (!res.rows?.length) return null;
  return parseJson(res.rows[0].data, {}) || {};
}

export async function clearSession(tgId) {
  await run('UPDATE sessions SET state = NULL, data = NULL, updated_at = :now WHERE tg_id = :t', { t: tgId, now: nowUnix() });
}
