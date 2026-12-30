import sqlite3InitModule from "@sqlite.org/sqlite-wasm";

import { onlyQuestions, privateColumn, quoteName, Refusal, type Database, type Rows, type Table, type Value } from "./database.js";
import type { Rules } from "./rules.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Sqlite3 = any;
let loading: Promise<Sqlite3> | null = null;
export function loadSqlite(): Promise<Sqlite3> {
  const quiet = () => undefined; // Refusals are answers here, not problems for the console.
  (globalThis as any).sqlite3ApiConfig ??= { log: quiet, warn: quiet, error: quiet, debug: quiet };
  return (loading ??= (sqlite3InitModule as () => Promise<Sqlite3>)());
}

const INTERNAL = /^sqlite_/i;

/**
 * A SQLite database, opened as a copy in memory. The file on disk cannot change, whatever is asked.
 * On top of that, SQLite calls `allowed` for every table and column that a statement wants to touch,
 * before it runs. It sees through views, joins, filters and nested questions.
 */
export class SqliteDatabase implements Database {
  readonly kind = "SQLite";
  private known: Table[] = [];
  private asking = false;
  private deadline = 0;
  /** The table and column that were just refused. */
  private closed: { table: string; column: string } | null = null;

  private constructor(
    private readonly sqlite3: Sqlite3,
    private readonly db: any,
    private rules: Rules,
  ) {}

  static async open(from: Uint8Array | ((db: any) => void), rules: Rules): Promise<SqliteDatabase> {
    const sqlite3 = await loadSqlite();
    const db = new sqlite3.oo1.DB(":memory:");
    if (typeof from === "function") from(db);
    else if (from.byteLength) {
      const { capi, wasm } = sqlite3;
      const place = wasm.allocFromTypedArray(new Uint8Array(from.buffer, from.byteOffset, from.byteLength));
      const flags = capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY;
      db.checkRc(capi.sqlite3_deserialize(db.pointer, "main", place, from.byteLength, from.byteLength, flags));
    }
    const opened = new SqliteDatabase(sqlite3, db, rules);
    opened.known = opened.readTables();
    opened.lock();
    return opened;
  }

  /** The live page lets people cover and uncover columns while they watch. */
  useRules(rules: Rules) {
    this.rules = rules;
  }

  private lock() {
    const { capi } = this.sqlite3;
    const reads = new Set([capi.SQLITE_SELECT, capi.SQLITE_RECURSIVE]);
    const allowed = (_: unknown, action: number, a: string | null, b: string | null): number => {
      if (!this.asking) return capi.SQLITE_OK;
      if (reads.has(action)) return capi.SQLITE_OK;
      if (action === capi.SQLITE_FUNCTION) return /^(load_extension|readfile|writefile|edit)$/i.test(b ?? "") ? capi.SQLITE_DENY : capi.SQLITE_OK;
      if (action === capi.SQLITE_READ) {
        const [table, column] = [a ?? "", b ?? ""];
        if (!INTERNAL.test(table) && !this.rules.tableIsPrivate(table) && !this.rules.columnIsPrivate(table, column)) return capi.SQLITE_OK;
        this.closed = { table, column };
        return capi.SQLITE_DENY;
      }
      return capi.SQLITE_DENY; // Everything else would change or open something.
    };
    this.db.checkRc(capi.sqlite3_set_authorizer(this.db.pointer, allowed, 0));
    capi.sqlite3_progress_handler(this.db.pointer, 20_000, () => (this.asking && performance.now() > this.deadline ? 1 : 0), 0);
  }

  private readTables(): Table[] {
    const names: string[] = this.db.selectValues("select name from sqlite_schema where type in ('table','view') and name not like 'sqlite_%' order by name");
    return names.map((name) => {
      const links: { from: string; table: string; to: string | null }[] = this.db.selectObjects(`pragma foreign_key_list(${quoteName(name)})`);
      const columns = this.db.selectObjects(`pragma table_info(${quoteName(name)})`).map((c: any) => {
        const link = links.find((l) => l.from === c.name);
        return { name: c.name, type: String(c.type || "ANY").toLowerCase(), primary: c.pk > 0, references: link ? `${link.table}.${link.to ?? "id"}` : null };
      });
      return { name, rows: Number(this.db.selectValue(`select count(*) from ${quoteName(name)}`)), columns };
    });
  }

  async tables(): Promise<Table[]> {
    return this.known;
  }

  async select(sql: string, maxRows: number): Promise<Rows> {
    const question = onlyQuestions(sql);
    const started = performance.now();
    this.deadline = started + this.rules.timeoutMs;
    this.asking = true;
    this.closed = null;
    let statement: any;
    try {
      statement = this.db.prepare(question);
      const columns: string[] = statement.getColumnNames([]);
      const rows: Value[][] = [];
      let more = false;
      while (statement.step()) {
        if (rows.length === maxRows) {
          more = true;
          break;
        }
        rows.push(statement.get([]).map((v: unknown) => (typeof v === "bigint" ? Number(v) : v instanceof Uint8Array ? `(${v.byteLength} bytes)` : v)));
      }
      return { columns, rows, more, ms: Math.max(1, Math.round(performance.now() - started)) };
    } catch (error) {
      throw this.explain(error);
    } finally {
      statement?.finalize();
      this.asking = false;
    }
  }

  private explain(error: unknown): Refusal {
    if (error instanceof Refusal) return error;
    const text = String((error as Error).message ?? error).replace(/^.*?sqlite3 result code \d+: /, "");
    if (this.closed) {
      const { table, column } = this.closed;
      if (INTERNAL.test(table)) return new Refusal("private", "The inner tables of SQLite are closed. Use db_list_tables to see what there is.");
      return privateColumn(this.known.find((t) => t.name.toLowerCase() === table.toLowerCase()), table, column || null, this.rules);
    }
    if (/not authorized/i.test(text)) return new Refusal("change", "SQLite refused this: it is more than reading. Nothing was changed. Write one plain SELECT.");
    if (/interrupt/i.test(text)) return new Refusal("slow", `Stopped after ${this.rules.timeoutMs / 1000} seconds. Ask for a shorter time span, or group the rows.`);
    return new Refusal("mistake", `The database could not run this: ${text}. Check the names with db_look_at_table and try again.`);
  }

  async close() {
    this.db.close();
  }
}
