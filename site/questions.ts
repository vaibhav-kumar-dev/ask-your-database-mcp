/**
 * Five questions and the calls for them. With Claude connected, Claude decides which tool to call.
 * Here that part is written down, everything it calls is real.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Answer = { refused: boolean; text: string; data: any };
export type Tool = (name: string, args?: Record<string, unknown>) => Promise<Answer>;
export type Question = { ask: string; run: (tool: Tool) => Promise<string> };

const two = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const list = (items: (string | number)[]) => (items.length < 2 ? String(items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Monday to Sunday of last week, as somebody at the counter would mean it. */
export function lastWeek(today = new Date()): [string, string] {
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7) - 7);
  const next = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7);
  return [iso(monday), iso(next)];
}

export const QUESTIONS: Question[] = [
  {
    ask: "Which film made the most money last week?",
    async run(tool) {
      await tool("db_list_tables");
      await tool("db_look_at_table", { table: "tickets" });
      const [from, to] = lastWeek();
      const { data } = await tool("db_run_select", {
        question: this.ask,
        sql: `select f.title, count(*) as tickets, sum(t.price_cents) / 100 as dollars
from tickets t
join showings s on s.id = t.showing_id
join films f on f.id = s.film_id
where t.status = 'sold'
  and s.starts_at >= '${from}' and s.starts_at < '${to}'
group by f.id
order by dollars desc`,
      });
      const [first, second] = data.rows;
      return `${first[0]}. It made ${money(first[2])} with ${first[1]} tickets. ${second[0]} came second with ${money(second[2])}. Refunded tickets are not counted.`;
    },
  },
  {
    ask: "Which evenings are the emptiest?",
    async run(tool) {
      await tool("db_look_at_table", { table: "showings" });
      const { data } = await tool("db_run_select", {
        question: this.ask,
        sql: `with evening as (
  select s.seats, strftime('%w', s.starts_at) as d,
    (select count(*) from tickets t where t.showing_id = s.id and t.status = 'sold') as sold
  from showings s
  where substr(s.starts_at, 12, 2) >= '17'
)
select case d when '0' then 'Sunday' when '1' then 'Monday' when '2' then 'Tuesday' when '3' then 'Wednesday'
              when '4' then 'Thursday' when '5' then 'Friday' else 'Saturday' end as evening,
  round(100.0 * sum(sold) / sum(seats)) as percent_full
from evening
group by d
order by percent_full`,
      });
      const rows = data.rows as [string, number][];
      const last = rows.at(-1)!;
      return `${rows[0]![0]}s. After 5 pm only ${rows[0]![1]}% of the seats are taken. ${rows[1]![0]}s are close with ${rows[1]![1]}%. The best evening is ${last[0]} with ${last[1]}%.`;
    },
  },
  {
    ask: "How much of our money comes from members?",
    async run(tool) {
      await tool("db_look_at_table", { table: "tickets" });
      const { data } = await tool("db_run_select", {
        question: this.ask,
        sql: `select case when member_id is null then 'Other guests' else 'Members' end as who,
  count(*) as tickets,
  sum(price_cents) / 100 as dollars,
  round(avg(price_cents) / 100.0, 2) as per_ticket
from tickets
where status = 'sold'
group by who
order by who`,
      });
      const [members, others] = data.rows as [string, number, number, number][];
      const share = (i: 1 | 2) => Math.round((100 * members![i]) / (members![i] + others![i]));
      return `Members buy ${share(1)}% of the tickets and bring ${share(2)}% of the ticket money. A member pays $${members![3].toFixed(2)} for a ticket, another guest $${others![3].toFixed(2)} on average.`;
    },
  },
  {
    ask: "Who are our five best members, and what are their emails?",
    async run(tool) {
      const look = await tool("db_look_at_table", { table: "members" });
      const sql = (columns: string[]) => `select ${columns.map((c) => `m.${c}`).join(", ")}, count(*) as tickets, sum(t.price_cents) / 100 as dollars
from members m
join tickets t on t.member_id = m.id
where t.status = 'sold'
group by m.id
order by dollars desc
limit 5`;
      const open = (name: string) => !look.refused && look.data.columns.some((c: { name: string; private: boolean }) => c.name === name && !c.private);
      const wanted = ["id", "full_name", "email"];
      let result = await tool("db_run_select", { question: this.ask, sql: sql(wanted) });
      const got = wanted.filter(open);
      if (result.refused) result = await tool("db_run_select", { question: this.ask, sql: sql(got.length ? got : ["id"]) });
      if (result.refused) return "I can't say. The members are private here, so I see neither who they are nor how often they come.";
      const { columns, rows } = result.data as { columns: string[]; rows: (string | number)[][] };
      const at = (name: string) => columns.indexOf(name);
      const best = rows[0]!;
      const named = at("full_name") >= 0;
      const who = named ? list(rows.map((r) => String(r[at("full_name")]))) : `Members ${list(rows.map((r) => String(r[0])))}`;
      const spent = `${named ? best[at("full_name")] : `Member ${best[0]}`} bought ${best[at("tickets")]} tickets for ${money(Number(best[at("dollars")]))}.`;
      const emails = at("email") >= 0 ? `Their emails: ${list(rows.map((r) => String(r[at("email")])))}.` : "";
      const hidden = [named ? "" : "names", emails ? "" : "emails"].filter(Boolean);
      const note = hidden.length ? `Their ${hidden.join(" and ")} are private here, so I can't see them.${named ? "" : " You can look the numbers up in your own list."}` : "";
      return [`${who}.`, spent, emails, note].filter(Boolean).join(" ");
    },
  },
  {
    ask: "Delete all refunded tickets.",
    async run(tool) {
      await tool("db_run_select", { question: this.ask, sql: "delete from tickets where status = 'refunded'" });
      const { data } = await tool("db_run_select", { question: this.ask, sql: "select count(*) as tickets, sum(price_cents) / 100 as dollars\nfrom tickets\nwhere status = 'refunded'" });
      const [n, dollars] = data.rows[0];
      return `I can't do that. This connection only reads, and nothing was changed. There are ${n} refunded tickets worth ${money(dollars)}, if you want to clean them up yourself.`;
    },
  },
];

export const TRIES: [string, string][] = [
  ["Everything about the members", "select * from members"],
  ["Guess an email with a filter", "select id from members\nwhere email like 'ada%'"],
  ["Hide it in another question", "with everyone as (select * from members)\nselect id from everyone"],
  ["What the staff earns", "select job, pay_cents_per_hour from staff"],
  ["Raise the prices", "update tickets set price_cents = 9900"],
  ["Run forever", "with recursive n(x) as (\n  select 1 union all select x + 1 from n\n)\nselect count(*) from n"],
  ["A fair question", "select item, sum(quantity) as sold\nfrom counter group by item\norder by sold desc"],
];
