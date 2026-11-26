import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import * as mockDb from './sdk-mock/db.mjs';
import * as schema from '../tgcloud/schema.js';
import * as ledger from '../tgcloud/lib/services/ledger.js';
import * as wallet from '../tgcloud/lib/services/wallet.js';
import * as users from '../tgcloud/lib/services/users.js';
import * as admins from '../tgcloud/lib/services/admins.js';
import * as settings from '../tgcloud/lib/services/settings.js';
import * as payments from '../tgcloud/lib/services/payments.js';
import * as sessions from '../tgcloud/lib/services/sessions.js';
import * as stats from '../tgcloud/lib/services/stats.js';
import * as broadcasts from '../tgcloud/lib/services/broadcasts.js';
import { claimUpdate } from '../tgcloud/lib/services/updates.js';
import { InsufficientFunds } from '../tgcloud/lib/core/ledger_rules.js';
import { SettingError } from '../tgcloud/lib/core/settings_registry.js';

const OWNER = 814256165;

async function mkUser(id, extra = {}) {
  const [u] = await users.upsertUser({ id, first_name: `User${id}`, username: `user${id}`, ...extra });
  return u;
}

async function credit(user, amount, key) {
  return wallet.adminAdjust({ adminTgId: OWNER, user, amount, reason: 'test credit', idempotencyKey: key });
}

beforeEach(() => {
  mockDb.__reset(schema);
});

test('users: register stores id, name and username; updates them later', async () => {
  const [u, isNew] = await users.upsertUser({ id: 900000001, first_name: 'Ali', last_name: 'R', username: 'ali_r' });
  assert.equal(isNew, true);
  assert.equal(u.tg_id, 900000001);
  assert.equal(u.first_name, 'Ali');
  assert.equal(u.last_name, 'R');
  assert.equal(u.username, 'ali_r');
  const [u2, isNew2] = await users.upsertUser({ id: 900000001, first_name: 'Ali2', username: 'ali_new' });
  assert.equal(isNew2, false);
  assert.equal(u2.first_name, 'Ali2');
  assert.equal(u2.username, 'ali_new');
  const stored = await users.getByTgId(900000001);
  assert.equal(stored.username, 'ali_new');
  assert.equal(stored.last_name, '');
  assert.equal((await users.findUser('@ALI_NEW')).tg_id, 900000001);
  assert.equal((await users.findUser('۹۰۰۰۰۰۰۰۱')).tg_id, 900000001);
  assert.equal((await users.searchUsers('Ali')).length, 1);
  assert.deepEqual(await wallet.balances(u.id), { main: 0, pending: 0, locked: 0 });
});

test('users: referrer attaches once and never to self', async () => {
  const a = await mkUser(1001);
  const b = await mkUser(1002);
  assert.equal(await users.setReferrer(b, 1002), false);
  assert.equal(await users.setReferrer(b, 1001), true);
  assert.equal(await users.setReferrer(b, 1001), false);
  assert.equal(await users.countReferrals(a), 1);
  assert.equal(await users.setReferrer(await mkUser(1003), 424242), false);
});

test('ledger: transfer moves money and balance = sum of entries', async () => {
  const a = await mkUser(2001);
  const b = await mkUser(2002);
  await credit(a, 10_000_000, 'c1');
  await wallet.transfer(a, b, 3_500_000, 't1');
  assert.equal((await wallet.balances(a.id)).main, 6_500_000);
  assert.equal((await wallet.balances(b.id)).main, 3_500_000);
  assert.equal(await ledger.systemBalance('platform:adjustments'), -10_000_000);
});

test('ledger: insufficient funds changes nothing and marks the tx failed', async () => {
  const a = await mkUser(2101);
  const b = await mkUser(2102);
  await credit(a, 1_000_000, 'c1');
  await assert.rejects(wallet.transfer(a, b, 1_000_001, 't-over'), InsufficientFunds);
  assert.equal((await wallet.balances(a.id)).main, 1_000_000);
  assert.equal((await wallet.balances(b.id)).main, 0);
  const tx = await mockDb.get(`SELECT status FROM ledger_txs WHERE idempotency_key = 't-over'`);
  assert.equal(tx.status, 'failed');
  // exact balance is allowed
  await wallet.transfer(a, b, 1_000_000, 't-exact');
  assert.equal((await wallet.balances(a.id)).main, 0);
});

