// Deposit and withdrawal requests. Users submit; an admin checks the blockchain and decides.
//
// Withdraw: request → amount moves main → locked (held). Approve → locked → external (+fee →
// revenue). Reject → locked → main. Deposit: request with TXID → approve → external → main.
// Each decision first claims the row (status pending → approved/rejected in one UPDATE), so two
// admins pressing at once cannot both act; ledger idempotency keys make retries safe.

import { USER_LOCKED, USER_MAIN, LedgerError } from '../core/ledger_rules.js';
import { nowUnix } from '../core/format.js';
import { audit } from './audit.js';
import { all, get, run } from './db.js';
import * as ledger from './ledger.js';

export const MAX_PENDING_PER_USER = 3;

export class PaymentError extends Error {}

export async function getRequest(id) {
  return get('SELECT * FROM payment_requests WHERE id = :id', { id });
}

export async function pendingCount(userId, kind) {
  const row = await get(`SELECT count(*) AS n FROM payment_requests WHERE user_id = :u AND kind = :k AND status = 'pending'`, { u: userId, k: kind });
  return Number(row?.n || 0);
}

export async function listPending({ limit = 8, offset = 0 } = {}) {
  return all(
    `SELECT r.*, u.first_name, u.last_name, u.username FROM payment_requests r
     LEFT JOIN users u ON u.id = r.user_id
     WHERE r.status = 'pending' ORDER BY r.id LIMIT :lim OFFSET :off`,
    { lim: limit, off: offset },
  );
}

export async function countPending() {
  const row = await get(`SELECT count(*) AS n FROM payment_requests WHERE status = 'pending'`);
  return Number(row?.n || 0);
}

export async function userRequests(userId, limit = 5) {
  return all('SELECT * FROM payment_requests WHERE user_id = :u ORDER BY id DESC LIMIT :lim', { u: userId, lim: limit });
}

export async function txidUsed(network, txid) {
  const row = await get(
    `SELECT id FROM payment_requests WHERE network = :n AND lower(txid) = lower(:t) AND status != 'rejected'`,
    { n: network, t: txid },
  );
  return Boolean(row);
}

// ---------------------------------------------------------------- withdraw

export async function createWithdraw(user, { network, amount, fee, address }) {
  if (amount <= fee) throw new PaymentError('مبلغ برداشت باید بیشتر از کارمزد باشد');
  if ((await pendingCount(user.id, 'withdraw')) >= MAX_PENDING_PER_USER) {
    throw new PaymentError(`حداکثر ${MAX_PENDING_PER_USER} درخواست برداشت در انتظار مجاز است`);
  }
  const ins = await run(
    `INSERT INTO payment_requests (user_id, tg_id, kind, network, amount, fee, address)
     VALUES (:u, :t, 'withdraw', :n, :a, :f, :addr) RETURNING id`,
    { u: user.id, t: user.tg_id, n: network, a: amount, f: fee, addr: address },
  );
  const id = ins.rows[0].id;
  try {
    const main = await ledger.userAccountId(user.id, USER_MAIN);
    const locked = await ledger.userAccountId(user.id, USER_LOCKED);
    const tx = await ledger.post({
      kind: 'withdraw_hold',
      legs: [
        { accountId: main, amount: -amount },
        { accountId: locked, amount },
      ],
      idempotencyKey: `wd-hold:${id}`,
      description: `رزرو برداشت #${id}`,
      createdByUserId: user.id,
      meta: { request_id: id },
    });
    await run('UPDATE payment_requests SET hold_tx_id = :tx WHERE id = :id', { tx: tx.id, id });
  } catch (e) {
    await run('DELETE FROM payment_requests WHERE id = :id AND hold_tx_id IS NULL', { id });
    throw e;
  }
  return getRequest(id);
}

async function claim(id, kind, status, adminTgId, note = '') {
  const res = await run(
    `UPDATE payment_requests SET status = :s, decided_by = :a, decided_at = :now, note = :note
     WHERE id = :id AND kind = :k AND status = 'pending' RETURNING *`,
    { s: status, a: adminTgId, now: nowUnix(), note, id, k: kind },
  );
  if (res.rows?.length) return res.rows[0];
  const row = await getRequest(id);
  if (!row || row.kind !== kind) throw new PaymentError('درخواست پیدا نشد');
  // Already decided the same way but settlement did not finish: finish it (idempotent).
  if (row.status === status && row.settle_tx_id == null) return row;
  throw new PaymentError('این درخواست قبلاً بررسی شده است');
}

