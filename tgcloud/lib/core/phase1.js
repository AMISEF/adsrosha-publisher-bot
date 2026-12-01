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
