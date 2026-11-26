// The per-update context passed to every screen: who is talking, their form state, and
// helpers to reply. One is built per invocation, so nothing leaks between updates.

import { isAdmin, isOwner } from '../services/admins.js';
import { claimSession, clearSession, getSession, setSession } from '../services/sessions.js';
import { upsertUser } from '../services/users.js';

export async function buildContext({ io, from, chatId, message = null, cb = null, update = null }) {
  const [user, isNew] = await upsertUser(from);
  const admin = await isAdmin(from.id);
  const session = await getSession(from.id);

  const c = {
    io,
    test: io.test,
    update,
    from,
    chatId,
    message,
    cb,
    user,
    isNew,
    isAdmin: admin,
    isOwner: isOwner(from.id),
    state: session.state,
    data: session.data || {},
    sessionExpired: Boolean(session.expired),

    async setState(state, data = {}) {
      c.state = state;
      c.data = data;
      await setSession(from.id, state, data);
    },
    async clearState() {
      if (c.state === null) return;
      c.state = null;
      c.data = {};
      await clearSession(from.id);
    },
    /** End the form in `state` once; null if already handled or expired. */
    async claimState(state) {
      const data = await claimSession(from.id, state);
      if (data) {
        c.state = null;
        c.data = {};
      }
      return data;
    },

    reply(text, extra = {}) {
      return io.send(chatId, text, extra);
    },
    /** In a callback: edit the message the button belongs to. In a message: send a new one. */
    show(text, extra = {}) {
      if (cb?.message) return io.edit(chatId, cb.message.message_id, text, extra);
      return io.send(chatId, text, extra);
    },
    answered: false,
    async toast(text = '', alert = false) {
      if (!cb || c.answered) return;
      c.answered = true;
      await io.answer(cb.id, text, alert);
    },
  };
  return c;
}
