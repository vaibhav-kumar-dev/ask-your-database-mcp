import "@fontsource-variable/doto/rond.css";
import "@fontsource-variable/martian-mono/standard.css";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

import { cinemaRules, fillSqlite } from "../examples/cinema.js";
import { QuestionLog } from "../src/log.js";
import { Rules } from "../src/rules.js";
import { createServer } from "../src/server.js";
import { SqliteDatabase } from "../src/sqlite.js";
import { QUESTIONS, TRIES, type Answer, type Question, type Tool } from "./questions.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function el(tag: string, className = "", ...inside: (string | Node)[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...inside);
  return node;
}

// ---- The rules, which the page can change while it runs ----

const closed = new Set(cinemaRules.private!.members as string[]);
const makeRules = () => new Rules({ ...cinemaRules, timeoutMs: 1500, private: { ...cinemaRules.private, members: [...closed] } });
let rules = makeRules();

// ---- One server, one database and one client, all in this page ----

const log = new QuestionLog();
const ready = (async () => {
  const db = await SqliteDatabase.open((d) => fillSqlite(d), rules);
  const server = createServer({ db, rules: () => rules, log });
  const client = new Client({ name: "live-page", version: "1.0.0" });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  const call: Tool = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const first = (result.content as { text?: string }[])[0];
    return { refused: result.isError === true, text: first?.text ?? "", data: result.structuredContent } as Answer;
  };
  // The owner sees everything: these rows are read past the server, only for the picture at the top.
  const owner = await SqliteDatabase.open((d) => fillSqlite(d), new Rules());
  const members = await owner.select("select id, full_name, email, phone, postcode from members limit 6", 6);
  await owner.close();
  return { db, call, members };
})();

// ---- Paper ----

type Cell = string | number | boolean | null;

function table(columns: string[], rows: Cell[][], cut = 8): HTMLElement {
  const box = el("div", "scroll");
  const t = el("table");
  const numbers = columns.map((c, i) => !/id$/.test(c) && rows.some((r) => typeof r[i] === "number") && rows.every((r) => typeof r[i] === "number" || r[i] === null));
  t.append(el("thead", "", el("tr", "", ...columns.map((c, i) => el("th", numbers[i] ? "number" : "", c)))));
  const body = el("tbody");
  for (const row of rows.slice(0, cut))
    body.append(
      el(
        "tr",
        "",
        ...row.map((v, i) => {
          if (v === "[private]") return el("td", "", el("span", "bar", "private"));
          return el("td", numbers[i] ? "number" : "", numbers[i] && v !== null ? Number(v).toLocaleString("en-US") : String(v ?? ""));
        }),
      ),
    );
  t.append(body);
  box.append(t);
  if (rows.length > cut) box.append(el("p", "small", `and ${rows.length - cut} more rows`));
  return box;
}

/** Prints one line after the other, like the machine that this paper was made for. */
async function print(into: HTMLElement, node: HTMLElement) {
  const lines = [...node.querySelectorAll<HTMLElement>("tr, pre, p, h3, li")];
  into.append(node);
  if (still.matches) return;
  lines.forEach((l) => l.classList.add("wait"));
  for (const line of lines) {
    line.classList.remove("wait");
    await wait(line.tagName === "TR" ? 34 : 70);
  }
}

const TITLES: Record<string, string> = { db_list_tables: "Lists the tables", db_look_at_table: "Looks at a table", db_run_select: "Asks the database" };

function step(number: number, name: string, args: Record<string, unknown>, answer: Answer): HTMLElement {
  const box = el("article", answer.refused ? "step refused" : "step");
  box.append(el("h3", "", el("span", "count", String(number)), `${TITLES[name] ?? name}${name === "db_look_at_table" ? `: ${args.table}` : ""}`, el("code", "", name)));
  const body = el("div", "body");
  if (typeof args.sql === "string") body.append(el("pre", "", el("code", "", args.sql)));
  if (answer.refused) body.append(el("p", "no", answer.text));
  else if (name === "db_list_tables") {
    const { tables, closed: whole } = answer.data as { tables: { name: string; rows: number; columns: string[]; private: string[] }[]; closed: string[] };
    const rows: Cell[][] = tables.map((t) => [t.name, t.rows, t.columns.join(", ")]);
    whole.forEach((name) => rows.push([name, null, "[private]"]));
    body.append(table(["table", "rows", "columns"], rows));
  } else if (name === "db_look_at_table") {
    const { columns, examples } = answer.data as { columns: { name: string }[]; examples: Cell[][] };
    body.append(table(columns.map((c) => c.name), examples));
  } else {
    const { columns, rows, ms } = answer.data as { columns: string[]; rows: Cell[][]; ms: number };
    body.append(table(columns, rows), el("p", "small", `${rows.length} ${rows.length === 1 ? "row" : "rows"} in ${ms} ms`));
  }
  box.append(body);
  return box;
}

