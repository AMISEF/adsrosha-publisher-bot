// Background work without a scheduler. The platform has no cron, so the jobs the Python bot ran
// every 60 seconds (release held earnings, re-check memberships, send the outbox) run here at
// most once a minute, piggybacking on incoming updates. /jobs (owner) runs them on demand.

import { get } from './db.js';
import { claimInterval } from './kv.js';
import { recheckDue, releaseDue, rotateFinished } from './network.js';
import { flushOnce } from './outbox.js';
import { settleViews, tick } from './placements.js';

export const JOBS_EVERY = 60;
export const SETTLE_EVERY = 300;

/** Send placement notices ({ userId, text }) to their owners. */
export async function deliverNotices(io, notices) {
  for (const n of notices || []) {
    const u = await get('SELECT tg_id FROM users WHERE id = :id', { id: n.userId });
    if (u) await io.trySend(u.tg_id, n.text);
  }
  return (notices || []).length;
}

async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(`job ${name} failed`, e?.stack || e);
    return -1;
  }
}

/** Run the jobs if a minute has passed since the last run (or always with force). */
export async function runJobs(io, { force = false } = {}) {
  if (!force && !(await claimInterval('jobs.tick', JOBS_EVERY))) return null;
  return {
    released: await step('release_due', () => releaseDue({ limit: 50 })),
    rechecked: await step('recheck_due', () => recheckDue(io, { limit: 10 })),
    rotated: await step('rotate_links', () => rotateFinished(io, { limit: 3 })),
    posts: await step('post_ads', async () => deliverNotices(io, await tick({ limit: 10 }))),
    settled:
      force || (await claimInterval('jobs.settle', SETTLE_EVERY))
        ? await step('settle_views', async () => deliverNotices(io, await settleViews({ limit: 5 })))
        : 0,
    sent: await step('outbox', () => flushOnce({ limit: 10 })),
  };
}

/** Never let a job failure break the update that triggered it. */
export async function maybeRunJobs(io) {
  if (io.test) return null;
  try {
    return await runJobs(io);
  } catch (e) {
    console.error('jobs failed', e?.stack || e);
    return null;
  }
}
