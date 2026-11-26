// Telegram can deliver the same update more than once (e.g. after a slow response).
// The first invocation claims the update_id; later copies are skipped.

import { nowUnix } from '../core/format.js';
import { run } from './db.js';

const KEEP = 2 * 24 * 3600;

export async function claimUpdate(updateId) {
  if (updateId == null) return true; // `tgcloud run` without ctx.update
  const res = await run('INSERT INTO processed_updates (update_id) VALUES (:u) ON CONFLICT DO NOTHING', { u: updateId });
  if (updateId % 200 === 0) {
    await run('DELETE FROM processed_updates WHERE created_at < :t', { t: nowUnix() - KEEP }); // occasional cleanup
  }
  return Boolean(res.rowsAffected);
}
