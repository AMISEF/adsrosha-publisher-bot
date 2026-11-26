// Audit log: who changed what, when, from what to what.

import { all, parseJson, run } from './db.js';

export async function audit(actorTgId, action, target = '', before = null, after = null, reason = '') {
  await run(
    `INSERT INTO audit_log (actor_tg_id, action, target, before, after, reason)
     VALUES (:a, :act, :t, :b, :af, :r)`,
    {
      a: actorTgId,
      act: action,
      t: target,
      b: before == null ? null : JSON.stringify(before),
      af: after == null ? null : JSON.stringify(after),
      r: reason || '',
    },
  );
}

export async function recent(limit = 15) {
  const rows = await all(
    `SELECT l.*, u.first_name, u.username FROM audit_log l
     LEFT JOIN users u ON u.tg_id = l.actor_tg_id
     ORDER BY l.id DESC LIMIT :lim`,
    { lim: limit },
  );
  return rows.map((r) => ({ ...r, before: parseJson(r.before), after: parseJson(r.after) }));
}
