// Every configurable value on the platform, with its type, scope and default. Pure: no SDK imports.
//
// Settings resolve in layers: a campaign's own value, then its ad type's value, then the
// global value, then the built-in default below. The admin sets all of it from the panel.

import { AD_TYPES, GRADES, MEDIA_TYPES, isValidAddress } from './adtypes.js';
import { normalize } from './digits.js';
import { MoneyError, formatUsdt, parseUsdt } from './money.js';

export const GLOBAL = 'global';
export const ADTYPE = 'adtype';
export const CAMPAIGN = 'campaign';
const ALL_SCOPES = [GLOBAL, ADTYPE, CAMPAIGN];
const GLOBAL_ONLY = [GLOBAL];

export const SCOPE_LABELS = {
  [CAMPAIGN]: 'همین کمپین',
  [ADTYPE]: 'نوع تبلیغ',
  [GLOBAL]: 'تنظیمات کل',
  default: 'پیش‌فرض سیستم',
};

export class SettingError extends Error {}

const ROLE = 'publisher';
const ADV = 'advertiser';
const PUB = 'publisher';

function def(key, label, help, type, dflt, opts = {}) {
  return {
    key,
    label,
    help,
    type, // bool | int | usdt | percent | enum | int_list | str_list | tier_usdt_map | grade_usdt_map | hhmm | str | address_tron | address_bep20
    default: dflt,
    scopes: opts.scopes ?? ALL_SCOPES,
    appliesTo: opts.appliesTo ?? null, // ad types; null = all
    required: opts.required ?? false,
    choices: opts.choices ?? [],
    forBot: opts.forBot ?? null, // advertiser | publisher | null (both)
    hidden: opts.hidden ?? false, // kept for stable positions, not shown in the panel
  };
}

export function applies(defn, adType) {
  return adType == null || defn.appliesTo == null || defn.appliesTo.includes(adType);
}

