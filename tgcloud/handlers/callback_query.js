// Runs on each `callback_query` update (inline button presses). All logic lives in lib/bot/app.js.
import { handleCallback } from '../lib/bot/app.js';

export default async function (callbackQuery, ctx) {
  return handleCallback(callbackQuery, ctx);
}
