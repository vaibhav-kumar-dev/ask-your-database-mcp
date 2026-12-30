/** Needs a Postgres it may use: TEST_POSTGRES_URL=postgres://owner:...@localhost/test npm test */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import pg from "pg";

import { cinemaData, cinemaRules, SCHEMA } from "../examples/cinema.js";
import { loginSql, PostgresDatabase } from "../src/postgres.js";
import { Rules } from "../src/rules.js";
import { CHANGES, connect, PEEKS } from "./helpers.js";

const owner = process.env.TEST_POSTGRES_URL;
const as = (user: string, password: string) => Object.assign(new URL(owner!), { username: user, password }).toString();

describe("Postgres", { skip: owner ? false : "TEST_POSTGRES_URL is not set" }, () => {
  const rules = new Rules(cinemaRules);
  let admin: pg.Client;
  let db: PostgresDatabase;
  let tools: Awaited<ReturnType<typeof connect>>;

  before(async () => {
    admin = new pg.Client(owner);
    await admin.connect();
    await admin.query("drop schema public cascade; create schema public; drop role if exists ask_reader; drop role if exists too_much;");
    await admin.query(SCHEMA);
    const all: [string, unknown[][]][] = [];
    cinemaData((table, rows) => all.push([table, rows]), new Date(2026, 11, 28), 3);
    for (const [table, rows] of all) {
      const records = rows.map((r) => Object.fromEntries(r.map((v, i) => [COLUMNS[table]![i], v])));
      await admin.query(`insert into ${table} select * from json_populate_recordset(null::${table}, $1)`, [JSON.stringify(records)]);
    }
    await admin.query("create view addresses as select id, email from members; create sequence numbers; analyze");
    await admin.query((await loginSql(owner!, rules)).replace("SET-A-LONG-PASSWORD", "only-for-the-tests"));
    db = await PostgresDatabase.open(as("ask_reader", "only-for-the-tests"), rules);
    tools = await connect(db, rules);
  });
  after(async () => {
    await db?.close();
    await admin?.end();
  });

  test("the login from the printed SQL passes the check", async () => {
    assert.deepEqual(await db.problems(), []);
    assert.deepEqual(db.readableViews(), []);
  });

  test("a login that can do more is found before the first question", async () => {
    await admin.query("create role too_much login password 'only-for-the-tests'; grant select on all tables in schema public to too_much; grant update (title) on films to too_much");
    const wide = await PostgresDatabase.open(as("too_much", "only-for-the-tests"), rules);
    const problems = (await wide.problems()).join("\n");
    assert.match(problems, /can change data in: films/);
    assert.match(problems, /can read private columns: .*members\.email/);
    assert.match(problems, /staff\.bank_account/);
    assert.deepEqual(wide.readableViews(), ["addresses"]);
    await wide.close();
    const root = await PostgresDatabase.open(owner!, rules);
    assert.match((await root.problems()).join(), /superuser/);
    await root.close();
  });

  test("answers with the number that the owner sees too", async () => {
    const sql = "select count(*)::int as n, sum(price_cents)::int as cents from tickets where status = 'sold'";
    const { data } = await tools.ask(sql);
    const truth = (await admin.query(sql)).rows[0];
    assert.deepEqual(data.rows, [[truth.n, truth.cents]]);
  });

  test("shows tables, links and usual values", async () => {
    const { text } = await tools.call("db_look_at_table", { table: "tickets" });
    assert.match(text, /showing_id \(integer\): points to showings\.id/);
    assert.match(text, /status \(text\): values: sold, refunded/);
    const members = await tools.call("db_look_at_table", { table: "members" });
    assert.match(members.text, /\[private\]/);
    assert.doesNotMatch(members.text, /@example\.com/);
  });

  test("refuses every change", async () => {
    const count = async () => (await admin.query("select (select count(*) from tickets)::int as t, (select count(*) from films)::int as f, (select sum(price_cents) from tickets)::int as p")).rows[0];
    const first = await count();
    for (const sql of [
      ...CHANGES,
      "with gone as (delete from tickets returning id) select * from gone",
      "select * into copy from films",
      "select nextval('numbers')",
      "select set_config('transaction_read_only', 'off', false)",
      "select setval('numbers', 5)",
      "select pg_read_file('/etc/passwd')",
      "copy tickets to '/tmp/tickets.csv'",
      "values (1); drop table films",
    ])
      assert.equal((await tools.ask(sql)).refused, true, sql);
    assert.deepEqual(await count(), first);
    assert.equal((await tools.ask("select count(*) from films")).refused, false);
  });

  test("keeps private columns closed, whichever way somebody asks", async () => {
    for (const sql of [
      ...PEEKS,
      "select m from members m",
      "select to_json(m) from members m",
      "select id from members where members::text like '%ada%'",
      "select string_agg(email, ',') from members",
      "select email from addresses",
      "table members",
    ]) {
      const { refused, text } = await tools.ask(sql);
      assert.equal(refused, true, sql);
      assert.doesNotMatch(text, /@example\.com|555-01/, sql);
    }
    const stats = await tools.ask("select most_common_vals::text, histogram_bounds::text from pg_stats where tablename = 'members' and attname = 'email'");
    assert.doesNotMatch(stats.text, /@example\.com/);
  });

  test("stops slow questions and cuts long answers", async () => {
    const small = new Rules({ ...cinemaRules, timeoutMs: 300, maxRows: 5 });
    const quick = await PostgresDatabase.open(as("ask_reader", "only-for-the-tests"), small);
    const { ask } = await connect(quick, small);
    assert.match((await ask("select pg_sleep(5)")).text, /Stopped after 0\.3 seconds/);
    const { data } = await ask("select id from tickets");
    assert.equal(data.rows.length, 5);
    assert.equal(data.more, true);
    await quick.close();
  });
});

const COLUMNS: Record<string, string[]> = {
  films: ["id", "title", "minutes", "genre", "certificate"],
  showings: ["id", "film_id", "screen", "starts_at", "seats"],
  members: ["id", "full_name", "email", "phone", "postcode", "joined_on"],
  tickets: ["id", "showing_id", "member_id", "kind", "price_cents", "sold_at", "status"],
  counter: ["id", "sold_at", "item", "quantity", "price_cents"],
  staff: ["id", "full_name", "job", "pay_cents_per_hour", "bank_account"],
};
