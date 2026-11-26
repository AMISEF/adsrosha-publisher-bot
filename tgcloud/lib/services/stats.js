// Numbers for the admin dashboard.

import { nowUnix } from '../core/format.js';
import { all, get } from './db.js';

export async function overview() {
  const now = nowUnix();
  const users = await get(
    `SELECT count(*) AS total,
            COALESCE(SUM(is_banned), 0) AS banned,
            COALESCE(SUM(CASE WHEN created_at >= :d1 THEN 1 ELSE 0 END), 0) AS new_today,
            COALESCE(SUM(CASE WHEN created_at >= :d7 THEN 1 ELSE 0 END), 0) AS new_week,
            COALESCE(SUM(CASE WHEN last_seen_at >= :d1 THEN 1 ELSE 0 END), 0) AS active_day
     FROM users`,
    { d1: now - 86400, d7: now - 7 * 86400 },
  );
  const rows = await all(
    `SELECT CASE WHEN a.owner_user_id IS NULL THEN a.code ELSE a.kind END AS k, COALESCE(SUM(e.amount), 0) AS b
     FROM accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id
     GROUP BY k`,
  );
  const bal = Object.fromEntries(rows.map((r) => [r.k, Number(r.b)]));
  const pending = await get(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'deposit' THEN 1 ELSE 0 END), 0) AS dep,
            COALESCE(SUM(CASE WHEN kind = 'withdraw' THEN 1 ELSE 0 END), 0) AS wd
     FROM payment_requests WHERE status = 'pending'`,
  );
  const tx = await get(`SELECT count(*) AS n FROM ledger_txs WHERE status = 'posted'`);
  return {
    users: Number(users?.total || 0),
    banned: Number(users?.banned || 0),
    newToday: Number(users?.new_today || 0),
    newWeek: Number(users?.new_week || 0),
    activeDay: Number(users?.active_day || 0),
    main: bal.main || 0,
    pending: bal.pending || 0,
    locked: bal.locked || 0,
    revenue: bal['platform:revenue'] || 0,
    charity: bal['platform:charity'] || 0,
    pendingDeposits: Number(pending?.dep || 0),
    pendingWithdrawals: Number(pending?.wd || 0),
    transactions: Number(tx?.n || 0),
  };
}