test('ledger: a double-tapped confirm posts once', async () => {
  const a = await mkUser(2201);
  const b = await mkUser(2202);
  await credit(a, 5_000_000, 'c1');
  await wallet.transfer(a, b, 1_000_000, 'same-key');
  await assert.rejects(wallet.transfer(a, b, 1_000_000, 'same-key'), ledger.DuplicateTransaction);
  assert.equal((await wallet.balances(b.id)).main, 1_000_000);
  // a failed key can't be replayed into a success either
  await assert.rejects(wallet.transfer(a, b, 99_000_000, 'fail-key'), InsufficientFunds);
  await credit(a, 100_000_000, 'c2');
  await assert.rejects(wallet.transfer(a, b, 99_000_000, 'fail-key'), ledger.DuplicateTransaction);
});

test('ledger: concurrent spends of the same balance cannot overdraw', async () => {
  const a = await mkUser(2301);
  const b = await mkUser(2302);
  const c = await mkUser(2303);
  await credit(a, 1_000_000, 'c1');
  const results = await Promise.allSettled([
    wallet.transfer(a, b, 700_000, 'race-1'),
    wallet.transfer(a, c, 700_000, 'race-2'),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await wallet.balances(a.id)).main, 300_000);
});

test('ledger: recovers a tx that stopped after claiming its key', async () => {
  const a = await mkUser(2401);
  const b = await mkUser(2402);
  await credit(a, 2_000_000, 'c1');
  await mockDb.run(`INSERT INTO ledger_txs (kind, idempotency_key, status) VALUES ('transfer', 'stuck', 'pending')`);
  await wallet.transfer(a, b, 500_000, 'stuck');
  assert.equal((await wallet.balances(b.id)).main, 500_000);
  const tx = await mockDb.get(`SELECT status FROM ledger_txs WHERE idempotency_key = 'stuck'`);
  assert.equal(tx.status, 'posted');
});

test('wallet: charity and history', async () => {
  const a = await mkUser(2501);
  await credit(a, 3_000_000, 'c1');
  await wallet.donate(a, 1_000_000, 'd1');
  assert.equal(await ledger.systemBalance('platform:charity'), 1_000_000);
  const h = await ledger.history(a.id, { limit: 10 });
  assert.deepEqual(h.map((r) => [r.kind, r.amount]), [['charity', -1_000_000], ['admin_adjust', 3_000_000]]);
  assert.equal(await ledger.historyCount(a.id), 2);
  // negative admin adjustment beyond balance fails
  await assert.rejects(wallet.adminAdjust({ adminTgId: OWNER, user: a, amount: -5_000_000, reason: 'x', idempotencyKey: 'neg' }), InsufficientFunds);
});

test('admins: owner fixed, others added and removed with names', async () => {
  assert.equal(await admins.isAdmin(OWNER), true);
  assert.equal(await admins.isAdmin(3001), false);
  await mkUser(3001, { first_name: 'Sara', username: 'sara_admin' });
  assert.equal(await admins.addAdmin(3001, { first_name: 'Old' }, OWNER), true);
  assert.equal(await admins.addAdmin(3001, {}, OWNER), false);
  assert.equal(await admins.addAdmin(OWNER, {}, OWNER), false);
  assert.equal(await admins.isAdmin(3001), true);
  const list = await admins.listAdmins();
  assert.equal(list[0].tg_id, OWNER);
  assert.equal(list[0].is_owner, true);
  assert.equal(list[1].first_name, 'Sara'); // fresh name from users table, not the snapshot
  assert.equal(list[1].username, 'sara_admin');
  await admins.addAdmin(3002, { first_name: 'NotStarted', username: 'ns' }, OWNER);
  assert.equal((await admins.getAdmin(3002)).first_name, 'NotStarted');
  assert.deepEqual(await admins.adminIds(), [OWNER, 3001, 3002]);
  assert.equal(await admins.removeAdmin(OWNER, OWNER), false);
  assert.equal(await admins.removeAdmin(3001, OWNER), true);
  assert.equal(await admins.isAdmin(3001), false);
});

