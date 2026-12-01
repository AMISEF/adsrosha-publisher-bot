// Read and change platform settings across the three layers (campaign > ad type > global > default).

import * as sr from '../core/settings_registry.js';
import { nowUnix } from '../core/format.js';
import { audit } from './audit.js';
import { all, get as getRow, parseJson, run } from './db.js';

function scopeIdOf(scope, scopeId) {
  return scope === sr.GLOBAL ? '' : String(scopeId ?? '');
}

export async function getCampaign(campaignId) {
  if (!Number.isSafeInteger(Number(campaignId))) return null;
  return getRow('SELECT * FROM campaigns WHERE id = :id', { id: Number(campaignId) });
}

async function load(adType, campaignId) {
  const conds = [`(scope = 'global' AND scope_id = '')`];
  const params = {};
  if (adType) {
    conds.push(`(scope = 'adtype' AND scope_id = :ad)`);
    params.ad = adType;
  }
  if (campaignId != null) {
    conds.push(`(scope = 'campaign' AND scope_id = :cid)`);
    params.cid = String(campaignId);
  }
  const rows = await all(`SELECT scope, "key", value FROM setting_values WHERE ${conds.join(' OR ')}`, params);
  const map = new Map();
  for (const r of rows) map.set(`${r.scope}|${r.key}`, parseJson(r.value));
  return map;
}

const pick = (layers, scope, key) => (layers.has(`${scope}|${key}`) ? layers.get(`${scope}|${key}`) : sr.MISSING);

/** Every setting visible at a scope, with the value that applies and where it comes from. */
export async function effectiveAll(scope, { adType = null, campaignId = null } = {}) {
  if (scope === sr.CAMPAIGN && campaignId != null && !adType) {
    const c = await getCampaign(campaignId);
    adType = c ? c.ad_type : null;
  }
  const layers = await load(adType, scope === sr.CAMPAIGN ? campaignId : null);
  return sr.keysForScope(scope, adType).map((defn) => {
    const [value, source] = sr.resolve(defn, {
      globalValue: pick(layers, sr.GLOBAL, defn.key),
      adtypeValue: scope !== sr.GLOBAL ? pick(layers, sr.ADTYPE, defn.key) : sr.MISSING,
      campaignValue: scope === sr.CAMPAIGN ? pick(layers, sr.CAMPAIGN, defn.key) : sr.MISSING,
    });
    return {
      defn,
      value,
      source,
      ownValueSet: layers.has(`${scope}|${defn.key}`),
      display: sr.formatValue(defn, value),
      unset: sr.isUnset(defn, value),
    };
  });
}

/** The value that applies for a key. */
export async function getSetting(key, { adType = null, campaignId = null } = {}) {
  const defn = sr.getDef(key);
  if (campaignId != null && !adType) {
    const c = await getCampaign(campaignId);
    adType = c ? c.ad_type : null;
  }
  const layers = await load(adType, campaignId);
  const [value] = sr.resolve(defn, {
    globalValue: pick(layers, sr.GLOBAL, key),
    adtypeValue: pick(layers, sr.ADTYPE, key),
    campaignValue: pick(layers, sr.CAMPAIGN, key),
  });
  return value;
}

/** Several global settings in one query: { key: value }. */
export async function getGlobals(keys) {
  const layers = await load(null, null);
  const out = {};
  for (const key of keys) {
    const defn = sr.getDef(key);
    out[key] = sr.resolve(defn, { globalValue: pick(layers, sr.GLOBAL, key) })[0];
  }
  return out;
}

async function scopeAdType(scope, scopeId) {
  if (scope === sr.ADTYPE) {
    if (!sr.adTypeExists(scopeId)) throw new sr.SettingError('نوع تبلیغ ناشناخته');
    return String(scopeId);
  }
  if (scope === sr.CAMPAIGN) {
    const c = await getCampaign(scopeId);
    if (!c) throw new sr.SettingError('کمپین پیدا نشد');
    return c.ad_type;
  }
  return null;
}

/** Parse admin input, store it at the scope, and log the change. Returns the stored value. */
export async function setValue({ scope, scopeId, key, raw, actorTgId }) {
  const defn = sr.getDef(key);
  const adType = await scopeAdType(scope, scopeId);
  if (!defn.scopes.includes(scope)) throw new sr.SettingError('این تنظیم در این سطح قابل تغییر نیست');
  if (scope !== sr.GLOBAL && !sr.applies(defn, adType)) throw new sr.SettingError('این تنظیم برای این نوع تبلیغ کاربرد ندارد');
  const tiers = sr.BY_KEY['publisher.tiers'] ? await getSetting('publisher.tiers') : null;
  const value = sr.parseValue(defn, raw, { tiers });
  const sid = scopeIdOf(scope, scopeId);
  const old = await getRow(`SELECT value FROM setting_values WHERE scope = :s AND scope_id = :sid AND "key" = :k`, { s: scope, sid, k: key });
  await run(
    `INSERT INTO setting_values (scope, scope_id, "key", value, updated_by, updated_at)
     VALUES (:s, :sid, :k, :v, :by, :now)
     ON CONFLICT (scope, scope_id, "key") DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    { s: scope, sid, k: key, v: JSON.stringify(value), by: actorTgId, now: nowUnix() },
  );
  // Secrets never go into the audit log in clear.
  const shown = (v) => (key === 'bridge.secret' && v ? sr.formatValue(defn, v) : v);
  await audit(actorTgId, 'setting_set', `${scope}:${sid}:${key}`, { value: shown(parseJson(old?.value)) }, { value: shown(value) });
  return value;
}

/** Remove the override at this scope so the value falls back to the layer above. */
export async function clearValue({ scope, scopeId, key, actorTgId }) {
  const sid = scopeIdOf(scope, scopeId);
  const params = { s: scope, sid, k: key };
  const old = await getRow(`SELECT value FROM setting_values WHERE scope = :s AND scope_id = :sid AND "key" = :k`, params);
  await run(`DELETE FROM setting_values WHERE scope = :s AND scope_id = :sid AND "key" = :k`, params);
  await audit(actorTgId, 'setting_clear', `${scope}:${sid}:${key}`, { value: parseJson(old?.value) }, null);
}
