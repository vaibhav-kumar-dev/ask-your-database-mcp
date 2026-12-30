import pg from "pg";

import { onlyQuestions, privateColumn, quoteName, Refusal, type Database, type Rows, type Table } from "./database.js";
import type { Rules } from "./rules.js";

type Found = Table & { oid: number; schema: string; view: boolean; readable: Set<string>; canChange: boolean };

const TABLES = `
  select distinct on (c.relname) c.oid::int as oid, c.relname as name, n.nspname as schema, c.relkind in ('v','m') as view, c.reltuples::bigint as estimate,
    has_table_privilege(c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') or has_any_column_privilege(c.oid, 'INSERT,UPDATE') as "canChange"
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r','p','v','m','f') and n.nspname = any($1::text[])
  order by c.relname, array_position($1::text[], n.nspname::text)`;

const COLUMNS = `
  select a.attrelid::int as oid, a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
    has_column_privilege(a.attrelid, a.attnum, 'SELECT') as readable,
    exists (select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as "primary",
    (select f.confrelid::regclass::text || '.' || t.attname from pg_constraint f join pg_attribute t on t.attrelid = f.confrelid and t.attnum = f.confkey[1]
      where f.contype = 'f' and f.conrelid = a.attrelid and f.conkey = array[a.attnum] limit 1) as "references"
  from pg_attribute a where a.attrelid = any($1::oid[]) and a.attnum > 0 and not a.attisdropped order by a.attrelid, a.attnum`;

const NUMBERS = new Set([20, 21, 23, 26, 700, 701, 1700]);
const toNumber = (v: string) => (/^-?\d{16,}$/.test(v) ? v : Number(v));
const types = { getTypeParser: (oid: number) => (NUMBERS.has(oid) ? toNumber : oid === 16 ? (v: string) => v === "t" : (v: string) => v) };

/**
 * A Postgres database (also Supabase, Neon, RDS). The protection is the login itself:
 * it may read the open columns and nothing else. `problems` checks that before the first question.
 */
export class PostgresDatabase implements Database {
  readonly kind = "Postgres";
  private known: Found[] = [];

  private constructor(
    private readonly pool: pg.Pool,
    private readonly rules: Rules,
    private readonly schemas: string[],
  ) {}

  static async open(url: string, rules: Rules, schemas = ["public"]): Promise<PostgresDatabase> {
    const pool = new pg.Pool({ connectionString: url, max: 3, application_name: "ask-your-database" });
    const opened = new PostgresDatabase(pool, rules, schemas);
    await opened.readTables();
    return opened;
  }

  private async readTables() {
    const found = (await this.pool.query(TABLES, [this.schemas])).rows as (Omit<Found, "columns" | "readable" | "rows"> & { estimate: string })[];
    const columns = (await this.pool.query(COLUMNS, [found.map((t) => t.oid)])).rows as { oid: number; name: string; type: string; readable: boolean; primary: boolean; references: string | null }[];
    this.known = [];
    for (const { oid, name, schema, view, estimate, canChange } of found) {
      const own = columns.filter((c) => c.oid === oid);
      let rows = Number(estimate);
      // Postgres only knows a rough number. Small tables are counted.
      if (rows < 50_000 && own.some((c) => c.readable))
        rows = await this.pool.query(`select count(*)::int as n from ${quoteName(schema)}.${quoteName(name)}`).then((r) => r.rows[0].n, () => Math.max(0, rows));
      this.known.push({ oid, name, schema, view, canChange, rows: Math.max(0, rows), readable: new Set(own.filter((c) => c.readable).map((c) => c.name)), columns: own.map(({ name: n, type, primary, references }) => ({ name: n, type, primary, references })) });
    }
  }

  async tables(): Promise<Table[]> {
    return this.known;
  }

  /** Reasons not to start. An open door is found here, not after the first question. */
  async problems(): Promise<string[]> {
    const me = (await this.pool.query("select rolname as name, rolsuper as super from pg_roles where rolname = current_user")).rows[0] as { name: string; super: boolean };
    if (me.super) return [`The login "${me.name}" is a superuser. It can read and change everything.`];
    const list: string[] = [];
    const changeable = this.known.filter((t) => t.canChange).map((t) => t.name);
    if (changeable.length) list.push(`The login "${me.name}" can change data in: ${changeable.join(", ")}.`);
    const open = this.known.flatMap((t) => t.columns.filter((c) => this.rules.columnIsPrivate(t.name, c.name) && t.readable.has(c.name)).map((c) => `${t.name}.${c.name}`));
    if (open.length) list.push(`The login "${me.name}" can read private columns: ${open.join(", ")}.`);
    return list;
  }

