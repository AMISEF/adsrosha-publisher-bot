import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalize, parseIntStrict, toFaDigits } from '../tgcloud/lib/core/digits.js';
import { MoneyError, formatUsdt, parseUsdt, percentOf } from '../tgcloud/lib/core/money.js';
import { InsufficientFunds, LedgerError, applyLegs, transferLegs, validateLegs } from '../tgcloud/lib/core/ledger_rules.js';
import * as sr from '../tgcloud/lib/core/settings_registry.js';
import { isValidAddress, isValidTxid } from '../tgcloud/lib/core/adtypes.js';
import { esc, faDate, fullName } from '../tgcloud/lib/core/format.js';

test('digits: Persian and Arabic digits normalise', () => {
  assert.equal(normalize('۱۲۳٫۵'), '123.5');
  assert.equal(normalize('٤٥٦'), '456');
  assert.equal(parseIntStrict(' ۸۱۴۲۵۶۱۶۵ '), 814256165);
  assert.throws(() => parseIntStrict('12a'));
  assert.throws(() => parseIntStrict(''));
  assert.equal(toFaDigits('2026'), '۲۰۲۶');
});

test('money: parse', () => {
  assert.equal(parseUsdt('1'), 1_000_000);
  assert.equal(parseUsdt('0.5'), 500_000);
  assert.equal(parseUsdt('.5'), 500_000);
  assert.equal(parseUsdt('0,5'), 500_000);
  assert.equal(parseUsdt('1,000'), 1_000_000_000);
  assert.equal(parseUsdt('۱۲٫۵ تتر'), 12_500_000);
  assert.equal(parseUsdt('3 USDT'), 3_000_000);
  assert.equal(parseUsdt('0.000001'), 1);
  assert.equal(parseUsdt('-2.5', { allowNegative: true }), -2_500_000);
  assert.throws(() => parseUsdt('0.0000001'), MoneyError);
  assert.throws(() => parseUsdt('-1'), MoneyError);
  assert.throws(() => parseUsdt('0', { allowZero: false }), MoneyError);
  assert.throws(() => parseUsdt('abc'), MoneyError);
  assert.throws(() => parseUsdt('.'), MoneyError);
  assert.throws(() => parseUsdt(''), MoneyError);
  assert.throws(() => parseUsdt('1e5'), MoneyError);
  assert.throws(() => parseUsdt('Infinity'), MoneyError);
  assert.throws(() => parseUsdt('9999999999999'), MoneyError);
  assert.equal(Object.is(parseUsdt('-0', { allowNegative: true }), 0), true);
});

test('money: format', () => {
  assert.equal(formatUsdt(12_500_000), '12.50 USDT');
  assert.equal(formatUsdt(0), '0.00 USDT');
  assert.equal(formatUsdt(1), '0.000001 USDT');
  assert.equal(formatUsdt(-1_234_567_890), '-1,234.56789 USDT');
  assert.equal(formatUsdt(8_000, { withUnit: false }), '0.008');
});

test('money: percent rounds down', () => {
  assert.equal(percentOf(1_000_000, '2.5'), 25_000);
  assert.equal(percentOf(333, '10'), 33);
  assert.equal(percentOf(1_000_000, '0'), 0);
  assert.throws(() => percentOf(1, '-1'));
});

test('ledger rules', () => {
  validateLegs(transferLegs(1, 2, 5));
  assert.throws(() => validateLegs([{ accountId: 1, amount: 5 }]), LedgerError);
  assert.throws(() => validateLegs([{ accountId: 1, amount: 5 }, { accountId: 2, amount: -4 }]), LedgerError);
  assert.throws(() => validateLegs([{ accountId: 1, amount: 5 }, { accountId: 1, amount: -5 }]), LedgerError);
  assert.throws(() => validateLegs([{ accountId: 1, amount: 0.5 }, { accountId: 2, amount: -0.5 }]), LedgerError);
  assert.throws(() => transferLegs(1, 1, 5), LedgerError);
  assert.throws(() => transferLegs(1, 2, 0), LedgerError);
  assert.deepEqual(applyLegs({ 1: [10, false], 2: [0, false] }, transferLegs(1, 2, 10)), { 1: 0, 2: 10 });
  assert.throws(() => applyLegs({ 1: [10, false], 2: [0, false] }, transferLegs(1, 2, 11)), InsufficientFunds);
  assert.deepEqual(applyLegs({ 1: [0, true], 2: [0, false] }, transferLegs(1, 2, 7)), { 1: -7, 2: 7 });
});

