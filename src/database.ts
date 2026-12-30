import type { Rules } from "./rules.js";

export type Value = string | number | boolean | null;
export type Column = { name: string; type: string; primary: boolean; references: string | null };
export type Table = { name: string; rows: number; columns: Column[] };
export type Rows = { columns: string[]; rows: Value[][]; more: boolean; ms: number };

export interface Database {
  readonly kind: "SQLite" | "Postgres";
  /** Every table, private ones too. The server decides what it shows. */
  tables(): Promise<Table[]>;
  /** Runs one SELECT. The database itself refuses changes and private columns. */
  select(sql: string, maxRows: number): Promise<Rows>;
  close(): Promise<void>;
}

/** The database said no, or could not answer. The message is written for the model, so it says what to do next. */
export class Refusal extends Error {
  constructor(
    readonly why: "change" | "private" | "slow" | "mistake",
    message: string,
  ) {
    super(message);
  }
}

export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The first word decides if this can be a question at all. The database checks the rest again by itself. */
export function onlyQuestions(sql: string): string {
  const clean = sql.trim().replace(/;\s*$/, "");
  const start = clean.replace(/^(\s|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/|\()+/, "");
  const first = /^[a-z]+/i.exec(start)?.[0]?.toUpperCase() ?? "";
  if (first !== "SELECT" && first !== "WITH" && first !== "VALUES")
    throw new Refusal(
      "change",
      `This connection can only read, so ${first || "this"} was refused and nothing was changed. Write one SELECT. If the person asked for a change, tell them that it has to be made somewhere else.`,
    );
  if (withoutTexts(clean).includes(";"))
    throw new Refusal("change", "Only one statement at a time. Nothing was run. Send the SELECT alone.");
  return clean;
}

/** The SQL without its comments and quoted parts, so that a ";" inside a text does not count. */
const withoutTexts = (sql: string) => sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|(\$\w*\$)[\s\S]*?\1/g, " ");

export function privateColumn(table: Table | undefined, tableName: string, column: string | null, rules: Rules): Refusal {
  if (!table || rules.tableIsPrivate(tableName))
    return new Refusal("private", `The table ${tableName} is private. It cannot be used in a question, not even to count or filter.`);
  const open = table.columns.filter((c) => !rules.columnIsPrivate(tableName, c.name)).map((c) => c.name);
  const closed = table.columns.filter((c) => rules.columnIsPrivate(tableName, c.name)).map((c) => c.name);
  return new Refusal(
    "private",
    `${column ? `${tableName}.${column} is private` : `Some columns of ${tableName} are private (${closed.join(", ")})`}. A private column cannot be shown, filtered or sorted by. Name the columns you need instead of using *. Open columns of ${tableName}: ${open.join(", ")}.`,
  );
}
