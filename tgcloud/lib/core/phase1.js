// Pure Phase 1 rules (no database, no Telegram), so they can be tested on their own.
// Ported from the Python app/core/phase1.py.

import { normalize } from './digits.js';

// ---------------------------------------------------------------- bridge signatures

export const SIGN_TOLERANCE_SECONDS = 300;

function hex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** HMAC-SHA256 over '<timestamp>.<body>', hex. Both bots share the secret. */
export async function sign(secret, timestamp, body) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${timestamp}.${body}`)));
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verify(secret, timestamp, signature, body, now) {
  if (!secret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIGN_TOLERANCE_SECONDS) return false;
  return sameText(await sign(secret, timestamp, body), String(signature));
}

// ---------------------------------------------------------------- invite links

const LINK_RE = /^r(\d+)c(\d+)$/;

/** Name stored on a publisher's invite link, read back when someone joins through it. */
export function linkName(mediaId, campaignId) {
  return `r${mediaId}c${campaignId}`;
}

/** 'r12c7' → [12, 7], anything else → null. */
export function parseLinkName(name) {
  const m = LINK_RE.exec(name || '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Accept @name, t.me/name, https://t.me/name or a numeric -100… id. */
export function parseChannelRef(text) {
  const t = normalize(text || '').trim();
  const m = /^(?:https?:\/\/)?(?:t(?:elegram)?\.me\/)([A-Za-z][A-Za-z0-9_]{3,31})\/?$/.exec(t);
  if (m) return '@' + m[1];
  if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(t)) return t;
  if (/^-100\d{5,}$/.test(t)) return Number(t);
  return null;
}

/** A bot username: letters, digits and _, ending in "bot". Returns it without @, or null. */
export function parseBotUsername(text) {
  const t = normalize(text || '').trim().replace(/^@/, '').replace(/^(?:https?:\/\/)?t\.me\//i, '');
  return /^[A-Za-z][A-Za-z0-9_]{2,30}bot$/i.test(t) ? t : null;
}

// ---------------------------------------------------------------- withdrawals

/** What the user receives. The fee comes out of the requested amount. */
export function withdrawSplit(amount, fee) {
  if (!(amount > 0) || fee < 0) throw new RangeError('مبلغ نامعتبر');
  if (amount <= fee) throw new RangeError('مبلغ باید از کارمزد بیشتر باشد');
  return amount - fee;
}

// ---------------------------------------------------------------- campaigns

/**
 * Advertiser side: what one reported join means for the bill.
 * refill → replaces a guaranteed leave for free; charge → a new paid unit; ignore → over-delivery.
 */
export function joinDecision(delivered, quantity, refillDue) {
  if (refillDue > 0) return 'refill';
  if (delivered < quantity) return 'charge';
  return 'ignore';
}

/** A leave is replaced for free only with the guarantee and inside its window (unix seconds). */
export function refillEligible(guarantee, days, joinedAt, leftAt) {
  return Boolean(guarantee) && days > 0 && leftAt - joinedAt <= days * 86400;
}

/** When to re-check membership next (unix seconds), or null when the schedule is finished. */
export function nextCheckAt(joinedAt, hours, checksDone) {
  const pending = [...(hours || [])].filter((h) => h > 0).sort((a, b) => a - b);
  if (checksDone >= pending.length) return null;
  return joinedAt + pending[checksDone] * 3600;
}

/** Telegram member statuses that count as "in the channel". */
export const MEMBER_STATES = ['member', 'administrator', 'creator'];

export function isMemberStatus(member) {
  if (!member) return false;
  return MEMBER_STATES.includes(member.status) || (member.status === 'restricted' && Boolean(member.is_member));
}

/** From a chat_member update: 'join', 'leave' or null. */
export function memberChange(oldMember, newMember) {
  const was = isMemberStatus(oldMember);
  const now = isMemberStatus(newMember);
  if (!was && now) return 'join';
  if (was && !now) return 'leave';
  return null;
}

/** API key for a publisher's bot. */
export function newApiKey() {
  return (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');
}

// ---------------------------------------------------------------- update 2: grades, slots, views, posts

/** Category → grade (A/B/C). Unknown categories are C. */
export function gradeOf(category, gradeLists) {
  for (const g of ['A', 'B']) if ((gradeLists?.[g] || []).includes(category)) return g;
  return 'C';
}

/** Tehran is UTC+03:30 all year (no daylight saving since 2022). */
export const TEHRAN_OFFSET = 3.5 * 3600;

/** 'YYYY-MM-DD' + 'HH:MM' in Tehran → unix seconds. */
export function tehranUnix(ymd, hhmm) {
  const [y, mo, d] = String(ymd).split('-').map(Number);
  const [h, mi] = String(hhmm).split(':').map(Number);
  return Date.UTC(y, mo - 1, d, h, mi) / 1000 - TEHRAN_OFFSET;
}

/** unix seconds → the Tehran calendar day 'YYYY-MM-DD'. */
export function tehranDay(unix) {
  return new Date((Number(unix) + TEHRAN_OFFSET) * 1000).toISOString().slice(0, 10);
}

/** Start and end (unix) of a daily-post slot. day/prenight last 24h; night runs to night_end. */
export function slotBounds(slot, ymd, times) {
  const start = tehranUnix(ymd, times[slot]);
  if (slot === 'night') {
    let end = tehranUnix(ymd, times.night_end);
    if (end <= start) end += 86400;
    return [start, end];
  }
  return [start, start + 86400];
}

export function onTime(posted, start, toleranceMinutes) {
  return Math.abs(posted - start) <= toleranceMinutes * 60;
}

/** Average views of up to n posts just before and n just after the ad (forward mode). */
export function neighborsAverage(views, adId, n) {
  const ids = Object.keys(views || {}).map(Number);
  const before = ids.filter((i) => i < adId).sort((a, b) => b - a).slice(0, n);
  const after = ids.filter((i) => i > adId).sort((a, b) => a - b).slice(0, n);
  const picked = [...before, ...after].map((i) => views[i]);
  return picked.length ? Math.floor(picked.reduce((a, b) => a + b, 0) / picked.length) : null;
}

/** Micro-USDT owed for `delivered` units (capped at the order), unitPrice per unitSize units. */
export function chargeTotal(delivered, quantity, unitPrice, unitSize = 1) {
  return Math.floor((Math.min(delivered, quantity) * unitPrice) / Math.max(unitSize, 1));
}

export function proxyPrice(thousands, hours, rate) {
  return thousands * hours * rate;
}

/** Identifies a post's content across bots and copies: media id + whitespace-normalised text. */
export async function fingerprint(text, fileUniqueId) {
  const norm = String(text || '').split(/\s+/).filter(Boolean).join(' ').slice(0, 1000);
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${fileUniqueId || ''}|${norm}`));
  return hex(buf);
}

