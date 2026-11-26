// Posting money movements. The only code allowed to change balances.
//
// The platform has no multi-statement transactions, so atomicity comes from SQL itself:
//   1. the transaction row is inserted first, guarded by a UNIQUE idempotency key
//      (a double-tapped confirm button can never post twice);
//   2. all legs are inserted as ledger entries by ONE `INSERT … SELECT` statement whose
//      WHERE clause checks every debited account still has enough balance. SQLite runs a
//      single statement atomically, so either every leg lands or none does;
//   3. the transaction is marked posted (or failed).
// A balance is SUM(entries), so balances can never drift from the history.

import { SYSTEM_ACCOUNTS, USER_ACCOUNT_KINDS, InsufficientFunds, LedgerError, validateLegs } from '../core/ledger_rules.js';
import { all, get, inList, parseJson, run } from './db.js';

export class DuplicateTransaction extends Error {
  constructor(tx) {
    super('این تراکنش قبلاً ثبت شده');
    this.tx = tx;
  }
}

let systemReady = false;

export async function ensureSystemAccounts() {
  if (systemReady) return;
  const values = [];
  const params = {};
  Object.entries(SYSTEM_ACCOUNTS).forEach(([code, [, allowNegative]], i) => {
    values.push(`(NULL, 'system', :c${i}, :n${i})`);
    params[`c${i}`] = code;
    params[`n${i}`] = allowNegative ? 1 : 0;
  });
  await run(
    `INSERT INTO accounts (owner_user_id, kind, code, allow_negative) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`,
    params,
  );
  systemReady = true;
}

export async function ensureUserAccounts(userId) {
  const values = USER_ACCOUNT_KINDS.map((_, i) => `(:u, :k${i}, 0)`).join(', ');
  const params = { u: userId };
  USER_ACCOUNT_KINDS.forEach((k, i) => (params[`k${i}`] = k));
  await run(`INSERT INTO accounts (owner_user_id, kind, allow_negative) VALUES ${values} ON CONFLICT DO NOTHING`, params);
}

export async function userAccountId(userId, kind) {
  let row = await get('SELECT id FROM accounts WHERE owner_user_id = :u AND kind = :k', { u: userId, k: kind });
  if (!row) {
    await ensureUserAccounts(userId);
    row = await get('SELECT id FROM accounts WHERE owner_user_id = :u AND kind = :k', { u: userId, k: kind });
  }
  if (!row) throw new LedgerError('حساب کاربر پیدا نشد');
  return row.id;
}

export async function systemAccountId(code) {
  if (!(code in SYSTEM_ACCOUNTS)) throw new LedgerError(`حساب سیستمی ناشناخته: ${code}`);
  await ensureSystemAccounts();
  let row = await get('SELECT id FROM accounts WHERE code = :c', { c: code });
  if (!row) {
    // The isolate may outlive a database reset: never trust the cached flag over the data.
    systemReady = false;
    await ensureSystemAccounts();
    row = await get('SELECT id FROM accounts WHERE code = :c', { c: code });
  }
  if (!row) throw new LedgerError('حساب سیستمی پیدا نشد');
  return row.id;
}

export async function balanceOf(accountId) {
  const row = await get('SELECT COALESCE(SUM(amount), 0) AS b FROM ledger_entries WHERE account_id = :a', { a: accountId });
  return Number(row?.b || 0);
}

export async function systemBalance(code) {
  return balanceOf(await systemAccountId(code));
}

async function findTx(idempotencyKey) {
  return get('SELECT * FROM ledger_txs WHERE idempotency_key = :k', { k: idempotencyKey });
}

/**
 * Record a balanced transaction. Returns the ledger_txs row.
 * Throws DuplicateTransaction if the key was already used, InsufficientFunds if a
 * non-negative account would go below zero.
 */
