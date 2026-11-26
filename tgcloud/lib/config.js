// Fixed configuration. Business rules live in the admin panel (settings), not here.
// The bot token is never needed: the platform's `api` is already bound to this bot.

/** The owner is always an admin and is the only one who can add or remove admins. */
export const OWNER = Object.freeze({
  tgId: 814256165,
  firstName: 'AMISEF',
  username: 'Alferd_NobeL',
});

export const BOT_USERNAME = 'AdsRoshabot';

/** A half-finished form (transfer, settings edit…) expires after this many seconds. */
export const SESSION_TTL = 60 * 60;

/** Lists in the bot show this many rows per page. */
export const PAGE_SIZE = 8;

/** Broadcast messages sent per invocation (Telegram allows ~30 messages/second). */
export const BROADCAST_BATCH = 25;
