// Local stand-in for the platform's `sdk`, for tests only. `api` records every Bot API call
// in `api.__calls` and returns plausible results, so handlers can be tested end to end.

import { db } from './db.mjs';

export { db };

export class BotApiError extends Error {
  constructor(method, code, description, parameters) {
    super(description);
    this.method = method;
    this.code = code;
    this.description = description;
    this.parameters = parameters;
  }
}

export class EndpointError extends Error {}

export class InputFile {
  constructor(bytes, name, opts) {
    this.bytes = bytes;
    this.name = name;
    this.type = opts?.type;
  }
}

let messageId = 1000;
const state = { calls: [], fail: {} };

function result(method, params) {
  if (state.fail[method]) {
    const f = state.fail[method];
    throw new BotApiError(method, f.code, f.description, {});
  }
  if (method === 'getMe') return { id: 8889825157, is_bot: true, first_name: 'AdsRosha', username: 'AdsRoshabot' };
  if (method.startsWith('send') || method === 'copyMessage') return { message_id: ++messageId, chat: { id: params.chat_id }, date: 0 };
  if (method === 'getChat') return { id: params.chat_id, type: 'private', first_name: 'Chat' };
  return true;
}

export const api = new Proxy(
  {},
  {
    get(_, method) {
      if (method === '__calls') return state.calls;
      if (method === '__reset') return () => { state.calls.length = 0; state.fail = {}; };
      if (method === '__failNext') return (m, code, description) => { state.fail[m] = { code, description }; };
      if (method === 'then') return undefined;
      return async (params = {}) => {
        state.calls.push({ method, params });
        return result(method, params);
      };
    },
  },
);

export const fetch = async () => {
  throw new Error('fetch is not available in tests');
};
