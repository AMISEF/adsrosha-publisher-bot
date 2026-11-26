// Database schema. Deploying this file registers it; `npx tgcloud migrate` applies it.
// No foreign keys on this platform: *_id columns are logical links enforced in lib/services.
// Timestamps are unix seconds (INTEGER). JSON columns are TEXT, encoded/decoded in code.

import { table, integer, text, boolean, json, index, uniqueIndex, sql } from 'sdk/db';

export const users = table('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tgId: integer('tg_id').notNull().unique(),
  username: text('username'),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  languageCode: text('language_code'),
  referrerId: integer('referrer_id'),
  isBanned: boolean('is_banned').notNull().default(false),
  publisherTier: text('publisher_tier'),
  notify: boolean('notify').notNull().default(true),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  lastSeenAt: integer('last_seen_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  referrerIdx: index('idx_users_referrer').on(t.referrerId),
  usernameIdx: index('idx_users_username').on(sql`lower(${t.username})`),
  createdIdx: index('idx_users_created').on(t.createdAt),
}));

// Bot admins besides the owner (the owner is fixed in lib/config.js).
export const admins = table('admins', {
  tgId: integer('tg_id').primaryKey(),
  username: text('username'),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  addedBy: integer('added_by').notNull(),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
});

// Balance holders. User accounts: main / pending / locked. System accounts have a code.
export const accounts = table('accounts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ownerUserId: integer('owner_user_id'),
  kind: text('kind').notNull(),
  code: text('code').unique(),
  allowNegative: boolean('allow_negative').notNull().default(false),
  currency: text('currency').notNull().default('USDT'),
}, (t) => ({
  ownerKind: uniqueIndex('uq_accounts_owner_kind').on(t.ownerUserId, t.kind),
}));

export const ledgerTxs = table('ledger_txs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  kind: text('kind').notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  status: text('status').notNull().default('pending'), // pending | posted | failed
  description: text('description').notNull().default(''),
  createdByUserId: integer('created_by_user_id'),
  meta: json('meta'),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  kindIdx: index('idx_ledger_txs_kind').on(t.kind),
  createdIdx: index('idx_ledger_txs_created').on(t.createdAt),
}));

// A balance is SUM(amount) of an account's entries; entries are only ever inserted.
export const ledgerEntries = table('ledger_entries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  txId: integer('tx_id').notNull(),
  accountId: integer('account_id').notNull(),
  amount: integer('amount').notNull(),
}, (t) => ({
  txAccount: uniqueIndex('uq_ledger_entries_tx_account').on(t.txId, t.accountId),
  accountIdx: index('idx_ledger_entries_account').on(t.accountId, t.amount),
}));

// An override for one setting at one scope (global / an ad type / a campaign).
export const settingValues = table('setting_values', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  scope: text('scope').notNull(),
  scopeId: text('scope_id').notNull().default(''),
  key: text('key').notNull(),
  value: json('value'),
  updatedBy: integer('updated_by'),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  scopeKey: uniqueIndex('uq_setting_scope_key').on(t.scope, t.scopeId, t.key),
}));

// Skeleton for the ad-delivery phase. Exists now so settings can be overridden per campaign.
export const campaigns = table('campaigns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  advertiserUserId: integer('advertiser_user_id').notNull(),
  adType: text('ad_type').notNull(),
  status: text('status').notNull().default('draft'),
  title: text('title').notNull().default(''),
  target: text('target').notNull().default(''),
  quantity: integer('quantity').notNull().default(0),
  budget: integer('budget').notNull().default(0), // micro-USDT
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusType: index('idx_campaigns_status_type').on(t.status, t.adType),
}));

// Deposit and withdrawal requests, reviewed by an admin.
export const paymentRequests = table('payment_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  tgId: integer('tg_id').notNull(),
  kind: text('kind').notNull(), // deposit | withdraw
  network: text('network').notNull(), // tron | bep20
  amount: integer('amount').notNull(), // micro-USDT requested
  fee: integer('fee').notNull().default(0),
  address: text('address'),
  txid: text('txid'),
  status: text('status').notNull().default('pending'), // pending | approved | rejected
  holdTxId: integer('hold_tx_id'),
  settleTxId: integer('settle_tx_id'),
  decidedBy: integer('decided_by'),
  decidedAt: integer('decided_at'),
  note: text('note').notNull().default(''),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('idx_payment_requests_status').on(t.status, t.id),
  userIdx: index('idx_payment_requests_user').on(t.userId, t.id),
  txidIdx: index('idx_payment_requests_txid').on(t.network, t.txid),
}));

// Who changed what, when, from what to what.
export const auditLog = table('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actorTgId: integer('actor_tg_id').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull().default(''),
  before: json('before'),
  after: json('after'),
  reason: text('reason').notNull().default(''),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('idx_audit_log_created').on(t.createdAt),
}));

// Conversation state (the multi-step forms), one row per user.
export const sessions = table('sessions', {
  tgId: integer('tg_id').primaryKey(),
  state: text('state'),
  data: json('data'),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
});

// Telegram may deliver an update twice; the first insert wins.
export const processedUpdates = table('processed_updates', {
  updateId: integer('update_id').primaryKey(),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  createdIdx: index('idx_processed_updates_created').on(t.createdAt),
}));

// Admin broadcasts, sent in batches (each batch is one invocation).
export const broadcasts = table('broadcasts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  adminTgId: integer('admin_tg_id').notNull(),
  fromChatId: integer('from_chat_id').notNull(),
  messageId: integer('message_id').notNull(),
  cursor: integer('cursor').notNull().default(0), // last users.id handled
  total: integer('total').notNull().default(0),
  sent: integer('sent').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  status: text('status').notNull().default('draft'), // draft | running | done | cancelled
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
});
