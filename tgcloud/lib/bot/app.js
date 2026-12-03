// Update routing. handlers/message.js and handlers/callback_query.js call into here.
//
// Screens register themselves: commands (/start), reply-keyboard buttons (by exact text),
// form states (the step a user is in) and inline callbacks (by data prefix). Access rules
// live here, in one place: every callback whose prefix starts with "A" needs an admin, and
// anything registered with { owner: true } needs the owner.

import { listAdmins } from '../services/admins.js';
import { claimUpdate } from '../services/updates.js';
import { createIo } from '../tg/io.js';
import { buildContext } from './context.js';
import { setAdminCommands, setDefaultCommands } from './commands.js';
import { B, T, mainKb, msg, title } from './ui.js';
import * as menu from './user/menu.js';
import * as wallet from './user/wallet.js';
import * as userPayments from './user/payments.js';
import * as panel from './admin/panel.js';
import * as adminSettings from './admin/settings.js';
import * as adminUsers from './admin/users.js';
import * as adminAdmins from './admin/admins.js';
import * as adminPayments from './admin/payments.js';
import * as broadcast from './admin/broadcast.js';
import * as mediaScreens from './user/media.js';
import * as ads from './user/ads.js';
import * as network from './admin/network.js';
import { parseLinkName, memberChange } from '../core/phase1.js';
import { getMedia } from '../services/media.js';
import { recordJoin, recordLeave } from '../services/network.js';
import { deliverNotices, maybeRunJobs, runJobs } from '../services/jobs.js';
import { onChannelPost } from '../services/placements.js';
import { isFromPeer, receive } from '../services/bridge.js';

const commands = new Map();
const buttons = new Map();
const states = new Map();
const callbacks = new Map();

const router = {
  command: (name, fn, opts = {}) => commands.set(name, { fn, opts }),
  button: (text, fn, opts = {}) => buttons.set(text, { fn, opts }),
  state: (name, fn, opts = {}) => states.set(name, { fn, opts }),
  callback: (prefix, fn, opts = {}) => callbacks.set(prefix, { fn, opts: { admin: prefix.startsWith('A'), ...opts } }),
};

for (const mod of [menu, mediaScreens, ads, wallet, userPayments, panel, network, adminSettings, adminUsers, adminAdmins, adminPayments, broadcast]) mod.register(router);

// Owner tool: run the background jobs now (release held earnings, re-check members, send the outbox).
router.command(
  'jobs',
  async (c) => {
    const r = await runJobs(c.io, { force: true });
    await c.reply(msg(title('⚙️', 'کارهای پس‌زمینه'), [`🔓 آزادسازی: ${r.released}`, `🔁 چک مجدد عضویت: ${r.rechecked}`, `🔗 چرخش لینک: ${r.rotated}`, `🗓 پست‌ها: ${r.posts}`, `👁 شمارش بازدید: ${r.settled}`, `📤 ارسال به تبلیغ‌دهنده: ${r.sent}`].join('\n')));
  },
  { owner: true },
);

// Owner tool: publish the command menu and bot description.
router.command(
  'setup',
  async (c) => {
    await setDefaultCommands(c.io);
    for (const a of await listAdmins()) await setAdminCommands(c.io, a.tg_id);
    await c.reply(msg(title('🛠', 'راه‌اندازی'), '✅ منوی دستورها و توضیحات ربات تنظیم شد.'));
  },
  { owner: true },
);

function allowed(c, opts) {
  if (opts.owner) return c.isOwner;
  if (opts.admin) return c.isAdmin;
  return true;
}

const result = (io) => (io.test ? io.calls : undefined);

let cachedBotId = null;
async function botId(io) {
  if (!cachedBotId) cachedBotId = (await io.call('getMe')).id;
  return cachedBotId;
}

// ---------------------------------------------------------------- messages

async function dispatchMessage(c) {
  const m = c.message;
  const text = typeof m.text === 'string' ? m.text.trim() : null;

  if (text && text.startsWith('/')) {
    const [head, ...rest] = text.split(/\s+/);
    const name = head.slice(1).split('@')[0].toLowerCase();
    if (name === 'cancel') {
      await c.clearState();
      return menu.showMain(c, T.CANCELLED);
    }
    const cmd = commands.get(name);
    if (cmd) {
      if (!allowed(c, cmd.opts)) return c.reply(T.UNKNOWN, { reply_markup: mainKb(c.isAdmin) });
      await c.clearState();
      return cmd.fn(c, rest.join(' '));
    }
  }

  if (text === B.CANCEL) {
    await c.clearState();
    return menu.showMain(c, T.CANCELLED);
  }
  if (text === B.BACK || text === B.HOME) {
    await c.clearState();
    return menu.showMain(c);
  }

  const btn = text ? buttons.get(text) : null;
  if (btn) {
    if (!allowed(c, btn.opts)) return c.reply(T.NOT_ADMIN, { reply_markup: mainKb(c.isAdmin) });
    await c.clearState(); // tapping a menu button abandons any half-finished form
    return btn.fn(c);
  }

  if (c.state) {
    const st = states.get(c.state);
    if (!st || !allowed(c, st.opts)) {
      await c.clearState();
      return menu.showMain(c, T.EXPIRED);
    }
    if (!st.opts.anyMessage && !text && !m.users_shared) return c.reply('✍️ لطفاً پاسخ را به صورت متن بفرستید یا «✖️ انصراف» را بزنید.');
    return st.fn(c);
  }

  if (c.sessionExpired) return menu.showMain(c, T.EXPIRED);
  return c.reply(T.UNKNOWN, { reply_markup: mainKb(c.isAdmin) });
}

