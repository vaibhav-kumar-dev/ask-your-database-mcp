import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { quoteName, Refusal, type Database, type Rows, type Table, type Value } from "./database.js";
import type { QuestionLog } from "./log.js";
import type { Rules } from "./rules.js";

export const COVERED = "[private]";
const CHARACTER_LIMIT = 20_000;
/** Up to this size a whole table is read to find its usual values, above it a part. */
const SMALL = 200_000;
const LARGE = 2_000_000;

const cell = (v: Value) => {
  const text = v === null ? "" : String(v).replaceAll("|", "/").replace(/\s+/g, " ");
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
};

export function asText(columns: string[], rows: Value[][]): { text: string; shown: number } {
  const lines = [`| ${columns.join(" | ")} |`, `|${columns.map(() => " --- |").join("")}`];
  let size = lines.join("\n").length;
  let shown = 0;
  for (const row of rows) {
    const line = `| ${row.map(cell).join(" | ")} |`;
    if ((size += line.length + 1) > CHARACTER_LIMIT) break;
    lines.push(line);
    shown++;
  }
  return { text: lines.join("\n"), shown };
}

const ColumnShape = z.object({ name: z.string(), type: z.string(), private: z.boolean(), note: z.string() });
const CellShape = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export function createServer({ db, rules, log }: { db: Database; rules: Rules | (() => Rules); log: QuestionLog }): McpServer {
  const now = () => (typeof rules === "function" ? rules() : rules);
  const server = new McpServer(
    { name: "ask-your-database", version: "1.0.0" },
    {
      instructions: `Answers questions from a ${db.kind} database. It can only read.
Start with db_list_tables, look at the tables you need with db_look_at_table, then write one SELECT with db_run_select.
Say where a number comes from (which table, which dates). If something is private or refused, say so and do not guess it.`,
    },
  );
  const reading = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const find = async (name: string): Promise<Table | undefined> => (await db.tables()).find((t) => t.name.toLowerCase() === name.trim().toLowerCase());

  server.registerTool(
    "db_list_tables",
    {
      title: "List the tables",
      description: "Lists every table with its number of rows, what it holds and its columns. Call this first. Private columns are named, but they cannot be used.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        tables: z.array(z.object({ name: z.string(), rows: z.number(), about: z.string(), columns: z.array(z.string()), private: z.array(z.string()) })),
        closed: z.array(z.string()).describe("Tables that are private as a whole"),
      }),
      annotations: reading,
    },
    async () => {
      const r = now();
      const all = await db.tables();
      const tables = all
        .filter((t) => !r.tableIsPrivate(t.name))
        .map((t) => ({
          name: t.name,
          rows: t.rows,
          about: r.about(t.name),
          columns: t.columns.filter((c) => !r.columnIsPrivate(t.name, c.name)).map((c) => c.name),
          private: t.columns.filter((c) => r.columnIsPrivate(t.name, c.name)).map((c) => c.name),
        }));
      const closed = all.filter((t) => r.tableIsPrivate(t.name)).map((t) => t.name);
      const lines = tables.map((t) => `- ${t.name}: ${t.rows.toLocaleString("en-US")} rows. ${t.about ? `${t.about} ` : ""}Columns: ${t.columns.join(", ")}.${t.private.length ? ` Private: ${t.private.join(", ")}.` : ""}`);
      if (closed.length) lines.push(`- Private as a whole: ${closed.join(", ")}.`);
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { tables, closed } };
    },
  );

  server.registerTool(
    "db_look_at_table",
    {
      title: "Look at a table",
      description: "Shows one table: every column with its type and usual values, and three example rows. Private columns are covered. Use it before you write a question, so that names, dates and money are read the right way.",
      inputSchema: z.strictObject({ table: z.string().min(1).describe("The name of the table, as db_list_tables gives it") }),
      outputSchema: z.object({ table: z.string(), rows: z.number(), about: z.string(), columns: z.array(ColumnShape), examples: z.array(z.array(CellShape)) }),
      annotations: reading,
    },
    async ({ table: name }) => {
      const r = now();
      const table = await find(name);
      if (!table || r.tableIsPrivate(table.name)) {
        const open = (await db.tables()).filter((t) => !r.tableIsPrivate(t.name)).map((t) => t.name);
        return { isError: true, content: [{ type: "text", text: `${table ? `The table ${table.name} is private` : `There is no table called ${name}`}. Tables you can look at: ${open.join(", ")}.` }] };
      }
      const open = table.columns.filter((c) => !r.columnIsPrivate(table.name, c.name));
      const from = quoteName(table.name);
      const first = open.length ? await db.select(`select ${open.map((c) => quoteName(c.name)).join(", ")} from ${from} limit 3`, 3) : null;
      const columns = [];
      for (const c of table.columns) {
        const closed = r.columnIsPrivate(table.name, c.name);
        const notes = [c.primary ? "primary key" : "", c.references ? `points to ${c.references}` : ""];
        if (!closed && !c.primary && !c.references) notes.push(await usualValues(db, from, quoteName(c.name), table.rows).catch(() => ""));
        columns.push({ name: c.name, type: c.type, private: closed, note: notes.filter(Boolean).join(", ") });
      }
      const examples = (first?.rows ?? []).map((row) => table.columns.map((c) => (r.columnIsPrivate(table.name, c.name) ? COVERED : (row[open.indexOf(c)] ?? null))));
      const text = [
        `${table.name}: ${table.rows.toLocaleString("en-US")} rows. ${r.about(table.name)}`.trim(),
        ...columns.map((c) => `- ${c.name} (${c.type})${c.private ? ", PRIVATE" : ""}${c.note ? `: ${c.note}` : ""}`),
        "",
        "Example rows:",
        asText(table.columns.map((c) => c.name), examples).text,
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { table: table.name, rows: table.rows, about: r.about(table.name), columns, examples } };
    },
  );

  server.registerTool(
    "db_run_select",
    {
      title: "Ask the database",
      description: `Runs one SELECT and returns the rows. Anything else is refused by the database.
Group and sum in the SQL instead of fetching many rows: at most ${now().maxRows} rows come back.
Private columns cannot be shown, filtered or sorted by, so name the columns instead of using *.
Every call is written to the question log, together with what the person asked.`,
      inputSchema: z.strictObject({
        question: z.string().min(3).max(500).describe("What the person wants to know, in their own words. It goes into the log."),
        sql: z.string().min(6).max(8000).describe(`One SELECT statement for ${db.kind}`),
      }),
      outputSchema: z.object({ columns: z.array(z.string()), rows: z.array(z.array(CellShape)), more: z.boolean().describe("There were more rows than were returned"), ms: z.number() }),
      annotations: reading,
    },
    async ({ question, sql }) => {
      let result: Rows;
      try {
        result = await db.select(sql, now().maxRows);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        log.add(question, sql, error.why === "mistake" ? { failed: error.message } : { refused: error.message });
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
      const { text, shown } = asText(result.columns, result.rows);
      const rows = result.rows.slice(0, shown);
      const more = result.more || shown < result.rows.length;
      log.add(question, sql, { ...result, rows, more });
      const end = !rows.length ? "No rows. Check the filter values with db_look_at_table." : `${rows.length} ${rows.length === 1 ? "row" : "rows"} in ${result.ms} ms.${more ? " There are more rows. Group them, or ask for a smaller part." : ""}`;
      return { content: [{ type: "text", text: `${text}\n\n${end}` }], structuredContent: { columns: result.columns, rows, more, ms: result.ms } };
    },
  );

  return server;
}

/** "sold, refunded" or "2026-11-01 to 2026-12-30": enough to write a filter that finds something. */
async function usualValues(db: Database, from: string, column: string, size: number): Promise<string> {
  const part = size > SMALL ? `(select ${column} from ${from} limit ${SMALL}) as part` : from;
  const few = await db.select(`select ${column} as v, count(*) as n from ${part} where ${column} is not null group by ${column} order by n desc limit 13`, 13);
  const values = few.rows.map((r) => r[0] ?? "");
  if (!values.length) return size > SMALL ? "" : "always empty";
  if (values.length <= 12 && values.every((v) => String(v).length <= 24)) return `${size > SMALL ? "usual values" : "values"}: ${values.join(", ")}`;
  if (size > LARGE || !(typeof values[0] === "number" || /^\d{4}-\d\d-\d\d/.test(String(values[0])))) return "";
  const [first, last] = (await db.select(`select min(${column}), max(${column}) from ${from}`, 1)).rows[0] ?? [];
  return `from ${first} to ${last}`;
}