// Admin panel buttons refer to settings by position: add new settings at the END.
const ALL_DEFS = [
  // ---- Platform-wide only ----
  def('network.tron.enabled', 'شبکه TRON فعال', 'واریز و برداشت روی شبکه TRON (TRC20)', 'bool', true, { scopes: GLOBAL_ONLY }),
  def('network.bep20.enabled', 'شبکه BEP20 فعال', 'واریز و برداشت روی شبکه BNB Smart Chain (BEP20)', 'bool', true, { scopes: GLOBAL_ONLY }),
  def('deposit.min.tron', 'حداقل شارژ TRON', 'کمترین مبلغ واریز قابل قبول روی TRON', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('deposit.min.bep20', 'حداقل شارژ BEP20', 'کمترین مبلغ واریز قابل قبول روی BEP20', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.min.tron', 'حداقل برداشت TRON', 'کمترین مبلغ قابل برداشت روی TRON', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.min.bep20', 'حداقل برداشت BEP20', 'کمترین مبلغ قابل برداشت روی BEP20', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.fee.tron', 'کارمزد برداشت TRON', 'مبلغی که از هر برداشت روی TRON کسر می‌شود', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.fee.bep20', 'کارمزد برداشت BEP20', 'مبلغی که از هر برداشت روی BEP20 کسر می‌شود', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.auto.max_per_request', 'سقف برداشت خودکار هر درخواست', 'بالاتر از این مبلغ، برداشت برای تایید دستی می‌رود. ۰ یعنی همه دستی', 'usdt', 0, { scopes: GLOBAL_ONLY }),
  def('withdraw.auto.max_daily', 'سقف برداشت خودکار روزانه', 'مجموع برداشت خودکار در ۲۴ ساعت. ۰ یعنی همه دستی', 'usdt', 0, { scopes: GLOBAL_ONLY }),
  def('referral.percent', 'درصد معرف', 'درصدی از خرید یا درآمد زیرمجموعه که به معرف می‌رسد (از سهم پلتفرم)', 'percent', '0', { scopes: GLOBAL_ONLY }),
  def('publisher.tiers', 'سطح‌های نمایش‌دهنده', 'اسم سطح‌ها به ترتیب از پایین به بالا', 'str_list', ['تازه‌کار', 'معمولی', 'سینیور'], { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('ads.categories', 'دسته‌بندی‌ها', 'دسته‌هایی که رسانه‌ها و کمپین‌ها انتخاب می‌کنند', 'str_list', ['خبری', 'پروکسی', 'قیمت دلار و طلا', 'ورزشی', 'فیلم و سریال', 'موسیقی', 'توییت', 'ادبی', 'تکنولوژی', 'عاشقانه', 'فان', 'سرگرمی', 'عمومی'], { scopes: GLOBAL_ONLY }),
  def('ads.banned_categories', 'دسته‌های ممنوع', 'تبلیغ در این موضوع‌ها پذیرفته نمی‌شود', 'str_list', [], { scopes: GLOBAL_ONLY }),
  // ---- Per ad type, overridable per campaign ----
  def('price.per_unit', 'قیمت فروش هر واحد', 'مبلغی که تبلیغ‌دهنده برای هر واحد می‌پردازد', 'usdt', 0, { required: true, forBot: ADV }),
  def('publisher.rate', 'نرخ پرداخت هر سطح', 'مبلغی که برای هر واحد به نمایش‌دهنده هر سطح پرداخت می‌شود', 'tier_usdt_map', {}, { required: true, forBot: PUB }),
  def('publisher.allowed_tiers', 'سطح‌های مجاز', 'فقط این سطح‌ها این تبلیغ را می‌گیرند. خالی یعنی همه', 'str_list', [], { forBot: PUB }),
  def('hold.days', 'دوره نگهداری درآمد (روز)', 'درآمد نمایش‌دهنده این مدت در انتظار می‌ماند. ۰ یعنی خاموش', 'int', 0, { appliesTo: ['member', 'bot_start'], forBot: PUB }),
  def('recheck.enabled', 'چک مجدد عضویت', 'بررسی دوباره عضویت بعد از جوین', 'bool', false, { appliesTo: ['member', 'uploader'], forBot: PUB }),
  def('recheck.hours', 'زمان‌های چک مجدد (ساعت)', 'چند ساعت بعد از جوین، عضویت دوباره چک شود', 'int_list', [24, 72], { appliesTo: ['member', 'uploader'], forBot: PUB }),
  def('guarantee.enabled', 'ضمانت ریزش', 'جبران خودکار عضوهایی که لفت می‌دهند', 'bool', false, { appliesTo: ['member', 'uploader'], forBot: ADV }),
  def('guarantee.days', 'مدت ضمانت ریزش (روز)', 'تا این مدت بعد از جوین، لفت جبران می‌شود', 'int', 0, { appliesTo: ['member', 'uploader'], forBot: ADV }),
  def('leave.penalty', 'جریمه هر لفت', 'مبلغی که برای هر لفت از نمایش‌دهنده کسر می‌شود', 'usdt', 0, { appliesTo: ['member', 'uploader'], forBot: PUB }),
  def('speed.per_hour', 'سقف نتیجه در ساعت', '۰ یعنی بدون محدودیت', 'int', 0),
  def('speed.per_day', 'سقف نتیجه در روز', '۰ یعنی بدون محدودیت', 'int', 0),
  def('targeting.categories', 'دسته‌های هدف', 'فقط رسانه‌های این دسته‌ها. خالی یعنی همه', 'str_list', [], { forBot: ADV }),
  def('targeting.media_types', 'نوع رسانه هدف', 'از بین: ' + Object.entries(MEDIA_TYPES).map(([k, v]) => `${v} (${k})`).join('، ') + '. خالی یعنی همه', 'str_list', [], { forBot: ADV }),
  def('bot_start.verify_method', 'روش تایید رباتی', 'چطور استارت ربات تبلیغ‌دهنده تایید شود', 'enum', 'both', { scopes: [ADTYPE], appliesTo: ['bot_start'], choices: [['callback', 'کالبک'], ['token', 'توکن'], ['both', 'هر دو']] }),
  def('timed_post.hours', 'مدت ماندن پست (ساعت)', 'پست بعد از این مدت خودکار حذف می‌شود', 'int', 24, { scopes: [ADTYPE], appliesTo: ['timed_post'] }),
  def('timed_post.pin', 'پین پست', 'پست در کانال پین شود یا نه', 'bool', false, { scopes: [ADTYPE], appliesTo: ['timed_post'] }),
  // ---- Added in the serverless version (keep appending at the end) ----
  def('support.username', 'یوزرنیم پشتیبانی', 'آیدی تلگرام پشتیبانی بدون @. خالی یعنی پشتیبانی هنوز فعال نیست', 'str', '', { scopes: GLOBAL_ONLY }),
  def('deposit.address.tron', 'آدرس واریز TRON', 'آدرس کیف پول TRC20 پلتفرم که کاربران به آن واریز می‌کنند', 'address_tron', '', { scopes: GLOBAL_ONLY }),
  def('deposit.address.bep20', 'آدرس واریز BEP20', 'آدرس کیف پول BEP20 پلتفرم که کاربران به آن واریز می‌کنند', 'address_bep20', '', { scopes: GLOBAL_ONLY }),
  def('deposit.enabled', 'واریز فعال', 'امکان ثبت درخواست واریز برای کاربران', 'bool', true, { scopes: GLOBAL_ONLY }),
  def('withdraw.enabled', 'برداشت فعال', 'امکان ثبت درخواست برداشت برای کاربران', 'bool', true, { scopes: GLOBAL_ONLY }),
  def('transfer.min', 'حداقل انتقال وجه', 'کمترین مبلغ قابل انتقال بین کاربران. ۰ یعنی بدون حداقل', 'usdt', 0, { scopes: GLOBAL_ONLY }),
  // ---- Phase 1: publisher network (keep appending at the end) ----
  def('founding.enabled', 'برنامه نمایش‌دهنده‌های مؤسس', 'اولین نمایش‌دهنده‌های تاییدشده سطح ویژه می‌گیرند', 'bool', false, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('founding.slots', 'ظرفیت نمایش‌دهنده‌های مؤسس', 'چند نمایش‌دهنده اول سطح ویژه می‌گیرند', 'int', 0, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('founding.tier', 'سطح نمایش‌دهنده‌های مؤسس', 'اسم سطحی که به نمایش‌دهنده‌های مؤسس داده می‌شود', 'str', 'سینیور', { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('media.min_members', 'حداقل عضو کانال', 'کانال‌های کوچک‌تر از این قابل ثبت نیستند. ۰ یعنی بدون حداقل', 'int', 0, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('bridge.peer_url', 'ربات تبلیغ‌دهنده', 'یوزرنیم ربات تبلیغ‌دهنده؛ کمپین‌ها از آن می‌آیند و رویدادهای جوین و لفت با پیام ربات‌به‌ربات برایش فرستاده می‌شود. خالی یعنی خاموش', 'str', 'RoshaAgencybot', { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('bridge.secret', 'کلید مشترک دو ربات', 'اختیاری: همان bridge.secret ربات تبلیغ‌دهنده (حداقل ۳۲ کاراکتر)؛ اگر تنظیم شود پیام‌ها امضا و بررسی می‌شوند', 'str', '', { scopes: GLOBAL_ONLY, forBot: PUB }),
  // ---- Update 2: grades, view, daily post, proxy sponsorship (appended: positions are stable) ----
  def('grade.A', 'دسته‌های گرید A', 'دسته‌بندی‌هایی که گرید A حساب می‌شوند', 'str_list', ['خبری', 'پروکسی', 'قیمت دلار و طلا', 'ورزشی'], { scopes: GLOBAL_ONLY }),
  def('grade.B', 'دسته‌های گرید B', 'دسته‌بندی‌هایی که گرید B حساب می‌شوند', 'str_list', ['فیلم و سریال', 'موسیقی', 'توییت', 'ادبی', 'تکنولوژی'], { scopes: GLOBAL_ONLY }),
  def('grade.C', 'دسته‌های گرید C', 'بقیه دسته‌ها هم گرید C حساب می‌شوند', 'str_list', ['عاشقانه', 'فان', 'سرگرمی', 'عمومی'], { scopes: GLOBAL_ONLY }),
  def('view.payout', 'پرداخت هر ۱۰۰۰ بازدید', 'سهم نمایش‌دهنده برای هر گرید، مثل A=1, B=0.7, C=0.4', 'grade_usdt_map', {}, { scopes: GLOBAL_ONLY, required: true, forBot: PUB }),
  def('view.settle_hours', 'زمان شمارش بازدید (ساعت)', 'چند ساعت بعد از انتشار، بازدید شمرده و پرداخت شود', 'int', 24, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('view.neighbors', 'پست‌های مبنا در حالت فوروارد', 'تعداد پست بالا و پایین تبلیغ که میانگین بازدیدشان حساب می‌شود', 'int', 2, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('view.max_days', 'حداکثر مدت سفارش بازدید (روز)', 'بعد از این مدت، سفارش بسته می‌شود', 'int', 7, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('daily.time.day', 'ساعت پست روزانه', 'به وقت تهران، مثل 14:00', 'hhmm', '14:00', { scopes: GLOBAL_ONLY }),
  def('daily.time.prenight', 'ساعت پست قبل از شبانه', 'به وقت تهران، مثل 21:00', 'hhmm', '21:00', { scopes: GLOBAL_ONLY }),
  def('daily.time.night', 'ساعت شروع پست شبانه', 'به وقت تهران، مثل 00:00', 'hhmm', '00:00', { scopes: GLOBAL_ONLY }),
  def('daily.night_end', 'پایان پست شبانه', 'تا این ساعت پست تبلیغ باید آخرین پست کانال بماند', 'hhmm', '09:00', { scopes: GLOBAL_ONLY }),
  def('daily.days_ahead', 'رزرو پست روزانه تا چند روز آینده', '', 'int', 7, { scopes: GLOBAL_ONLY }),
  def('daily.payout.day', 'پرداخت پست روزانه (هر کانال)', 'سهم نمایش‌دهنده برای هر گرید', 'grade_usdt_map', {}, { scopes: GLOBAL_ONLY, required: true, forBot: PUB }),
  def('daily.payout.prenight', 'پرداخت پست قبل از شبانه (هر کانال)', 'سهم نمایش‌دهنده برای هر گرید', 'grade_usdt_map', {}, { scopes: GLOBAL_ONLY, required: true, forBot: PUB }),
  def('daily.payout.night', 'پرداخت پست شبانه (هر کانال)', 'سهم نمایش‌دهنده برای هر گرید', 'grade_usdt_map', {}, { scopes: GLOBAL_ONLY, required: true, forBot: PUB }),
  def('daily.tolerance_minutes', 'تلورانس زمان انتشار (دقیقه)', 'انتشار تا این مقدار زودتر یا دیرتر از ساعت پست قبول است', 'int', 60, { scopes: GLOBAL_ONLY, forBot: PUB }),
  def('proxy.payout', 'پرداخت هر ۱۰۰۰ کانکشن در ساعت', 'سهم صاحب پروکسی', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true, forBot: PUB, hidden: true }), // proxy sponsorship removed
  // ---- withdrawal in TRX (appended: admin buttons refer to settings by position) ----
  def('network.trx.enabled', 'برداشت ترون (TRX) فعال', 'امکان برداشت به ارز ترون؛ معادل مبلغ با نرخ روز پرداخت می‌شود', 'bool', true, { scopes: GLOBAL_ONLY }),
  def('withdraw.min.trx', 'حداقل برداشت TRX', 'کمترین مبلغ قابل برداشت به ترون (به تتر)', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
  def('withdraw.fee.trx', 'کارمزد برداشت TRX', 'مبلغی که از هر برداشت به ترون کسر می‌شود (به تتر)', 'usdt', 0, { scopes: GLOBAL_ONLY, required: true }),
];

// This bot only shows the settings that belong to it.
export const REGISTRY = ALL_DEFS.filter((d) => d.forBot === null || d.forBot === ROLE);
export const BY_KEY = Object.fromEntries(REGISTRY.map((d) => [d.key, d]));
export const KEY_INDEX = Object.fromEntries(REGISTRY.map((d, i) => [d.key, i]));

if (new Set(ALL_DEFS.map((d) => d.key)).size !== ALL_DEFS.length) throw new Error('duplicate setting key');

export function getDef(key) {
  const d = BY_KEY[key];
  if (!d) throw new SettingError(`تنظیم ناشناخته: ${key}`);
  return d;
}

/** Settings that can be set at a scope (and are relevant to the ad type). */
export function keysForScope(scope, adType = null) {
  return REGISTRY.filter((d) => !d.hidden && d.scopes.includes(scope) && (scope === GLOBAL || applies(d, adType)));
}

// ---------------------------------------------------------------- parsing

const TRUE = new Set(['1', 'on', 'true', 'yes', 'روشن', 'بله', 'اره', 'آره', 'فعال']);
const FALSE = new Set(['0', 'off', 'false', 'no', 'خاموش', 'خیر', 'نه', 'غیرفعال']);
const EMPTY = new Set(['', '-', 'خالی', 'هیچ', 'none']);

function split(text) {
  return normalize(text)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
}

function parsePercent(text) {
  const t = normalize(text).replace(/[%٪]/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new SettingError('درصد معتبر نیست');
  const value = Number(t);
  if (value < 0 || value > 100) throw new SettingError('درصد باید بین ۰ تا ۱۰۰ باشد');
  // canonical decimal string without trailing zeros
  const [w, f = ''] = t.split('.');
  const frac = f.replace(/0+$/, '');
  return (String(Number(w)) + (frac ? '.' + frac : ''));
}

/** Turn admin-typed text into the stored value for a setting. */
export function parseValue(defn, raw, { tiers = null } = {}) {
  const text = normalize(raw);
  const low = text.toLowerCase();
  switch (defn.type) {
    case 'bool':
      if (TRUE.has(low)) return true;
      if (FALSE.has(low)) return false;
      throw new SettingError('بنویسید «روشن» یا «خاموش»');
    case 'int':
      if (!/^\d{1,9}$/.test(text)) throw new SettingError('یک عدد صحیح و مثبت بفرستید');
      return Number(text);
    case 'usdt':
      try {
        return parseUsdt(text);
      } catch (e) {
        if (e instanceof MoneyError) throw new SettingError(e.message);
        throw e;
      }
    case 'percent':
      return parsePercent(text);
    case 'enum': {
      const hit = defn.choices.find(([value, label]) => low === value || text === label);
      if (hit) return hit[0];
      throw new SettingError('یکی از این‌ها را بنویسید: ' + defn.choices.map(([, l]) => l).join('، '));
    }
    case 'int_list': {
      if (EMPTY.has(low)) return [];
      const parts = split(text);
      if (!parts.every((p) => /^\d{1,6}$/.test(p))) throw new SettingError('فقط عدد صحیح، جدا شده با ویرگول');
      return [...new Set(parts.map(Number))].sort((a, b) => a - b);
    }
    case 'str_list': {
      if (defn.key === 'publisher.tiers' && EMPTY.has(low)) throw new SettingError('حداقل یک سطح لازم است');
      if (EMPTY.has(low)) return [];
      const seen = [];
      for (const p of split(text)) if (!seen.includes(p)) seen.push(p);
      if (seen.some((p) => p.length > 64)) throw new SettingError('هر مورد حداکثر ۶۴ کاراکتر');
      if (defn.key === 'targeting.media_types') {
        const bad = seen.filter((p) => !(p in MEDIA_TYPES));
        if (bad.length) throw new SettingError('نوع رسانه نامعتبر: ' + bad.join('، ') + '. مجاز: ' + Object.keys(MEDIA_TYPES).join('، '));
      }
      if (defn.key === 'publisher.allowed_tiers' && tiers) {
        const bad = seen.filter((p) => !tiers.includes(p));
        if (bad.length) throw new SettingError('سطح ناشناخته: ' + bad.join('، '));
      }
      if (defn.key === 'publisher.tiers' && seen.length === 0) throw new SettingError('حداقل یک سطح لازم است');
      return seen;
    }
    case 'tier_usdt_map': {
      if (EMPTY.has(low)) return {};
      const amounts = {};
      for (const part of split(text)) {
        if (!part.includes('=')) throw new SettingError('هر مورد باید به شکل نام=مبلغ باشد');
        const idx = part.indexOf('=');
        const name = part.slice(0, idx).trim();
        const amount = part.slice(idx + 1).trim();
        if (tiers && !tiers.includes(name)) throw new SettingError(`سطح ناشناخته: ${name}. سطح‌های فعلی: ` + tiers.join('، '));
        try {
          amounts[name] = parseUsdt(amount);
        } catch (e) {
          if (e instanceof MoneyError) throw new SettingError(`${name}: ${e.message}`);
          throw e;
        }
      }
      return amounts;
    }
    case 'grade_usdt_map': {
      if (EMPTY.has(low)) return {};
      const amounts = {};
      for (const part of split(text)) {
        const idx = part.indexOf('=');
        if (idx < 0) throw new SettingError('هر مورد باید به شکل گرید=مبلغ باشد');
        const name = part.slice(0, idx).trim().toUpperCase();
        if (!GRADES.includes(name)) throw new SettingError(`گرید ناشناخته: ${name}. مجاز: A، B، C`);
        try {
          amounts[name] = parseUsdt(part.slice(idx + 1).trim());
        } catch (e) {
          if (e instanceof MoneyError) throw new SettingError(`${name}: ${e.message}`);
          throw e;
        }
      }
      return amounts;
    }
    case 'hhmm': {
      const m = /^(\d{1,2}):(\d{2})$/.exec(text);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new SettingError('ساعت را به شکل 14:00 بفرستید');
      return `${m[1].padStart(2, '0')}:${m[2]}`;
    }
    case 'str': {
      if (EMPTY.has(low)) {
        if (defn.key === 'founding.tier') throw new SettingError('سطح مؤسس نمی‌تواند خالی باشد');
        return '';
      }
      if (defn.key === 'bridge.peer_url') {
        const u = text.replace(/^@/, '').replace(/^https?:\/\/t\.me\//i, '');
        if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(u)) throw new SettingError('یوزرنیم ربات معتبر نیست. مثال: RoshaAgencybot');
        return u;
      }
      if (defn.key === 'bridge.secret') {
        if (!/^[\x21-\x7e]{32,256}$/.test(text)) throw new SettingError('کلید باید حداقل ۳۲ کاراکتر انگلیسی بدون فاصله باشد');
        return text;
      }
      if (defn.key === 'founding.tier') {
        if (tiers && !tiers.includes(text)) throw new SettingError('این سطح وجود ندارد. سطح‌های فعلی: ' + tiers.join('، '));
        return text.slice(0, 64);
      }
      const v = text.replace(/^@/, '').replace(/^https?:\/\/t\.me\//i, '');
      if (defn.key === 'support.username' && !/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(v)) {
        throw new SettingError('یوزرنیم معتبر نیست (۵ تا ۳۲ کاراکتر انگلیسی، عدد و _)');
      }
      if (v.length > 256) throw new SettingError('حداکثر ۲۵۶ کاراکتر');
      return v;
    }
    case 'address_tron':
    case 'address_bep20': {
      if (EMPTY.has(low)) return '';
      const network = defn.type === 'address_tron' ? 'tron' : 'bep20';
      if (!isValidAddress(network, text)) {
        throw new SettingError(network === 'tron' ? 'آدرس TRC20 معتبر نیست (با T شروع می‌شود، ۳۴ کاراکتر)' : 'آدرس BEP20 معتبر نیست (با 0x شروع می‌شود، ۴۲ کاراکتر)');
      }
      return text;
    }
    default:
      throw new SettingError(`نوع تنظیم پشتیبانی نمی‌شود: ${defn.type}`);
  }
}

export function formatValue(defn, value) {
  switch (defn.type) {
    case 'bool':
      return value ? 'روشن ✅' : 'خاموش ⛔️';
    case 'usdt':
      return formatUsdt(Number(value) || 0);
    case 'percent':
      return `${value}٪`;
    case 'enum':
      return (defn.choices.find(([v]) => v === value) || [null, String(value)])[1];
    case 'int_list':
    case 'str_list':
      return Array.isArray(value) && value.length ? value.join('، ') : 'خالی';
    case 'grade_usdt_map':
    case 'tier_usdt_map': {
      const entries = Object.entries(value || {});
      return entries.length ? entries.map(([k, v]) => `${k}=${formatUsdt(v, { withUnit: false })}`).join('، ') : 'تنظیم نشده';
    }
    case 'str':
      if (value && defn.key === 'bridge.secret') return `•••• ${String(value).slice(-4)}`;
      return value ? (['support.username', 'bridge.peer_url'].includes(defn.key) ? '@' + value : String(value)) : 'خالی';
    case 'address_tron':
    case 'address_bep20':
      return value ? String(value) : 'تنظیم نشده';
    default:
      return String(value);
  }
}

/** A required setting still at an empty/zero value. */
export function isUnset(defn, value) {
  if (!defn.required) return false;
  if (value === 0 || value === '' || value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

const FORMAT_HINTS = {
  bool: 'بنویسید «روشن» یا «خاموش».',
  int: 'یک عدد صحیح بفرستید. مثال: 7',
  usdt: 'مبلغ به تتر. مثال: 0.015',
  percent: 'درصد بین ۰ تا ۱۰۰. مثال: 60',
  int_list: 'عددها با ویرگول. مثال: 24, 72, 168 (برای خالی: خالی)',
  str_list: 'مقادیر با ویرگول. مثال: سرگرمی, آموزشی (برای خالی: خالی)',
  tier_usdt_map: 'برای هر سطح نام=مبلغ به تتر. مثال: تازه‌کار=0.008, معمولی=0.01, سینیور=0.012',
  grade_usdt_map: 'برای هر گرید گرید=مبلغ به تتر. مثال: A=1.5, B=1, C=0.6',
  hhmm: 'ساعت به وقت تهران. مثال: 14:00',
  str: 'متن را بفرستید (برای خالی: خالی).',
  address_tron: 'آدرس TRC20 را بفرستید. مثال: TXYZ… (برای خالی: خالی)',
  address_bep20: 'آدرس BEP20 را بفرستید. مثال: 0xAbC… (برای خالی: خالی)',
};

export function formatHint(defn) {
  if (defn.type === 'enum') return 'یکی از این‌ها: ' + defn.choices.map(([, l]) => l).join('، ');
  if (defn.key === 'support.username') return 'یوزرنیم را با یا بدون @ بفرستید. مثال: @support_id (برای خالی: خالی)';
  if (defn.key === 'founding.tier') return 'اسم یکی از سطح‌های نمایش‌دهنده را بفرستید. مثال: سینیور';
  if (defn.key === 'bridge.peer_url') return 'یوزرنیم ربات تبلیغ‌دهنده با یا بدون @. مثال: @RoshaAgencybot (برای خاموش: خالی)';
  if (defn.key === 'bridge.secret') return 'همان مقدار bridge.secret ربات تبلیغ‌دهنده (برای خالی: خالی)';
  return FORMAT_HINTS[defn.type] || '';
}

// ---------------------------------------------------------------- resolving

export const MISSING = Symbol('missing');

/** Pick the most specific value that is set. Returns [value, source]. */
export function resolve(defn, { globalValue = MISSING, adtypeValue = MISSING, campaignValue = MISSING } = {}) {
  for (const [value, source] of [
    [campaignValue, CAMPAIGN],
    [adtypeValue, ADTYPE],
    [globalValue, GLOBAL],
  ]) {
    if (value !== MISSING && defn.scopes.includes(source)) return [value, source];
  }
  return [structuredCloneSafe(defn.default), 'default'];
}

function structuredCloneSafe(v) {
  // The runtime has no structuredClone; defaults are plain JSON values.
  return v === null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v));
}

export function adTypeExists(code) {
  return Object.prototype.hasOwnProperty.call(AD_TYPES, code);
}
