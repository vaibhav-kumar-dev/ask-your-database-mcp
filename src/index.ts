#!/usr/bin/env node
/** Starts the server, or helps to set it up. Standard output belongs to the protocol, so messages go to standard error. */
import { timingSafeEqual } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { createMcpExpressApp, requireBearerAuth } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import type { Database } from "./database.js";
import { QuestionLog } from "./log.js";
import { loginSql, PostgresDatabase } from "./postgres.js";
import { Rules, type RulesFile } from "./rules.js";
import { createServer } from "./server.js";
import { SqliteDatabase } from "./sqlite.js";

const HELP = `ask-your-database: Claude reads your database, and only reads it.

  ask-your-database --sqlite shop.db --rules ask-db.json
  DATABASE_URL=postgres://ask_reader:...@host/db ask-your-database --rules ask-db.json

  ask-your-database login --rules ask-db.json   prints the SQL for a login that can only read
  ask-your-database check --rules ask-db.json   checks the login and the rules, then stops

  --rules  file     the private columns and what each table holds
  --schema a,b      Postgres schemas, "public" when left out
  --log    file     where the questions are written, ask-db-log.jsonl when left out
  --http   port     serve over HTTP instead, ASK_DB_TOKEN has to be set`;

const say = (text: string) => console.error(text);
const stop = (text: string): never => {
  say(text);
  process.exit(1);
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { sqlite: { type: "string" }, postgres: { type: "string" }, rules: { type: "string" }, schema: { type: "string" }, log: { type: "string" }, http: { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) return say(HELP);
  const command = positionals[0] ?? "serve";
  const url = values.postgres ?? process.env.DATABASE_URL;
  if (!values.sqlite && !url) return stop(`No database given.\n\n${HELP}`);

  let file: RulesFile = {};
  if (values.rules) file = JSON.parse(readFileSync(values.rules, "utf8")) as RulesFile;
  else say("No rules file: every column is open. Use --rules to keep some private.");
  const rules = new Rules(file);
  const schemas = (values.schema ?? "public").split(",").map((s) => s.trim());

  if (command === "login") {
    if (!url) return stop("The login command is for Postgres. SQLite needs none, the file is opened as a copy.");
    return void process.stdout.write(`${await loginSql(url, rules, schemas)}\n`);
  }

  let db: Database;
  if (values.sqlite) {
    if (!existsSync(values.sqlite)) return stop(`There is no file ${values.sqlite}.`);
    db = await SqliteDatabase.open(readFileSync(values.sqlite), rules);
  } else {
    const postgres = await PostgresDatabase.open(url!, rules, schemas);
    const problems = await postgres.problems();
    if (problems.length) return stop(`Not started, because the login is not safe yet.\n- ${problems.join("\n- ")}\nRun "ask-your-database login" as the owner. It prints the SQL for a login that can only read.`);
    const views = postgres.readableViews();
    if (views.length) say(`These views are open. Check once that they show nothing private: ${views.join(", ")}.`);
    db = postgres;
  }
  const missing = rules.unknown(await db.tables());
  if (missing.length) return stop(`Not started. The rules name ${missing.join(", ")}, but the database has no such table or column. A typing mistake here would leave a column open.`);
  if (command === "check") {
    say("The login can only read, and every private column is closed.");
    return db.close();
  }

  const path = values.log ?? "ask-db-log.jsonl";
  const log = new QuestionLog((line) => appendFileSync(path, `${line}\n`));
  const create = () => createServer({ db, rules, log });

  if (!values.http) {
    serveStdio(create);
    return say(`Ready: ${(await db.tables()).length} tables in ${db.kind}. Questions are written to ${path}.`);
  }
  const secret = process.env.ASK_DB_TOKEN ?? "";
  if (secret.length < 24) return stop("Set ASK_DB_TOKEN to a long random text (24 characters or more) before serving over HTTP.");
  const same = (given: string) => given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  const guard = requireBearerAuth({
    verifier: {
      async verifyAccessToken(token) {
        if (!same(token)) throw new OAuthError(OAuthErrorCode.InvalidToken, "Unknown token");
        return { token, clientId: "shared-token", scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      },
    },
  });
  const app = createMcpExpressApp();
  const handler = toNodeHandler(createMcpHandler(create));
  app.all("/mcp", guard, (req, res) => void handler(req, res, req.body));
  app.listen(Number(values.http), "127.0.0.1", () => say(`Ready on http://127.0.0.1:${values.http}/mcp`));
}

main().catch((error: Error) => stop(error.message));