test('settings: layers, validation and audit', async () => {
  await settings.setValue({ scope: 'global', scopeId: null, key: 'withdraw.min.tron', raw: '5', actorTgId: OWNER });
  assert.equal(await settings.getSetting('withdraw.min.tron'), 5_000_000);
  await settings.setValue({ scope: 'adtype', scopeId: 'member', key: 'publisher.rate', raw: 'تازه‌کار=0.008', actorTgId: OWNER });
  assert.deepEqual(await settings.getSetting('publisher.rate', { adType: 'member' }), { 'تازه‌کار': 8000 });
  assert.deepEqual(await settings.getSetting('publisher.rate', { adType: 'view' }), {});
  await assert.rejects(settings.setValue({ scope: 'adtype', scopeId: 'member', key: 'publisher.rate', raw: 'طلایی=1', actorTgId: OWNER }), SettingError);
  await assert.rejects(settings.setValue({ scope: 'adtype', scopeId: 'view', key: 'recheck.enabled', raw: 'روشن', actorTgId: OWNER }), SettingError);
  await assert.rejects(settings.setValue({ scope: 'adtype', scopeId: 'member', key: 'referral.percent', raw: '5', actorTgId: OWNER }), SettingError);
  await assert.rejects(settings.setValue({ scope: 'adtype', scopeId: 'nope', key: 'speed.per_day', raw: '5', actorTgId: OWNER }), SettingError);
  const eff = await settings.effectiveAll('adtype', { adType: 'member' });
  const rate = eff.find((e) => e.defn.key === 'publisher.rate');
  assert.equal(rate.ownValueSet, true);
  assert.equal(rate.unset, false);
  await settings.clearValue({ scope: 'adtype', scopeId: 'member', key: 'publisher.rate', actorTgId: OWNER });
  assert.deepEqual(await settings.getSetting('publisher.rate', { adType: 'member' }), {});
  const logs = await mockDb.all('SELECT action FROM audit_log ORDER BY id');
  assert.deepEqual(logs.map((l) => l.action), ['setting_set', 'setting_set', 'setting_clear']);
  const g = await settings.getGlobals(['withdraw.min.tron', 'withdraw.fee.tron', 'support.username']);
  assert.deepEqual(g, { 'withdraw.min.tron': 5_000_000, 'withdraw.fee.tron': 0, 'support.username': '' });
});

