// Runs on each `chat_member` update (someone joined or left a channel where this bot is admin).
// Joins through a publisher's invite link are credited; leaves are tracked. Logic: lib/bot/app.js.
import { handleChatMember } from '../lib/bot/app.js';

export default async function (chatMemberUpdated, ctx) {
  return handleChatMember(chatMemberUpdated, ctx);
}