test('settings registry: parse values', () => {
  const d = (k) => sr.getDef(k);
  assert.equal(sr.parseValue(d('network.tron.enabled'), 'خاموش'), false);
  assert.equal(sr.parseValue(d('network.tron.enabled'), 'ON'), true);
  assert.throws(() => sr.parseValue(d('network.tron.enabled'), 'maybe'), sr.SettingError);
  assert.equal(sr.parseValue(d('deposit.min.tron'), '۱۰'), 10_000_000);
  assert.equal(sr.parseValue(d('referral.percent'), '۱۲٫۵۰٪'), '12.5');
  assert.equal(sr.parseValue(d('referral.percent'), '60'), '60');
  assert.throws(() => sr.parseValue(d('referral.percent'), '101'), sr.SettingError);
  assert.deepEqual(sr.parseValue(d('recheck.hours'), '72, 24, 24'), [24, 72]);
  assert.deepEqual(sr.parseValue(d('ads.banned_categories'), 'خالی'), []);
  assert.throws(() => sr.parseValue(d('publisher.tiers'), 'خالی'), sr.SettingError);
  const tiers = ['تازه‌کار', 'معمولی'];
  assert.deepEqual(sr.parseValue(d('publisher.rate'), 'تازه‌کار=0.008، معمولی=0.01', { tiers }), { 'تازه‌کار': 8000, 'معمولی': 10000 });
  assert.throws(() => sr.parseValue(d('publisher.rate'), 'طلایی=1', { tiers }), sr.SettingError);
  assert.equal(sr.parseValue(d('bot_start.verify_method'), 'توکن'), 'token');
  assert.equal(sr.parseValue(d('support.username'), '@Alferd_NobeL'), 'Alferd_NobeL');
  assert.equal(sr.parseValue(d('support.username'), 'https://t.me/support_bot'), 'support_bot');
  assert.throws(() => sr.parseValue(d('support.username'), 'a b'), sr.SettingError);
  assert.equal(sr.parseValue(d('deposit.address.tron'), 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'), 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  assert.throws(() => sr.parseValue(d('deposit.address.bep20'), '0x123'), sr.SettingError);
});

test('settings registry: publisher bot hides advertiser-only settings', () => {
  assert.equal(sr.BY_KEY['price.per_unit'], undefined);
  assert.ok(sr.BY_KEY['publisher.rate']);
  assert.ok(sr.keysForScope(sr.ADTYPE, 'view').every((x) => x.key !== 'recheck.enabled'));
  assert.ok(sr.keysForScope(sr.ADTYPE, 'member').some((x) => x.key === 'recheck.enabled'));
});

test('settings registry: resolve order and defaults are copies', () => {
  const defn = sr.getDef('publisher.rate');
  assert.deepEqual(sr.resolve(defn, { globalValue: { a: 1 }, adtypeValue: { a: 2 }, campaignValue: { a: 3 } }), [{ a: 3 }, 'campaign']);
  assert.deepEqual(sr.resolve(defn, { globalValue: { a: 1 } }), [{ a: 1 }, 'global']);
  const [v1] = sr.resolve(sr.getDef('publisher.tiers'));
  v1.push('x');
  const [v2] = sr.resolve(sr.getDef('publisher.tiers'));
  assert.equal(v2.includes('x'), false);
  // global-only settings ignore lower layers
  assert.deepEqual(sr.resolve(sr.getDef('referral.percent'), { adtypeValue: '5' }), ['0', 'default']);
  assert.equal(sr.isUnset(sr.getDef('deposit.min.tron'), 0), true);
  assert.equal(sr.isUnset(sr.getDef('network.tron.enabled'), false), false);
});

test('addresses and txids', () => {
  assert.ok(isValidAddress('tron', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'));
  assert.ok(!isValidAddress('tron', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLS0')); // 0 is not base58
  assert.ok(isValidAddress('bep20', '0x' + 'a'.repeat(40)));
  assert.ok(isValidTxid('tron', 'f'.repeat(64)));
  assert.ok(isValidTxid('bep20', '0x' + 'f'.repeat(64)));
  assert.ok(!isValidTxid('bep20', 'f'.repeat(64)));
});

test('format helpers', () => {
  assert.equal(esc('<b>&</b>'), '&lt;b&gt;&amp;&lt;/b&gt;');
  assert.equal(fullName({ first_name: 'Ann', last_name: 'Lee' }), 'Ann Lee');
  assert.equal(fullName({}), 'بدون نام');
  // 2026-11-26 12:00 UTC is 5 Azar 1405 in Tehran
  assert.match(faDate(Date.UTC(2026, 10, 26, 12) / 1000), /آذر/);
});