/** The admin sent the money on-chain: txid is the payout transaction hash, shown to the user. */
export async function approveWithdraw(id, adminTgId, txid = null) {
  const req = await claim(id, 'withdraw', 'approved', adminTgId);
  if (txid) await run('UPDATE payment_requests SET txid = :t WHERE id = :id AND txid IS NULL', { t: String(txid).trim(), id });
  if (req.hold_tx_id == null) throw new LedgerError('مبلغ این درخواست رزرو نشده است');
  const locked = await ledger.userAccountId(req.user_id, USER_LOCKED);
  const external = await ledger.systemAccountId(`external:${req.network}`);
  const net = Number(req.amount) - Number(req.fee);
  const legs = [
    { accountId: locked, amount: -Number(req.amount) },
    { accountId: external, amount: net },
  ];
  if (Number(req.fee) > 0) legs.push({ accountId: await ledger.systemAccountId('platform:revenue'), amount: Number(req.fee) });
  let tx;
  try {
    tx = await ledger.post({ kind: 'withdraw', legs, idempotencyKey: `wd-settle:${id}`, description: `برداشت #${id}`, meta: { request_id: id, admin_tg_id: adminTgId } });
  } catch (e) {
    if (!(e instanceof ledger.DuplicateTransaction)) throw e;
    tx = e.tx;
  }
  await run('UPDATE payment_requests SET settle_tx_id = :tx WHERE id = :id', { tx: tx.id, id });
  await audit(adminTgId, 'withdraw_approve', `request:${id}`, null, { amount: req.amount, fee: req.fee, txid: txid || null });
  return getRequest(id);
}

export async function rejectWithdraw(id, adminTgId, note = '') {
  const req = await claim(id, 'withdraw', 'rejected', adminTgId, note);
  let tx = null;
  if (req.hold_tx_id != null) {
    const locked = await ledger.userAccountId(req.user_id, USER_LOCKED);
    const main = await ledger.userAccountId(req.user_id, USER_MAIN);
    try {
      tx = await ledger.post({
        kind: 'withdraw_refund',
        legs: [
          { accountId: locked, amount: -Number(req.amount) },
          { accountId: main, amount: Number(req.amount) },
        ],
        idempotencyKey: `wd-refund:${id}`,
        description: `بازگشت برداشت رد شده #${id}`,
        meta: { request_id: id, admin_tg_id: adminTgId },
      });
    } catch (e) {
      if (!(e instanceof ledger.DuplicateTransaction)) throw e;
      tx = e.tx;
    }
  }
  await run('UPDATE payment_requests SET settle_tx_id = :tx WHERE id = :id', { tx: tx ? tx.id : 0, id });
  await audit(adminTgId, 'withdraw_reject', `request:${id}`, null, null, note);
  return getRequest(id);
}

// ---------------------------------------------------------------- deposit

export async function createDeposit(user, { network, amount, txid }) {
  if ((await pendingCount(user.id, 'deposit')) >= MAX_PENDING_PER_USER) {
    throw new PaymentError(`حداکثر ${MAX_PENDING_PER_USER} درخواست واریز در انتظار مجاز است`);
  }
  if (await txidUsed(network, txid)) throw new PaymentError('این شناسه تراکنش (TXID) قبلاً ثبت شده است');
  const ins = await run(
    `INSERT INTO payment_requests (user_id, tg_id, kind, network, amount, txid)
     VALUES (:u, :t, 'deposit', :n, :a, :tx) RETURNING id`,
    { u: user.id, t: user.tg_id, n: network, a: amount, tx: txid },
  );
  return getRequest(ins.rows[0].id);
}

export async function approveDeposit(id, adminTgId) {
  const req = await claim(id, 'deposit', 'approved', adminTgId);
  const external = await ledger.systemAccountId(`external:${req.network}`);
  const main = await ledger.userAccountId(req.user_id, USER_MAIN);
  let tx;
  try {
    tx = await ledger.post({
      kind: 'deposit',
      legs: [
        { accountId: external, amount: -Number(req.amount) },
        { accountId: main, amount: Number(req.amount) },
      ],
      idempotencyKey: `dep:${id}`,
      description: `واریز #${id}`,
      meta: { request_id: id, admin_tg_id: adminTgId, txid: req.txid },
    });
  } catch (e) {
    if (!(e instanceof ledger.DuplicateTransaction)) throw e;
    tx = e.tx;
  }
  await run('UPDATE payment_requests SET settle_tx_id = :tx WHERE id = :id', { tx: tx.id, id });
  await audit(adminTgId, 'deposit_approve', `request:${id}`, null, { amount: req.amount, txid: req.txid });
  return getRequest(id);
}

export async function rejectDeposit(id, adminTgId, note = '') {
  await claim(id, 'deposit', 'rejected', adminTgId, note);
  await run('UPDATE payment_requests SET settle_tx_id = 0 WHERE id = :id', { id });
  await audit(adminTgId, 'deposit_reject', `request:${id}`, null, null, note);
  return getRequest(id);
}
