// Local stand-in for the platform's `sdk/db`, for tests only.
// - the schema DSL (table/integer/…) turns tgcloud/schema.js into real SQLite DDL;
// - db.run/all/get/values execute raw SQL on an in-memory node:sqlite database,
//   returning the same shapes as the platform ({ rowsAffected, lastInsertRowid, rows }).

import { DatabaseSync } from 'node:sqlite';

// ------------------------------------------------------------------ sql tag

class Sql {
  constructor(text) {
    this.text = text;
  }
}

export function sql(strings, ...values) {
  let text = '';
  strings.forEach((s, i) => {
    text += s;
    if (i < values.length) {
      const v = values[i];
      if (v && v.__column) text += v.name;
      else if (v instanceof Sql) text += v.text;
      else if (typeof v === 'number') text += String(v);
      else text += `'${String(v).replace(/'/g, "''")}'`;
    }
  });
  return new Sql(text);
}
sql.raw = (t) => new Sql(t);

// ------------------------------------------------------------------ columns

function column(type, name, opts = {}) {
  const c = { __column: true, type, name, mode: opts.mode, mods: [] };
  const chain = {
    primaryKey(o = {}) {
      c.mods.push(o.autoIncrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY');
      return chain;
    },
    notNull() {
      c.mods.push('NOT NULL');
      return chain;
    },
    unique() {
      c.mods.push('UNIQUE');
      return chain;
    },
    default(v) {
      let d;
      if (v instanceof Sql) d = v.text;
      else if (typeof v === 'boolean') d = v ? '1' : '0';
      else if (typeof v === 'number') d = String(v);
      else if (c.mode === 'json' || (v !== null && typeof v === 'object')) d = `'${JSON.stringify(v).replace(/'/g, "''")}'`;
      else d = `'${String(v).replace(/'/g, "''")}'`;
      c.mods.push(`DEFAULT ${d}`);
      return chain;
    },
    constraint(text) {
      c.mods.push(text);
      return chain;
    },
    deprecated() {
      c.deprecated = true;
      return chain;
    },
    references() {
      throw new Error('foreign keys are not supported');
    },
    __col: c,
  };
  return chain;
}

export const integer = (name, opts) => column('INTEGER', name, opts);
export const text = (name, opts) => column('TEXT', name, opts);
export const real = (name, opts) => column('REAL', name, opts);
export const float = real;
export const numeric = (name, opts) => column('NUMERIC', name, opts);
export const blob = (name, opts) => column('BLOB', name, opts);
export const boolean = (name) => column('INTEGER', name, { mode: 'boolean' });
export const json = (name) => column('TEXT', name, { mode: 'json' });

function idx(unique) {
  return (name) => ({
    on(...cols) {
      const o = { __index: true, unique, name, cols: cols.map((c) => (c instanceof Sql ? c.text : c.name)), whereSql: null };
      return Object.assign(o, {
        where(cond) {
          o.whereSql = cond.text;
          return o;
        },
      });
    },
  });
}
export const index = idx(false);
export const uniqueIndex = idx(true);
export const unique = idx(true);
export const check = () => ({ __skip: true });
export const primaryKey = () => ({ __skip: true });
export function foreignKey() {
  throw new Error('foreign keys are not supported');
}

export function table(name, columns, extras) {
  const cols = {};
  for (const [key, chain] of Object.entries(columns)) {
    const c = chain.__col;
    if (!c.name) c.name = key;
    cols[key] = c;
  }
  const t = { __table: true, name, cols, extras: extras ? Object.values(extras(cols)) : [] };
  t.ddl = () => {
    const lines = Object.values(cols)
      .filter((c) => !c.deprecated)
      .map((c) => `"${c.name}" ${c.type} ${c.mods.join(' ')}`.trim());
    const out = [`CREATE TABLE IF NOT EXISTS "${name}" (${lines.join(', ')})`];
    for (const ix of t.extras) {
      if (!ix.__index) continue;
      out.push(
        `CREATE ${ix.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${ix.name}" ON "${name}" (${ix.cols.join(', ')})${ix.whereSql ? ' WHERE ' + ix.whereSql : ''}`,
      );
    }
    return out;
  };
  t.deprecated = () => t;
  t.strict = () => t;
  return t;
}

export const isTable = (t) => Boolean(t && t.__table);

// ------------------------------------------------------------------ database

let conn = null;

export function __reset(schemaModule) {
  conn = new DatabaseSync(':memory:');
  const tables = Object.values(schemaModule).filter(isTable);
  for (const t of tables) for (const stmt of t.ddl()) conn.exec(stmt);
}

export function __exec(text) {
  conn.exec(text);
}

function prep(query) {
  if (!conn) throw new Error('mock db not initialised: call __reset(schema)');
  const q = query instanceof Sql ? query.text : query;
  const body = q.trim().replace(/;\s*$/, '');
  // The platform rejects multi-statement queries and transactions; mirror that.
  if (/;\s*\S/.test(body.replace(/'[^']*'/g, ''))) throw new Error('Tail of the query is ignored');
  if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(body)) throw new Error('Failed to prepare query [23] not authorized');
  return conn.prepare(body);
}

function clean(params) {
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (typeof v === 'boolean') out[k] = v ? 1 : 0;
    else if (v === undefined) throw new Error(`undefined param ${k}`);
    else out[k] = v;
  }
  return out;
}

const plain = (r) => (r ? { ...r } : r);

export async function run(query, params) {
  const stmt = prep(query);
  if (/\bRETURNING\b/i.test(stmt.sourceSQL)) {
    const rows = stmt.all(clean(params)).map(plain);
    return { rowsAffected: rows.length, lastInsertRowid: 0, rows };
  }
  const r = stmt.run(clean(params));
  return { rowsAffected: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid), rows: [] };
}

export async function all(query, params) {
  return prep(query).all(clean(params)).map(plain);
}

export async function get(query, params) {
  const r = prep(query).get(clean(params));
  return r ? plain(r) : null;
}

export async function values(query, params) {
  const stmt = prep(query);
  stmt.setReturnArrays?.(true);
  return stmt.all(clean(params));
}

export const db = { run, all, get, values, sql };
export default db;