  /** Views show what their owner may see, so somebody has to read them once. */
  readableViews(): string[] {
    return this.known.filter((t) => t.view && t.readable.size > 0).map((t) => t.name);
  }

  async select(sql: string, maxRows: number): Promise<Rows> {
    const question = onlyQuestions(sql);
    const client = await this.pool.connect();
    const started = performance.now();
    let broken = false;
    try {
      await client.query(`begin transaction read only; set local statement_timeout = ${Math.round(this.rules.timeoutMs)}; set local search_path to ${this.schemas.map(quoteName).join(", ")}`);
      // A cursor takes one SELECT and nothing else, and the extended mode takes one statement and nothing else.
      await client.query({ text: `declare answer no scroll cursor for ${question}`, queryMode: "extended" } as pg.QueryConfig);
      const answer = await client.query({ text: `fetch forward ${maxRows + 1} from answer`, rowMode: "array", types } as pg.QueryArrayConfig);
      return { columns: answer.fields.map((f) => f.name), rows: answer.rows.slice(0, maxRows), more: answer.rows.length > maxRows, ms: Math.max(1, Math.round(performance.now() - started)) };
    } catch (error) {
      throw this.explain(error, question);
    } finally {
      await client.query("rollback").catch(() => (broken = true));
      client.release(broken);
    }
  }

  private explain(error: unknown, question: string): Error {
    if (error instanceof Refusal) return error;
    const { code = "", message = String(error) } = error as { code?: string; message?: string };
    if (code === "42501") {
      const words = new Set(question.toLowerCase().match(/[a-z_][\w$]*/g) ?? []);
      const closed = this.known.find((t) => words.has(t.name.toLowerCase()) && t.columns.some((c) => !t.readable.has(c.name)));
      if (closed) {
        const column = closed.columns.find((c) => !closed.readable.has(c.name) && words.has(c.name.toLowerCase()));
        return privateColumn(closed.readable.size ? closed : undefined, closed.name, column?.name ?? null, this.rules);
      }
      return new Refusal("private", `Postgres refused this: ${message}. This login may not read it.`);
    }
    if (code === "25006" || (code === "0A000" && /data-modifying|read-only/i.test(message))) return new Refusal("change", "Postgres refused this: it is more than reading. Nothing was changed. Write one plain SELECT.");
    if (code === "57014") return new Refusal("slow", `Stopped after ${this.rules.timeoutMs / 1000} seconds. Ask for a shorter time span, or group the rows.`);
    if (code) return new Refusal("mistake", `The database could not run this: ${message}. Check the names with db_look_at_table and try again.`);
    return error as Error;
  }

  async close() {
    await this.pool.end();
  }
}

/** The SQL that makes the right login. It is printed, not run: the owner of the database reads it first. */
export async function loginSql(url: string, rules: Rules, schemas = ["public"], role = "ask_reader"): Promise<string> {
  const db = await PostgresDatabase.open(url, rules, schemas);
  try {
    const tables = (await db.tables()) as Found[];
    const missing = rules.unknown(tables);
    if (missing.length) throw new Error(`The rules file names ${missing.join(", ")}, but the database has no such table or column.`);
    const lines = [
      "-- A login that can read the open columns and nothing else. Read this, set a password, then run it as the owner.",
      `create role ${quoteName(role)} login password 'SET-A-LONG-PASSWORD' nosuperuser nocreatedb nocreaterole noinherit;`,
      `alter role ${quoteName(role)} set default_transaction_read_only = on;`,
      `alter role ${quoteName(role)} set statement_timeout = '${Math.round(rules.timeoutMs)}ms';`,
      ...schemas.map((s) => `grant usage on schema ${quoteName(s)} to ${quoteName(role)};`),
      "",
    ];
    for (const t of tables) {
      const name = `${quoteName(t.schema)}.${quoteName(t.name)}`;
      if (rules.tableIsPrivate(t.name)) lines.push(`-- ${t.name} is private, so it gets no line here.`);
      else if (t.view) lines.push(`-- ${t.name} is a view and shows what its owner may see. Read it first, then: grant select on ${name} to ${quoteName(role)};`);
      else {
        const open = t.columns.filter((c) => !rules.columnIsPrivate(t.name, c.name));
        lines.push(open.length === t.columns.length ? `grant select on ${name} to ${quoteName(role)};` : `grant select (${open.map((c) => quoteName(c.name)).join(", ")}) on ${name} to ${quoteName(role)};`);
      }
    }
    return lines.join("\n");
  } finally {
    await db.close();
  }
}