export async function post({ kind, legs, idempotencyKey, description = '', createdByUserId = null, meta = null }) {
  validateLegs(legs);
  if (!idempotencyKey) throw new LedgerError('کلید یکتای تراکنش لازم است');

  const ids = legs.map((l) => l.accountId);
  const idList = inList(ids, 'id');
  const found = await get(`SELECT count(*) AS n FROM accounts WHERE id IN (${idList.sql})`, idList.params);
  if (Number(found?.n) !== ids.length) throw new LedgerError('یکی از حساب‌ها پیدا نشد');

  // 1. Claim the idempotency key.
  const inserted = await run(
    `INSERT INTO ledger_txs (kind, idempotency_key, status, description, created_by_user_id, meta)
     VALUES (:kind, :key, 'pending', :desc, :by, :meta)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    { kind, key: idempotencyKey, desc: description, by: createdByUserId, meta: JSON.stringify({ ...(meta || {}), legs }) },
  );
  let txId = inserted.rows?.[0]?.id;
  if (txId == null) {
    const existing = await findTx(idempotencyKey);
    const entries = await get('SELECT count(*) AS n FROM ledger_entries WHERE tx_id = :t', { t: existing?.id ?? -1 });
    if (!existing || existing.status !== 'pending' || Number(entries?.n) > 0) {
      if (existing && existing.status === 'pending' && Number(entries?.n) > 0) {
        await run(`UPDATE ledger_txs SET status = 'posted' WHERE id = :t`, { t: existing.id });
      }
      throw new DuplicateTransaction(existing);
    }
    txId = existing.id; // a previous attempt stopped between steps 1 and 2: finish it
  }

  // 2. Insert every leg in one guarded statement.
  const values = [];
  const params = { tx: txId };
  legs.forEach((leg, i) => {
    values.push(`(:a${i}, :m${i})`);
    params[`a${i}`] = leg.accountId;
    params[`m${i}`] = leg.amount;
  });
  const res = await run(
    `WITH legs(account_id, amount) AS (VALUES ${values.join(', ')})
     INSERT INTO ledger_entries (tx_id, account_id, amount)
     SELECT :tx, l.account_id, l.amount FROM legs l
     WHERE NOT EXISTS (
       SELECT 1 FROM legs d JOIN accounts a ON a.id = d.account_id
       WHERE d.amount < 0 AND a.allow_negative = 0
         AND (SELECT COALESCE(SUM(e.amount), 0) FROM ledger_entries e WHERE e.account_id = d.account_id) + d.amount < 0
     )
     RETURNING account_id`,
    params,
  );

  // 3. Mark the outcome.
  if ((res.rows?.length ?? res.rowsAffected) !== legs.length) {
    await run(`UPDATE ledger_txs SET status = 'failed' WHERE id = :t`, { t: txId });
    throw new InsufficientFunds();
  }
  await run(`UPDATE ledger_txs SET status = 'posted' WHERE id = :t`, { t: txId });
  return { ...(await get('SELECT * FROM ledger_txs WHERE id = :t', { t: txId })), meta: undefined };
}

/** Latest posted transactions touching a user's accounts: [{ tx, amount, accountKind }]. */
export async function history(userId, { limit = 10, offset = 0 } = {}) {
  const rows = await all(
    `SELECT t.id, t.kind, t.description, t.created_at, t.meta, e.amount, a.kind AS account_kind
     FROM ledger_entries e
     JOIN accounts a ON a.id = e.account_id
     JOIN ledger_txs t ON t.id = e.tx_id
     WHERE a.owner_user_id = :u AND t.status = 'posted'
     ORDER BY t.id DESC, e.id DESC
     LIMIT :lim OFFSET :off`,
    { u: userId, lim: limit, off: offset },
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount), meta: parseJson(r.meta, {}) }));
}

export async function historyCount(userId) {
  const row = await get(
    `SELECT count(*) AS n FROM ledger_entries e
     JOIN accounts a ON a.id = e.account_id
     JOIN ledger_txs t ON t.id = e.tx_id
     WHERE a.owner_user_id = :u AND t.status = 'posted'`,
    { u: userId },
  );
  return Number(row?.n || 0);
}