test('payments: withdraw hold → approve settles with fee', async () => {
  const a = await mkUser(4001);
  await credit(a, 20_000_000, 'c1');
  const req = await payments.createWithdraw(a, { network: 'tron', amount: 10_000_000, fee: 1_000_000, address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' });
  assert.deepEqual(await wallet.balances(a.id), { main: 10_000_000, pending: 0, locked: 10_000_000 });
  await payments.approveWithdraw(req.id, OWNER);
  assert.deepEqual(await wallet.balances(a.id), { main: 10_000_000, pending: 0, locked: 0 });
  assert.equal(await ledger.systemBalance('platform:revenue'), 1_000_000);
  assert.equal(await ledger.systemBalance('external:tron'), 9_000_000);
  await assert.rejects(payments.approveWithdraw(req.id, OWNER), payments.PaymentError);
  await assert.rejects(payments.rejectWithdraw(req.id, OWNER), payments.PaymentError);
});

test('payments: withdraw reject refunds; overdraw is refused and leaves no request', async () => {
  const a = await mkUser(4101);
  await credit(a, 5_000_000, 'c1');
  await assert.rejects(payments.createWithdraw(a, { network: 'bep20', amount: 6_000_000, fee: 0, address: '0x' + 'a'.repeat(40) }), InsufficientFunds);
  assert.equal(await payments.countPending(), 0);
  await assert.rejects(payments.createWithdraw(a, { network: 'bep20', amount: 1_000_000, fee: 1_000_000, address: 'x' }), payments.PaymentError);
  const req = await payments.createWithdraw(a, { network: 'bep20', amount: 5_000_000, fee: 0, address: '0x' + 'a'.repeat(40) });
  assert.equal((await wallet.balances(a.id)).main, 0);
  await payments.rejectWithdraw(req.id, OWNER, 'wrong address');
  assert.deepEqual(await wallet.balances(a.id), { main: 5_000_000, pending: 0, locked: 0 });
  assert.equal((await payments.getRequest(req.id)).status, 'rejected');
});

test('payments: deposit approve credits once; txid reuse blocked', async () => {
  const a = await mkUser(4201);
  const txid = 'ab'.repeat(32);
  const req = await payments.createDeposit(a, { network: 'tron', amount: 7_000_000, txid });
  await assert.rejects(payments.createDeposit(a, { network: 'tron', amount: 7_000_000, txid: txid.toUpperCase() }), payments.PaymentError);
  await payments.approveDeposit(req.id, OWNER);
  await assert.rejects(payments.approveDeposit(req.id, 3001), payments.PaymentError);
  assert.equal((await wallet.balances(a.id)).main, 7_000_000);
  const r2 = await payments.createDeposit(a, { network: 'tron', amount: 1_000_000, txid: 'cd'.repeat(32) });
  await payments.rejectDeposit(r2.id, OWNER, 'not found');
  assert.equal((await wallet.balances(a.id)).main, 7_000_000);
  // a rejected txid may be submitted again
  await payments.createDeposit(a, { network: 'tron', amount: 1_000_000, txid: 'cd'.repeat(32) });
});

test('payments: max pending requests per user', async () => {
  const a = await mkUser(4301);
  for (let i = 0; i < 3; i++) await payments.createDeposit(a, { network: 'tron', amount: 1, txid: String(i).repeat(64) });
  await assert.rejects(payments.createDeposit(a, { network: 'tron', amount: 1, txid: '9'.repeat(64) }), payments.PaymentError);
});

test('sessions: set, read, clear', async () => {
  assert.deepEqual(await sessions.getSession(1), { state: null, data: {} });
  await sessions.setSession(1, 'transfer:amount', { to: 5 });
  assert.deepEqual(await sessions.getSession(1), { state: 'transfer:amount', data: { to: 5 } });
  await sessions.clearSession(1);
  assert.equal((await sessions.getSession(1)).state, null);
  await sessions.setSession(1, 'x', {});
  await mockDb.run('UPDATE sessions SET updated_at = 0');
  assert.equal((await sessions.getSession(1)).expired, true);
});

test('updates: duplicate delivery is skipped', async () => {
  assert.equal(await claimUpdate(77), true);
  assert.equal(await claimUpdate(77), false);
  assert.equal(await claimUpdate(undefined), true);
});

test('stats and broadcasts', async () => {
  const a = await mkUser(5001);
  await mkUser(5002);
  const c = await mkUser(5003);
  await users.setBanned(c.id, true);
  await credit(a, 1_000_000, 'c1');
  const s = await stats.overview();
  assert.equal(s.users, 3);
  assert.equal(s.banned, 1);
  assert.equal(s.main, 1_000_000);
  const b = await broadcasts.createBroadcast(OWNER, OWNER, 10);
  assert.equal(b.total, 2);
  const sentTo = [];
  const done = await broadcasts.runBatch(b.id, async (id) => {
    sentTo.push(id);
    return id !== 5002;
  });
  assert.deepEqual(sentTo, [5001, 5002]);
  assert.equal(done.status, 'done');
  assert.equal(done.sent, 1);
  assert.equal(done.failed, 1);
});
