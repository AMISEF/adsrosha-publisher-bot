// Admin: settings at three levels (global / ad type / campaign).

import { AD_TYPES } from '../../core/adtypes.js';
import { clip, esc } from '../../core/format.js';
import { parseIntStrict } from '../../core/digits.js';
import * as sr from '../../core/settings_registry.js';
import { clearValue, effectiveAll, getCampaign, setValue } from '../../services/settings.js';
import { cancelKb, hint, ikb, mainKb, msg, row, title } from '../ui.js';
import { backHome } from './panel.js';

function scopeArgs(scope, sid) {
  if (scope === sr.ADTYPE) return { adType: sid };
  if (scope === sr.CAMPAIGN) return { campaignId: Number(sid) };
  return {};
}

function validScope(scope, sid) {
  if (scope === sr.GLOBAL) return true;
  if (scope === sr.ADTYPE) return sr.adTypeExists(sid);
  if (scope === sr.CAMPAIGN) return /^\d{1,12}$/.test(sid);
  return false;
}

async function scopeTitle(scope, sid) {
  if (scope === sr.GLOBAL) return msg(title('⚙️', 'تنظیمات کل پلتفرم'), 'این مقادیر پیش‌فرض همه نوع تبلیغ‌ها و کمپین‌هاست.');
  if (scope === sr.ADTYPE) return msg(title('📦', `تنظیمات نوع تبلیغ: ${AD_TYPES[sid].label}`), 'برای همه کمپین‌های این نوع اعمال می‌شود.');
  const camp = await getCampaign(sid);
  const label = camp ? AD_TYPES[camp.ad_type]?.label || camp.ad_type : '?';
  return msg(title('🎯', `تنظیمات کمپین #${sid} (${label})`), 'فقط برای همین کمپین اعمال می‌شود.');
}

export async function renderScope(scope, sid) {
  const items = await effectiveAll(scope, scopeArgs(scope, sid));
  const rows = items.map((e) => {
    const mark = e.unset ? '⚠️ ' : '';
    const inherited = e.ownValueSet ? '' : ' ↩︎';
    return [[clip(`${mark}${e.defn.label}: ${e.display}${inherited}`, 60), `Ak:${scope}:${sid}:${sr.KEY_INDEX[e.defn.key]}`]];
  });
  rows.push([scope === sr.ADTYPE ? ['🔙 انواع تبلیغ', 'Aat'] : backHome]);
  const text = msg(await scopeTitle(scope, sid), '↩︎ یعنی مقدار از سطح بالاتر آمده.\n⚠️ یعنی تنظیم ضروری هنوز مقدار نگرفته.');
  return { text, extra: { reply_markup: ikb(rows) } };
}

export async function renderKey(scope, sid, k) {
  const defn = sr.REGISTRY[k];
  const items = await effectiveAll(scope, scopeArgs(scope, sid));
  const e = items.find((i) => i.defn.key === defn.key);
  if (!e) return null;
  const rows = [[['✏️ تغییر مقدار', `Ae:${scope}:${sid}:${k}`]]];
  if (e.ownValueSet) rows.push([[scope === sr.GLOBAL ? '↩️ برگشت به پیش‌فرض سیستم' : '↩️ حذف مقدار این سطح', `Ax:${scope}:${sid}:${k}`]]);
  rows.push([['🔙 بازگشت', `As:${scope}:${sid}`]]);
  return {
    text: msg(
      title('🔧', defn.label),
      esc(defn.help),
      [row('📌 مقدار فعلی', `<b>${esc(e.display)}</b>`), row('📍 منبع', sr.SCOPE_LABELS[e.source])].join('\n'),
      e.unset ? '⚠️ این تنظیم ضروری است و هنوز مقدار نگرفته.' : null,
    ),
    extra: { reply_markup: ikb(rows) },
  };
}

function parseRef(args) {
  const [scope, sid, k] = args;
  const idx = Number(k);
  if (!validScope(scope, sid) || !Number.isInteger(idx) || !sr.REGISTRY[idx]) return null;
  return { scope, sid, k: idx };
}

