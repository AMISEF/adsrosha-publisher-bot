// View counter for public channels. Bots cannot read post views, and this serverless platform
// cannot run a user account (the Python bot used Telethon), so views are read from the channel's
// public web page https://t.me/s/<name>. Counts above 1000 come rounded there (1.2K).
//
// Every function returns null when the page cannot be read: callers must never treat null as
// "deleted" (they wait and try again).

import { fetch } from 'sdk';
import { parseChannelPage } from '../core/phase1.js';

/** id → views of the posts before `before` (newest ~20), or null. */
async function page(username, before = null) {
  const url = `https://t.me/s/${encodeURIComponent(username)}${before ? `?before=${Number(before)}` : ''}`;
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; RoshaBot/1.0)' } });
    if (!res.ok) return null;
    return parseChannelPage(await res.text(), username);
  } catch (e) {
    console.warn(`counter: cannot read ${username}`, e?.message || e);
    return null;
  }
}

/** Views of the post and its neighbours, or null. */
export async function around(username, msgId) {
  const older = await page(username, Number(msgId) + 1); // ends with msgId
  if (older === null) return null;
  const newer = await page(username, Number(msgId) + 21);
  return { ...older, ...(newer || {}) };
}

/** true / false, or null when the page cannot answer. */
export async function exists(username, msgId) {
  const views = await page(username, Number(msgId) + 1);
  if (views === null) return null;
  const ids = Object.keys(views).map(Number);
  if (!ids.length) return null; // empty page: private or unreadable, never "deleted"
  return ids.includes(Number(msgId));
}

/** Views of one post (null if unknown). */
export async function postViews(username, msgId) {
  const views = await page(username, Number(msgId) + 1);
  if (views === null) return null;
  return views[Number(msgId)] ?? null;
}

/** Average views of the channel's latest posts: an estimate of what one post gets. */
export async function recentAverage(username, n = 5) {
  const views = await page(username);
  if (!views) return null;
  const latest = Object.keys(views).map(Number).sort((a, b) => b - a).slice(0, n).map((i) => views[i]);
  return latest.length ? Math.floor(latest.reduce((a, b) => a + b, 0) / latest.length) : null;
}
