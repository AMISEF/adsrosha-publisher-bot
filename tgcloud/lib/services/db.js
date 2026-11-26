// Thin wrapper over the platform database. All queries in this project are raw SQL with
// named parameters (:name), so behaviour is explicit and the same in tests and in the cloud.
// Raw rows come back without type conversion: booleans are 0/1, JSON columns are strings.

import { db } from 'sdk';

function bind(params) {
  if (!params) return {};
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    out[k.startsWith(':') ? k : ':' + k] = typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v;
  }
  return out;
}

export async function run(query, params) {
  return db.run(query, bind(params));
}

export async function all(query, params) {
  return (await db.all(query, bind(params))) || [];
}

export async function get(query, params) {
  return (await db.get(query, bind(params))) ?? null;
}

/** Build ":p0, :p1, …" placeholders and their params for an IN (…) list. */
export function inList(values, prefix = 'p') {
  const params = {};
  const names = values.map((v, i) => {
    params[`${prefix}${i}`] = v;
    return `:${prefix}${i}`;
  });
  return { sql: names.join(', ') || 'NULL', params };
}

export function parseJson(text, fallback = null) {
  if (text == null || text === '') return fallback;
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