async function showScope(c, [scope, sid]) {
  if (!validScope(scope, sid)) return c.toast('نامعتبر', true);
  await c.clearState();
  await c.toast();
  const v = await renderScope(scope, sid);
  await c.show(v.text, v.extra);
}

async function adTypes(c) {
  await c.toast();
  const rows = Object.values(AD_TYPES).map((a) => [[`${a.emoji} ${a.label}`, `As:adtype:${a.code}`]]);
  rows.push([backHome]);
  await c.show(msg(title('📦', 'تنظیمات هر نوع تبلیغ'), 'نوع تبلیغ را انتخاب کنید 👇'), { reply_markup: ikb(rows) });
}

async function showKey(c, args) {
  const ref = parseRef(args);
  if (!ref) return c.toast('نامعتبر', true);
  const v = await renderKey(ref.scope, ref.sid, ref.k);
  if (!v) return c.toast('این تنظیم در این سطح وجود ندارد', true);
  await c.toast();
  await c.show(v.text, v.extra);
}

async function editKey(c, args) {
  const ref = parseRef(args);
  if (!ref) return c.toast('نامعتبر', true);
  const defn = sr.REGISTRY[ref.k];
  await c.setState('admin.setting', ref);
  await c.toast();
  await c.reply(msg(`✏️ مقدار جدید «<b>${esc(defn.label)}</b>» را بفرستید:`, hint(esc(sr.formatHint(defn)))), { reply_markup: cancelKb('مقدار جدید') });
}

async function setFromText(c) {
  const { scope, sid, k } = c.data;
  const defn = sr.REGISTRY[k];
  try {
    await setValue({ scope, scopeId: scope === sr.GLOBAL ? null : sid, key: defn.key, raw: c.message.text || '', actorTgId: c.from.id });
  } catch (e) {
    if (e instanceof sr.SettingError) return c.reply(`❌ ${esc(e.message)}\n\nدوباره بفرستید یا «✖️ انصراف» را بزنید.`);
    throw e;
  }
  await c.clearState();
  await c.reply('✅ ذخیره شد.', { reply_markup: mainKb(true) });
  const v = await renderKey(scope, sid, k);
  await c.reply(v.text, v.extra);
}

async function clearKey(c, args) {
  const ref = parseRef(args);
  if (!ref) return c.toast('نامعتبر', true);
  const defn = sr.REGISTRY[ref.k];
  await clearValue({ scope: ref.scope, scopeId: ref.scope === sr.GLOBAL ? null : ref.sid, key: defn.key, actorTgId: c.from.id });
  await c.toast('↩️ حذف شد؛ مقدار سطح بالاتر اعمال می‌شود.');
  const v = await renderKey(ref.scope, ref.sid, ref.k);
  await c.show(v.text, v.extra);
}

async function campaignPrompt(c) {
  await c.setState('admin.campaign', {});
  await c.toast();
  await c.reply(msg('🎯 شماره کمپین را بفرستید:', hint('مثال: 12')), { reply_markup: cancelKb('شماره کمپین') });
}

async function campaignId(c) {
  let id;
  try {
    id = parseIntStrict(c.message.text || '');
  } catch {
    return c.reply('⚠️ شماره معتبر نیست. دوباره بفرستید.');
  }
  if (!(await getCampaign(id))) return c.reply('🔍 کمپین پیدا نشد. شماره را بررسی کنید یا «✖️ انصراف» را بزنید.');
  await c.clearState();
  await c.reply('🎯 کمپین پیدا شد.', { reply_markup: mainKb(true) });
  const v = await renderScope(sr.CAMPAIGN, String(id));
  await c.reply(v.text, v.extra);
}

export function register(r) {
  r.callback('As', showScope);
  r.callback('Aat', adTypes);
  r.callback('Ak', showKey);
  r.callback('Ae', editKey);
  r.callback('Ax', clearKey);
  r.callback('Ac', campaignPrompt);
  r.state('admin.setting', setFromText, { admin: true });
  r.state('admin.campaign', campaignId, { admin: true });
}
