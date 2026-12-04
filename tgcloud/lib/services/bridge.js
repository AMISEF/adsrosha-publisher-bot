// Link to the advertiser bot (@RoshaAgencybot) over Telegram's bot-to-bot messages (Bot API 10.0).
//
// Serverless endpoints accept only Mini App calls, so the bots cannot call each other over HTTP.
// Each side sends the other a private text message instead:
//
//   ROSHA1 <ts> <sig|-> <json>      json = { path, body }
//
// Telegram proves which bot sent it (from.is_bot + from.username). When `bridge.secret` is set
// (the same value in both bots) every message is also signed: sig = HMAC-SHA256(secret, "<ts>.<json>").
// A bridge message is never answered, so the two bots cannot loop.
//
// In : /bridge/campaign/upsert   a network order of the advertiser bot (member, uploader, view, daily)
// Out: /bridge/events            join / leave / progress / close (services/outbox.js, with retries)

import { api } from 'sdk';
import { nowUnix } from '../core/format.js';
import { sign } from '../core/phase1.js';
import { upsertCampaign } from './network.js';
import { getGlobals } from './settings.js';
import { run } from './db.js';

export const PREFIX = 'ROSHA1';
const TOLERANCE = 600; // seconds; Telegram may deliver a little late

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function encode(path, body, secret, ts = nowUnix()) {
  const json = JSON.stringify({ path, body });
  const sig = secret ? await sign(secret, String(ts), json) : '-';
  return `${PREFIX} ${ts} ${sig} ${json}`;
}

/** Parse and check a bridge message. Returns { path, body } or null. */
export async function decode(text, secret, now = nowUnix()) {
  const m = /^ROSHA1 (\d{1,12}) ([0-9a-f]{64}|-) (\{[\s\S]*\})$/.exec(String(text || ''));
  if (!m) return null;
  const [, ts, sig, json] = m;
  if (Math.abs(now - Number(ts)) > TOLERANCE) return null;
  if (secret && !sameText(await sign(secret, ts, json), sig)) return null;
  try {
    const msg = JSON.parse(json);
    return typeof msg?.path === 'string' ? msg : null;
  } catch {
    return null;
  }
}

/** The peer bot's username, or '' when the bridge is off (an old https:// value counts as off). */
export async function bridgeConfig() {
  const cfg = await getGlobals(['bridge.peer_url', 'bridge.secret']);
  const raw = String(cfg['bridge.peer_url'] || '').trim().replace(/^@/, '');
  const peer = /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(raw) ? raw : '';
  return { peer, secret: cfg['bridge.secret'] || '' };
}

export async function isFromPeer(message) {
  if (!message?.from?.is_bot || message.chat?.type !== 'private') return false;
  const { peer } = await bridgeConfig();
  return !!peer && String(message.from.username || '').toLowerCase() === peer.toLowerCase();
}

/** Keep a short trail of bridge traffic (last 500 rows) to check the link. Never throws. */
export async function logBridge(dir, path, result) {
  try {
    await run('INSERT INTO bridge_log (dir, path, result, created_at) VALUES (:d, :p, :r, unixepoch())', {
      d: dir, p: String(path || '').slice(0, 64), r: String(result || '').slice(0, 300),
    });
    await run('DELETE FROM bridge_log WHERE id <= (SELECT MAX(id) FROM bridge_log) - 500');
  } catch (e) {
    console.warn('bridge log failed', e?.message || e);
  }
}

/** Send one bridge message to the peer bot. Throws on failure (the outbox retries). */
export async function sendToPeer(path, body) {
  const { peer, secret } = await bridgeConfig();
  if (!peer) throw new Error('bridge off');
  try {
    await api.sendMessage({ chat_id: `@${peer}`, text: await encode(path, body, secret) });
  } catch (e) {
    await logBridge('out', path, `error: ${e?.description || e?.message || e}`);
    throw e;
  }
  await logBridge('out', path, 'sent');
}

/** The advertiser bot sends a channel by username; invite links need its chat id. */
async function resolveChat(p) {
  if (Number(p.chat_id) || !p.username) return p;
  try {
    const chat = await api.getChat({ chat_id: `@${String(p.username).replace(/^@/, '')}` });
    return { ...p, chat_id: Number(chat.id), title: p.title || chat.title };
  } catch (e) {
    console.warn(`bridge: cannot resolve @${p.username}: ${e?.description || e?.message || e}`);
    return p;
  }
}

/** Handle a message from the peer bot. Never replies. */
export async function receive(message) {
  const { secret } = await bridgeConfig();
  const m = await decode(message.text, secret);
  if (!m) {
    console.warn('bridge: rejected message from peer (format, time or signature)');
    await logBridge('in', '', 'rejected');
    return { bridge: 'rejected' };
  }
  if (m.path === '/bridge/ping') {
    await logBridge('in', m.path, 'ping');
    return { bridge: 'ping' };
  }
  if (m.path === '/bridge/campaign/upsert') {
    const p = m.body || {};
    if (!Number(p.id) || !p.ad_type || p.ad_type === 'proxy') return { bridge: 'bad' }; // proxy sponsorship removed
    const camp = await upsertCampaign(await resolveChat(p));
    if (!Number(camp?.chat_id)) console.warn(`bridge: campaign ${p.id} has no chat id (is this bot admin of @${p.username}?)`);
    await logBridge('in', m.path, `campaign ${p.id} -> ${camp?.id ?? 'none'} chat ${camp?.chat_id ?? 0} ${camp?.status ?? ''}`);
    return { bridge: 'upsert', campaign: camp?.id ?? null };
  }
  await logBridge('in', m.path, 'unknown_path');
  return { bridge: 'unknown_path' };
}
