// Runs on each `message` update. All logic lives in lib/bot/app.js.
import { handleMessage } from '../lib/bot/app.js';

export default async function (message, ctx) {
  return handleMessage(message, ctx);
}