export async function handleMessage(message, ctx = {}) {
  const io = createIo({ test: ctx?.test === true });
  if (message?.from?.is_bot && (await isFromPeer(message))) return receive(message);
  if (!message?.from || message.from.is_bot || message.chat?.type !== 'private') return result(io);
  if (!(await claimUpdate(ctx?.update?.update_id))) return result(io);
  const chatId = message.chat.id;
  let c = null;
  try {
    c = await buildContext({ io, from: message.from, chatId, message, update: ctx?.update });
    if (c.user.is_banned && !c.isAdmin) {
      await c.reply(T.BANNED, { reply_markup: { remove_keyboard: true } });
      return result(io);
    }
    await dispatchMessage(c);
  } catch (e) {
    console.error('message failed', e?.stack || e);
    try {
      if (c) await c.clearState();
    } catch {
      /* best effort */
    }
    await io.trySend(chatId, T.ERROR, c ? { reply_markup: mainKb(c.isAdmin) } : {});
  }
  await maybeRunJobs(io);
  return result(io);
}

// ---------------------------------------------------------------- channel members

/**
 * Joins through a publisher's invite link are credited; leaves take back held earnings.
 * People joining an advertiser's channel are not registered as bot users.
 */
export async function handleChatMember(update, ctx = {}) {
  const io = createIo({ test: ctx?.test === true });
  if (!update?.chat || update.chat.type !== 'channel' || !update.new_chat_member?.user) return result(io);
  if (update.new_chat_member.user.is_bot) return result(io);
  if (!(await claimUpdate(ctx?.update?.update_id))) return result(io);
  const userId = update.new_chat_member.user.id;
  try {
    const change = memberChange(update.old_chat_member, update.new_chat_member);
    if (change === 'join') {
      // Only links this bot created count (a channel admin could name their own link the same way).
      const link = update.invite_link;
      const parsed = link && link.creator?.id === (await botId(io)) ? parseLinkName(link.name) : null;
      if (parsed) {
        const media = await getMedia(parsed[0]);
        if (media) await recordJoin({ campaignId: parsed[1], userTgId: userId, media, chatId: update.chat.id, via: 'link' });
      }
    } else if (change === 'leave') {
      await recordLeave(update.chat.id, userId);
    }
  } catch (e) {
    console.error('chat_member failed', e?.stack || e);
  }
  await maybeRunJobs(io);
  return result(io);
}

// ---------------------------------------------------------------- channel posts

/** A post in a channel where this bot is admin: detects view / daily ad posts (update 2). */
export async function handleChannelPost(message, ctx = {}) {
  const io = createIo({ test: ctx?.test === true });
  if (!message?.chat || message.chat.type !== 'channel') return result(io);
  if (!(await claimUpdate(ctx?.update?.update_id))) return result(io);
  try {
    await deliverNotices(io, await onChannelPost(message));
  } catch (e) {
    console.error('channel_post failed', e?.stack || e);
  }
  await maybeRunJobs(io);
  return result(io);
}

// ---------------------------------------------------------------- callbacks

export async function handleCallback(cb, ctx = {}) {
  const io = createIo({ test: ctx?.test === true });
  if (!cb?.from || !cb.message || cb.message.chat?.type !== 'private') {
    if (cb?.id) await io.answer(cb.id);
    return result(io);
  }
  if (!(await claimUpdate(ctx?.update?.update_id))) return result(io);
  const data = String(cb.data || '');
  if (data === 'noop') {
    await io.answer(cb.id);
    return result(io);
  }
  let c = null;
  try {
    c = await buildContext({ io, from: cb.from, chatId: cb.message.chat.id, cb, update: ctx?.update });
    if (c.user.is_banned && !c.isAdmin) {
      await c.toast(T.BANNED.replace(/<[^>]+>/g, ''), true);
      return result(io);
    }
    const [prefix, ...args] = data.split(':');
    const h = callbacks.get(prefix);
    if (!h) await c.toast(T.EXPIRED, true);
    else if (!allowed(c, h.opts)) await c.toast(h.opts.owner && c.isAdmin ? '⛔️ این بخش فقط برای مالک ربات است.' : T.NOT_ADMIN, true);
    else await h.fn(c, args);
  } catch (e) {
    console.error('callback failed', data, e?.stack || e);
    if (c && !c.answered) await c.toast('⚠️ خطای موقت؛ دوباره تلاش کنید.', true);
    else if (!c) await io.answer(cb.id, '⚠️ خطای موقت؛ دوباره تلاش کنید.', true);
  } finally {
    if (c && !c.answered) await c.toast();
  }
  await maybeRunJobs(io);
  return result(io);
}

export const _internals = { commands, buttons, states, callbacks };
