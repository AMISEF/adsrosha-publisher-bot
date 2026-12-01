// Reliable delivery to the advertiser bot: an event is stored first, then sent with retries
// until the other side answers { ok: true }. Ported from the Python app/bridge/outbox.py.
// Every request is signed: X-Rosha-Ts + X-Rosha-Sign = HMAC-SHA256(secret, "<ts>.<body>").

import { fetch } from 'sdk';
import { nowUnix } from '../core/format.js';
import { sign } from '../core/phase1.js';
import { all, parseJson, run } from './db.js';
import { getGlobals } from './settings.js';

export async function enqueue(path, payload) {
  await run('INSERT INTO outbox (path, payload) VALUES (:p, :j)', { p: path, j: JSON.stringify(payload) });
}

export function backoff(attempts) {
  return Math.min(300, 2 ** Math.min(attempts, 8));
}

async function call(baseUrl, secret, path, payload) {
  const body = JSON.stringify(payload);
  const ts = String(nowUnix());
  const res = await fetch(baseUrl.replace(/\/+$/, '') + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Rosha-Ts': ts, 'X-Rosha-Sign': await sign(secret, ts, body) },
    body,
  });
  if (res.status !== 200) throw new Error(`${path}: HTTP ${res.status}`);
  const answer = await res.json();
  if (!answer?.ok) throw new Error(String(answer?.error || 'rejected'));
  return answer;
}

/** Send what is due, oldest first; stop at the first failure to keep the order. Returns how many were sent. */
export async function flushOnce({ limit = 10 } = {}) {
  const cfg = await getGlobals(['bridge.peer_url', 'bridge.secret']);
  if (!cfg['bridge.peer_url'] || !cfg['bridge.secret']) return 0; // bridge not configured: keep the events
  const rows = await all(`SELECT * FROM outbox WHERE sent_at IS NULL AND next_try_at <= :now ORDER BY id LIMIT :lim`, { now: nowUnix(), lim: limit });
  let sent = 0;
  for (const row of rows) {
    // Claim the row for 30 seconds so a parallel run does not send it twice (the receiver dedupes anyway).
    const claimed = await run(`UPDATE outbox SET next_try_at = :later WHERE id = :id AND sent_at IS NULL AND next_try_at <= :now RETURNING id`, {
      id: row.id,
      now: nowUnix(),
      later: nowUnix() + 30,
    });
    if (!claimed.rows?.length) continue;
    try {
      await call(cfg['bridge.peer_url'], cfg['bridge.secret'], row.path, parseJson(row.payload, {}));
      await run('UPDATE outbox SET sent_at = :now WHERE id = :id', { now: nowUnix(), id: row.id });
      sent++;
    } catch (e) {
      const attempts = Number(row.attempts) + 1;
      await run('UPDATE outbox SET attempts = :a, last_error = :err, next_try_at = :next WHERE id = :id', {
        a: attempts,
        err: String(e?.message || e).slice(0, 500),
        next: nowUnix() + backoff(attempts),
        id: row.id,
      });
      console.warn(`outbox ${row.id} failed (attempt ${attempts}): ${e?.message || e}`);
      break;
    }
  }
  return sent;
}

export async function pendingCount() {
  const rows = await all('SELECT count(*) AS n FROM outbox WHERE sent_at IS NULL');
  return Number(rows[0]?.n || 0);
}
