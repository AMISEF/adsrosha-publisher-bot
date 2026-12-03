// Runs on each `channel_post` update (a new post in a channel where this bot is admin).
// Detects view / daily ad posts in publishers' channels. Logic: lib/bot/app.js.
import { handleChannelPost } from '../lib/bot/app.js';

export default async function (message, ctx) {
  return handleChannelPost(message, ctx);
}
