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
  isFounding: boolean('is_founding').notNull().default(false), // phase 1: founding publisher
  source: text('source'), // phase 1: first-touch campaign (start=src_<code>) or 'referral'
}, (t) => ({
  referrerIdx: index('idx_users_referrer').on(t.referrerId),
  usernameIdx: index('idx_users_username').on(sql`lower(${t.username})`),
  createdIdx: index('idx_users_created').on(t.createdAt),
  sourceIdx: index('idx_users_source').on(t.source),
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

// ============================================================ Phase 1: publisher network

// A publisher's channel, bot or proxy server, reviewed by an admin.
export const media = table('media', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ownerUserId: integer('owner_user_id').notNull(),
  kind: text('kind').notNull(), // channel | bot | proxy
  chatId: integer('chat_id').unique(), // channels only
  username: text('username'),
  title: text('title').notNull().default(''),
  category: text('category').notNull().default(''),
  members: integer('members').notNull().default(0), // measured (channels)
  declaredUsers: integer('declared_users').notNull().default(0), // stated by the owner (bots, proxies)
  apiKey: text('api_key').unique(),
  status: text('status').notNull().default('pending'), // pending | approved | rejected
  rejectReason: text('reject_reason').notNull().default(''),
  approvedAt: integer('approved_at'),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  ownerIdx: index('idx_media_owner').on(t.ownerUserId, t.status),
  statusIdx: index('idx_media_status').on(t.status, t.id),
}));

// A campaign run on the publisher network: created by an admin here, or received from the
// advertiser bot (ext_id = the advertiser's campaign id).
export const netCampaigns = table('net_campaigns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  extId: integer('ext_id').unique(),
  adType: text('ad_type').notNull().default('member'),
  chatId: integer('chat_id').notNull(),
  username: text('username'),
  title: text('title').notNull().default(''),
  unitPrice: integer('unit_price').notNull().default(0), // advertiser bid: higher runs first
  quota: integer('quota').notNull().default(0), // joins to deliver (order + refills)
  delivered: integer('delivered').notNull().default(0),
  status: text('status').notNull().default('running'), // running | paused | done | cancelled
  createdBy: integer('created_by'),
  // update 2: view / daily / proxy
  grade: text('grade'), // A | B | C (view, daily)
  startsAt: integer('starts_at'), // daily slot or proxy window (unix)
  endsAt: integer('ends_at'),
  meta: json('meta'), // { post: { mode, src_chat_id, src_username, src_msg_id, store_chat_id, store_msg_id, fp }, slot, thousands, hours }
  rotated: boolean('rotated').notNull().default(false), // join campaigns: next links sent after it ended
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  statusIdx: index('idx_net_campaigns_status').on(t.status, t.adType, t.unitPrice),
  chatIdx: index('idx_net_campaigns_chat').on(t.chatId),
}));

// One user joining one campaign's channel through one publisher.
export const joins = table('joins', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  chatId: integer('chat_id').notNull(),
  userTgId: integer('user_tg_id').notNull(),
  mediaId: integer('media_id').notNull(),
  publisherUserId: integer('publisher_user_id').notNull(),
  via: text('via').notNull().default('link'), // link | api
  amount: integer('amount').notNull(), // paid to the publisher (micro-USDT)
  status: text('status').notNull().default('active'), // active | left
  released: boolean('released').notNull().default(false),
  heldUntil: integer('held_until').notNull(),
  nextCheckAt: integer('next_check_at'),
  checksDone: integer('checks_done').notNull().default(0),
  joinedAt: integer('joined_at').notNull().default(sql`(unixepoch())`),
  leftAt: integer('left_at'),
}, (t) => ({
  campaignUser: uniqueIndex('uq_joins_campaign_user').on(t.campaignId, t.userTgId),
  releaseIdx: index('idx_joins_release').on(t.status, t.released, t.heldUntil),
  recheckIdx: index('idx_joins_recheck').on(t.status, t.nextCheckAt),
  chatUserIdx: index('idx_joins_chat_user').on(t.chatId, t.userTgId),
  publisherIdx: index('idx_joins_publisher').on(t.publisherUserId, t.joinedAt),
}));

// Each publisher channel gets its own invite link per campaign.
export const inviteLinks = table('invite_links', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  mediaId: integer('media_id').notNull(),
  link: text('link').notNull(),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  campaignMedia: uniqueIndex('uq_invite_links_campaign_media').on(t.campaignId, t.mediaId),
}));

// One medium running one view / daily / proxy campaign.
// view & daily: reserved -> live (posted) -> paid | failed. proxy: reserved -> reported -> paid | failed.
export const placements = table('placements', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  campaignId: integer('campaign_id').notNull(),
  mediaId: integer('media_id').notNull(),
  publisherUserId: integer('publisher_user_id').notNull(),
  chatId: integer('chat_id'),
  status: text('status').notNull().default('reserved'),
  messageId: integer('message_id'),
  postedAt: integer('posted_at'),
  estimate: integer('estimate').notNull().default(0), // expected views (view campaigns)
  views: integer('views').notNull().default(0), // credited views
  amount: integer('amount').notNull().default(0), // paid to the publisher (micro-USDT)
  reminded: boolean('reminded').notNull().default(false),
  note: text('note').notNull().default(''),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  campaignMedia: uniqueIndex('uq_placements_campaign_media').on(t.campaignId, t.mediaId),
  chatStatusIdx: index('idx_placements_chat').on(t.chatId, t.status),
  statusIdx: index('idx_placements_status').on(t.status, t.postedAt),
  publisherIdx: index('idx_placements_publisher').on(t.publisherUserId, t.status),
}));

// Events for the advertiser bot, stored first and sent with retries.
export const outbox = table('outbox', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  path: text('path').notNull(),
  payload: json('payload'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error').notNull().default(''),
  nextTryAt: integer('next_try_at').notNull().default(sql`(unixepoch())`),
  sentAt: integer('sent_at'),
  createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
}, (t) => ({
  pendingIdx: index('idx_outbox_pending').on(t.sentAt, t.nextTryAt),
}));

// Small shared values: job timers, cached Telegram file ids.
export const kv = table('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull().default(''),
  updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
});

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

// Every bridge message to or from the other bot (lib bridge), for checking the link.
export const bridgeLog = table('bridge_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dir: text('dir').notNull(), // in | out
  path: text('path').notNull().default(''),
  result: text('result').notNull().default(''),
  createdAt: integer('created_at').notNull().default(0),
}, (t) => ({
  createdIdx: index('idx_bridge_log_created').on(t.createdAt),
}));
