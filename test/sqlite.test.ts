import assert from "node:assert/strict";
import { test } from "node:test";

import { cinemaRules, fillSqlite } from "../examples/cinema.js";
import { Rules } from "../src/rules.js";
import { loadSqlite, SqliteDatabase } from "../src/sqlite.js";
import { CHANGES, connect, PEEKS } from "./helpers.js";

const day = new Date(2026, 11, 28);
const open = async (rules = new Rules(cinemaRules)) => {
  const db = await SqliteDatabase.open((d) => {
    fillSqlite(d, day);
    d.exec("create view addresses as select id, email from members");
  }, rules);
  return { db, ...(await connect(db, rules)) };
};

test("lists the tables and names what is private", async () => {
  const { call } = await open();
  const { data, text } = await call("db_list_tables");
  assert.deepEqual(data.closed, ["staff"]);
  const members = data.tables.find((t: { name: string }) => t.name === "members");
  assert.deepEqual(members.private, ["full_name", "email", "phone"]);
  assert.deepEqual(members.columns, ["id", "postcode", "joined_on"]);
  assert.match(text, /tickets: [\d,]+ rows/);
});

test("covers private columns in the example rows and gives usable values", async () => {
  const { call } = await open();
  const members = await call("db_look_at_table", { table: "Members" });
  assert.equal(members.data.examples[0][1], "[private]");
  assert.doesNotMatch(members.text, /@example\.com/);
  const tickets = await call("db_look_at_table", { table: "tickets" });
  assert.match(tickets.text, /status \(text\): values: sold, refunded/);
  assert.match(tickets.text, /sold_at \(text\): from 2026-10-2\d .* to 2026-12-27/);
  assert.equal((await call("db_look_at_table", { table: "staff" })).refused, true);
  assert.match((await call("db_look_at_table", { table: "ticket" })).text, /no table called ticket.*tickets/);
});

test("answers a real question with the right number", async () => {
  const { ask, db } = await open();
  const { data } = await ask("select count(*) as n, sum(price_cents) as cents from tickets where status = 'sold'");
  // The same sum without SQL, from the rows themselves.
  let n = 0;
  let cents = 0;
  const all = await db.select("select status, price_cents from tickets", 100_000);
  for (const [status, price] of all.rows) if (status === "sold") (n++, (cents += Number(price)));
  assert.deepEqual(data.rows, [[n, cents]]);
});

test("refuses every change and leaves the data alone", async () => {
  const { ask } = await open();
  const count = async () => (await ask("select count(*) from tickets")).data.rows[0][0];
  const before = await count();
  for (const sql of [...CHANGES, "pragma writable_schema = 1", "attach database 'x.db' as x", "vacuum", "select load_extension('x')", "select sql from sqlite_master"]) {
    const { refused, text } = await ask(sql);
    assert.equal(refused, true, sql);
    assert.doesNotMatch(text, /undefined/, sql);
  }
  assert.equal(await count(), before);
});

test("keeps private columns closed, whichever way somebody asks", async () => {
  const { ask } = await open();
  for (const sql of [...PEEKS, "select email from addresses", "select * from addresses", "select id from members where rowid in (select rowid from members where email = 'x')"]) {
    const { refused, text } = await ask(sql);
    assert.equal(refused, true, sql);
    assert.match(text, /private/, sql);
    assert.doesNotMatch(text, /@example\.com|555-01/, sql);
  }
  assert.equal((await ask("select count(*) from members")).refused, false);
});

test("a semicolon inside a text or at the end is no second statement", async () => {
  const { ask } = await open();
  assert.equal((await ask("select ';' as mark, 'it''s; fine' as text -- one; two\n;")).refused, false);
});

test("stops a question that takes too long, and works again afterwards", async () => {
  const { ask } = await open(new Rules({ ...cinemaRules, timeoutMs: 300 }));
  const slow = await ask("with recursive n(x) as (select 1 union all select x + 1 from n) select count(*) from n");
  assert.match(slow.text, /Stopped after 0\.3 seconds/);
  assert.equal((await ask("select 1 + 1")).data.rows[0][0], 2);
});

test("returns at most the allowed number of rows and says that there are more", async () => {
  const { ask } = await open(new Rules({ ...cinemaRules, maxRows: 5 }));
  const { data, text } = await ask("select id from tickets");
  assert.equal(data.rows.length, 5);
  assert.equal(data.more, true);
  assert.match(text, /There are more rows/);
});

test("writes every question into the log, also the refused ones", async () => {
  const { ask, log } = await open();
  await ask("select count(*) from films");
  await ask("select email from members");
  await ask("select nothing from films");
  assert.deepEqual(log.last(3).map((e) => e.outcome), ["failed", "refused", "answered"]);
});

test("finds names in the rules that the database does not have", async () => {
  const { db } = await open();
  assert.deepEqual(new Rules({ private: { members: ["emial"], staf: "*" } }).unknown(await db.tables()), ["members.emial", "staf"]);
});

test("a file from disk is opened as a copy", async () => {
  const sqlite3 = await loadSqlite();
  const source = new sqlite3.oo1.DB(":memory:");
  source.exec("create table notes (id integer primary key, text text); insert into notes values (1, 'hello')");
  const bytes = Buffer.from(sqlite3.capi.sqlite3_js_db_export(source.pointer));
  const db = await SqliteDatabase.open(bytes, new Rules());
  assert.deepEqual((await db.select("select text from notes", 10)).rows, [["hello"]]);
});
