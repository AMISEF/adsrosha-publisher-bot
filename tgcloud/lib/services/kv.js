// Small shared values in the kv table: job timers and cached Telegram file ids.

import { nowUnix } from '../core/format.js';
import { get, run } from './db.js';

export async function kvGet(key) {
  const row = await get('SELECT value FROM kv WHERE "key" = :k', { k: key });
  return row ? row.value : null;
}

export async function kvSet(key, value) {
  await run(
    `INSERT INTO kv ("key", value, updated_at) VALUES (:k, :v, :now)
     ON CONFLICT ("key") DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    { k: key, v: String(value), now: nowUnix() },
  );
}

/**
 * True for exactly one caller per `seconds` window (across all isolates): the row's
 * updated_at is moved forward by a single guarded statement.
 */
export async function claimInterval(key, seconds) {
  const now = nowUnix();
  await run(`INSERT INTO kv ("key", value, updated_at) VALUES (:k, '', 0) ON CONFLICT ("key") DO NOTHING`, { k: key });
  const res = await run(`UPDATE kv SET updated_at = :now WHERE "key" = :k AND updated_at <= :before RETURNING "key"`, {
    k: key,
    now,
    before: now - seconds,
  });
  return Boolean(res.rows?.length);
}