let run = 0;
async function answer(question: Question, button: HTMLElement) {
  const mine = ++run;
  document.querySelectorAll("#questions button").forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
  const paper = $("printout");
  paper.setAttribute("aria-busy", "true");
  const { call } = await ready;
  if (mine !== run) return;
  paper.replaceChildren();
  let number = 0;
  const tool: Tool = async (name, args = {}) => {
    const result = await call(name, args);
    if (mine !== run) throw new Error("another question");
    showLog();
    await print(paper, step(++number, name, args, result));
    if (mine !== run) throw new Error("another question");
    return result;
  };
  try {
    const text = await question.run(tool);
    const end = text.indexOf(". ") + 1;
    await print(paper, el("div", "answer", el("p", "", el("strong", "", text.slice(0, end)), text.slice(end))));
    paper.setAttribute("aria-busy", "false");
  } catch (error) {
    if ((error as Error).message !== "another question") throw error;
  }
}

function showLog() {
  const time = (at: string) => new Date(at).toLocaleTimeString("en-GB");
  const short = (sql: string) => (sql.length > 64 ? `${sql.slice(0, 61)}...` : sql);
  const rows = log.last(6).map((e) => el("tr", "", el("td", "", time(e.at)), el("td", e.outcome === "answered" ? "" : "no", e.outcome === "answered" ? `${e.rows} ${e.rows === 1 ? "row" : "rows"}` : e.outcome), el("td", "", e.question), el("td", "", el("code", "", short(e.sql.replace(/\s+/g, " "))))));
  $("log").replaceChildren(el("thead", "", el("tr", "", ...["time", "result", "question", "sql"].map((c) => el("th", "", c)))), el("tbody", "", ...rows));
}

// ---- The members table with its black bars ----

function showMembers(columns: string[], rows: Cell[][]) {
  const head = el("tr");
  for (const c of columns) {
    const button = el("button", "", c) as HTMLButtonElement;
    button.type = "button";
    const covered = closed.has(c);
    button.setAttribute("aria-pressed", String(covered));
    button.setAttribute("aria-label", `${c}, ${covered ? "private. Open it" : "open. Make it private"}`);
    button.addEventListener("click", async () => {
      if (closed.has(c)) closed.delete(c);
      else closed.add(c);
      rules = makeRules();
      (await ready).db.useRules(rules);
      showMembers(columns, rows);
      document.querySelector<HTMLElement>(`#members th:nth-child(${columns.indexOf(c) + 1}) button`)?.focus();
      const asked = document.querySelector<HTMLElement>("#questions button[aria-pressed=true]");
      if (asked?.dataset.members) asked.click();
    });
    head.append(el("th", "", button));
  }
  const body = el("tbody", "", ...rows.map((r) => el("tr", "", ...r.map((v, i) => el("td", "", closed.has(columns[i]!) ? el("span", "bar", String(v)) : String(v))))));
  $("members").replaceChildren(el("table", "", el("thead", "", head), body));
}

// ---- Start ----

const buttons = QUESTIONS.map((q) => {
  const button = el("button", "", q.ask) as HTMLButtonElement;
  button.type = "button";
  if (/members/.test(q.ask)) button.dataset.members = "yes";
  button.addEventListener("click", () => void answer(q, button));
  return button;
});
$("questions").append(...buttons);

async function runOwn(sql: string, words: string) {
  const { call } = await ready;
  const result = await call("db_run_select", { question: words, sql });
  showLog();
  $("own-print").replaceChildren();
  const box = step(1, "db_run_select", { sql }, result);
  box.querySelector("h3")?.remove();
  box.querySelector("pre")?.remove();
  await print($("own-print"), box);
}
$("tries").append(
  ...TRIES.map(([words, sql]) => {
    const button = el("button", "", words) as HTMLButtonElement;
    button.type = "button";
    button.addEventListener("click", () => {
      $<HTMLTextAreaElement>("sql").value = sql;
      void runOwn(sql, words);
    });
    return button;
  }),
);
$("own").addEventListener("submit", (event) => {
  event.preventDefault();
  const sql = $<HTMLTextAreaElement>("sql").value.trim();
  if (sql.length < 6) $("own-print").replaceChildren(el("p", "", "Write a SELECT first, or take one from the list."));
  else void runOwn(sql, "Typed on the live page");
});

const { members } = await ready;
showMembers(members.columns, members.rows);
void answer(QUESTIONS[0]!, buttons[0]!);
void runOwn("select * from members", "Everything about the members");