/** file_unique_id of a message's media, or null. */
export function mediaUniqueId(m) {
  if (m?.photo?.length) return m.photo[m.photo.length - 1].file_unique_id;
  for (const k of ['video', 'animation', 'document', 'audio', 'voice', 'video_note']) if (m?.[k]) return m[k].file_unique_id;
  return null;
}

export function contentFingerprint(m) {
  return fingerprint(m?.text ?? m?.caption, mediaUniqueId(m));
}

/** { chatId, username, messageId } when the message was forwarded from a public channel. */
export function publicSource(m) {
  const o = m?.forward_origin;
  if (o?.type === 'channel' && o.chat?.username) return { chatId: o.chat.id, username: o.chat.username, messageId: o.message_id };
  return null;
}

/** '1.2K' / '3,401' / '2M' → a number (Telegram's public page rounds above 1000). */
export function parseViews(text) {
  const t = String(text || '').trim().replace(/,/g, '');
  const m = /^([\d.]+)\s*([KM]?)$/i.exec(t);
  if (!m) return null;
  const mult = { '': 1, K: 1000, M: 1_000_000 }[m[2].toUpperCase()];
  return Math.round(Number(m[1]) * mult);
}

/**
 * Posts and their views from a channel's public web page (https://t.me/s/<name>).
 * Returns { id: views }; posts without a view counter are left out.
 */
export function parseChannelPage(html, username) {
  const out = {};
  const re = /data-post="([^"\/]+)\/(\d+)"([\s\S]*?)(?=data-post="|$)/g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    if (username && m[1].toLowerCase() !== String(username).toLowerCase()) continue;
    const v = /class="tgme_widget_message_views">([^<]+)</.exec(m[3]);
    const n = v ? parseViews(v[1]) : null;
    if (n !== null) out[Number(m[2])] = n;
  }
  return out;
}
