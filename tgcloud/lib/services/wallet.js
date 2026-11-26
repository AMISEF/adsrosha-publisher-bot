// Wallet operations built on the ledger: balances, transfers, charity, admin adjustments.

import { USER_LOCKED, USER_MAIN, USER_PENDING, transferLegs } from '../core/ledger_rules.js';
import { audit } from './audit.js';
import { all } from './db.js';
import * as ledger from './ledger.js';

export async function balances(userId) {
  const rows = await all(
    `SELECT a.kind, COALESCE(SUM(e.amount), 0) AS b
     FROM accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
     WHERE a.owner_user_id = :u GROUP BY a.kind`,
    { u: userId },
  );
  const out = { [USER_MAIN]: 0, [USER_PENDING]: 0, [USER_LOCKED]: 0 };
  for (const r of rows) out[r.kind] = Number(r.b);
  return out;
}

export async function transfer(sender, recipient, amount, idempotencyKey) {
  const src = await ledger.userAccountId(sender.id, USER_MAIN);
  const dst = await ledger.userAccountId(recipient.id, USER_MAIN);
  return ledger.post({
    kind: 'transfer',
    legs: transferLegs(src, dst, amount),
    idempotencyKey,
    description: `انتقال از ${sender.tg_id} به ${recipient.tg_id}`,
    createdByUserId: sender.id,
    meta: { from: sender.tg_id, to: recipient.tg_id },
  });
}

export async function donate(user, amount, idempotencyKey) {
  const src = await ledger.userAccountId(user.id, USER_MAIN);
  const charity = await ledger.systemAccountId('platform:charity');
  return ledger.post({
    kind: 'charity',
    legs: transferLegs(src, charity, amount),
    idempotencyKey,
    description: `خیریه از ${user.tg_id}`,
    createdByUserId: user.id,
  });
}

/** Positive amount credits the user, negative debits. Always logged with a reason. */
export async function adminAdjust({ adminTgId, user, amount, reason, idempotencyKey }) {
  const target = await ledger.userAccountId(user.id, USER_MAIN);
  const adjustments = await ledger.systemAccountId('platform:adjustments');
  const legs = amount > 0 ? transferLegs(adjustments, target, amount) : transferLegs(target, adjustments, -amount);
  const tx = await ledger.post({
    kind: 'admin_adjust',
    legs,
    idempotencyKey,
    description: reason,
    meta: { admin_tg_id: adminTgId },
  });
  await audit(adminTgId, 'balance_adjust', `user:${user.tg_id}`, null, { amount, tx_id: tx.id }, reason);
  return tx;
}
