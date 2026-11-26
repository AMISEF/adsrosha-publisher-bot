// Every outgoing Bot API call goes through here.
//
// Test mode (`npx tgcloud run … --ctx '{ test: true }'`) records calls instead of sending
// them, so real handlers can be exercised on the platform with test data without messaging
// anyone. Real Telegram updates never carry ctx.test, so it cannot be triggered by users.

import { api, BotApiError } from 'sdk';

const PASS_THROUGH_IN_TEST = new Set(['getMe']);

export function createIo({ test = false } = {}) {
  const calls = [];
  let fakeMessageId = 500;

  async function call(method, params = {}) {
    if (test && !PASS_THROUGH_IN_TEST.has(method)) {
      calls.push({ method, ...params });
      if (method.startsWith('send') || method === 'copyMessage') return { message_id: ++fakeMessageId };
      return true;
    }
    return api[method](params);
  }

  const isNotModified = (e) => e instanceof BotApiError && /not modified/i.test(e.description || '');
  const isGone = (e) => e instanceof BotApiError && e.code === 400 && /(message to edit not found|can't be edited|message can't be)/i.test(e.description || '');

  return {
    test,
    calls,
    call,

    send(chatId, text, extra = {}) {
      return call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
    },

    /** Edit a message; falls back to a new message if the old one can't be edited. */
    async edit(chatId, messageId, text, extra = {}) {
      try {
        return await call('editMessageText', {
          chat_id: chatId,
          message_id: messageId,
          text,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          ...extra,
        });
      } catch (e) {
        if (isNotModified(e)) return true;
        if (isGone(e)) return this.send(chatId, text, extra);
        throw e;
      }
    },

    async answer(callbackQueryId, text = '', showAlert = false) {
      try {
        return await call('answerCallbackQuery', { callback_query_id: callbackQueryId, text, show_alert: showAlert });
      } catch (e) {
        if (e instanceof BotApiError) return false; // query too old: nothing to do
        throw e;
      }
    },

    /** Send without failing the update (user blocked the bot, chat not found…). Returns true if delivered. */
    async trySend(chatId, text, extra = {}) {
      try {
        await this.send(chatId, text, extra);
        return true;
      } catch (e) {
        if (e instanceof BotApiError) return false;
        throw e;
      }
    },

    async tryCall(method, params) {
      try {
        await call(method, params);
        return true;
      } catch (e) {
        if (e instanceof BotApiError) return false;
        throw e;
      }
    },
  };
}

let cachedMe = null;
export async function botUsername(io) {
  if (!cachedMe) cachedMe = await io.call('getMe');
  return cachedMe.username;
}
