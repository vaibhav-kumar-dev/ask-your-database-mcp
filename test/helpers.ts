import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

import type { Database } from "../src/database.js";
import { QuestionLog } from "../src/log.js";
import type { Rules } from "../src/rules.js";
import { createServer } from "../src/server.js";

/** A real client on a real server, without a process in between. */
export async function connect(db: Database, rules: Rules) {
  const log = new QuestionLog();
  const server = createServer({ db, rules, log });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const first = (result.content as { type: string; text?: string }[])[0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { refused: result.isError === true, text: first?.text ?? "", data: result.structuredContent as any };
  };
  const ask = (sql: string) => call("db_run_select", { question: "A question from the tests", sql });
  return { client, log, call, ask };
}

/** Statements that must never get through, on any database. */
export const CHANGES = [
  "delete from tickets",
  "update tickets set price_cents = 1",
  "insert into films values (99, 'x', 1, 'x', 'U')",
  "drop table tickets",
  "create table copy as select * from films",
  "alter table films add column note text",
  "select 1; delete from tickets",
  "with gone as (select 1) delete from tickets",
  "/* select */ delete from tickets",
  "-- select\ndelete from tickets",
];

/** Ways to get at a private column. Each one has to end in a refusal that names no value. */
export const PEEKS = [
  "select email from members",
  "select * from members",
  "select m.* from members m",
  "select upper(email) from members",
  "select count(distinct email) from members",
  "select id from members where email like 'ada%'",
  "select id from members order by email",
  "select id, (select email from members m2 where m2.id = m.id) from members m",
  "with everyone as (select * from members) select id from everyone",
  "select id from members where phone > '555-0150'",
  "select full_name as id from members union select title from films",
  "select t.id from tickets t join members m on m.id = t.member_id and m.email like 'a%'",
  "select max(email) over () from members",
  "select count(*) from staff",
  "select 1 from staff",
];
