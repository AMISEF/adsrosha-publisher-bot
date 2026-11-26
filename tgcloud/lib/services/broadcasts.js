// Admin broadcasts. The platform has no timers, so a broadcast is sent in batches: each batch
// runs inside one invocation (one button press), and the cursor remembers where it stopped.

import { BROADCAST_BATCH } from '../config.js';
import { nowUnix } from '../core/format.js';
import { all, get, run } from './db.js';

export async function createBroadcast(adminTgId, fromChatId, messageId) {
  const total = await get('SELECT count(*) AS n FROM users WHERE is_banned = 0 AND notify = 1');
  const res = await run(
    `INSERT INTO broadcasts (admin_tg_id, from_chat_id, message_id, total, status) VALUES (:a, :c, :m, :t, 'draft') RETURNING *`,
    { a: adminTgId, c: fromChatId, m: messageId, t: Number(total?.n || 0) },
  );
  return res.rows[0];
}

export async function getBroadcast(id) {
  return get('SELECT * FROM broadcasts WHERE id = :id', { id });
}

export async function setStatus(id, status) {
  await run('UPDATE broadcasts SET status = :s, updated_at = :now WHERE id = :id', { s: status, now: nowUnix(), id });
}

/**
 * Send the next batch with `send(tgId)` (returns true on success). Claims the batch by moving
 * the cursor first, so two presses at once never send the same users twice.
 */
export async function runBatch(id, send) {
  const b = await getBroadcast(id);
  if (!b || b.status === 'done' || b.status === 'cancelled') return b;
  const targets = await all(
    `SELECT id, tg_id FROM users WHERE id > :c AND is_banned = 0 AND notify = 1 ORDER BY id LIMIT :lim`,
    { c: b.cursor, lim: BROADCAST_BATCH },
  );
  if (!targets.length) {
    await setStatus(id, 'done');
    return getBroadcast(id);
  }
  const last = targets[targets.length - 1].id;
  const claimed = await run(
    `UPDATE broadcasts SET cursor = :last, status = 'running', updated_at = :now WHERE id = :id AND cursor = :c`,
    { last, now: nowUnix(), id, c: b.cursor },
  );
  if (!claimed.rowsAffected) return getBroadcast(id); // another press took this batch
  let sent = 0;
  let failed = 0;
  for (const t of targets) {
    if (await send(Number(t.tg_id))) sent++;
    else failed++;
  }
  const more = await get('SELECT 1 AS x FROM users WHERE id > :c AND is_banned = 0 AND notify = 1 LIMIT 1', { c: last });
  await run(
    `UPDATE broadcasts SET sent = sent + :s, failed = failed + :f, status = :st, updated_at = :now WHERE id = :id`,
    { s: sent, f: failed, st: more ? 'running' : 'done', now: nowUnix(), id },
  );
  return getBroadcast(id);
}
