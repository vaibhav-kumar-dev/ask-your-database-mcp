/**
 * Ferris Street Cinema: made-up data for a small cinema with three screens.
 * The dates follow the day you open it, and the numbers come out the same every time.
 */
import type { RulesFile } from "../src/rules.js";

export const cinemaRules: RulesFile = {
  about: {
    films: "The films on the programme.",
    showings: "One row for each time a film is shown.",
    tickets: "One row per ticket. price_cents is what the guest paid. Refunded tickets keep their row.",
    counter: "Popcorn, drinks and sweets sold at the counter.",
    members: "People with a member card.",
    staff: "Who works here and what they earn.",
  },
  private: { members: ["full_name", "email", "phone"], staff: "*" },
  maxRows: 200,
  timeoutMs: 5000,
};

export const SCHEMA = `
create table films (id integer primary key, title text not null, minutes integer not null, genre text not null, certificate text not null);
create table showings (id integer primary key, film_id integer not null references films(id), screen integer not null, starts_at text not null, seats integer not null);
create table members (id integer primary key, full_name text not null, email text not null, phone text not null, postcode text not null, joined_on text not null);
create table tickets (id integer primary key, showing_id integer not null references showings(id), member_id integer references members(id), kind text not null, price_cents integer not null, sold_at text not null, status text not null);
create table counter (id integer primary key, sold_at text not null, item text not null, quantity integer not null, price_cents integer not null);
create table staff (id integer primary key, full_name text not null, job text not null, pay_cents_per_hour integer not null, bank_account text not null);
create index tickets_showing on tickets(showing_id);
create index tickets_member on tickets(member_id);`;

const FILMS: [string, number, string, string, number][] = [
  // title, minutes, genre, certificate, how much people like it
  ["Otter Season", 94, "Family", "U", 1.25],
  ["Nine Miles of Rain", 128, "Drama", "12", 0.8],
  ["My Aunt the Spy", 107, "Comedy", "PG", 1.15],
  ["Midnight at the Tram Depot", 116, "Thriller", "15", 1.0],
  ["Paper Planets", 88, "Animation", "U", 1.05],
  ["The Last Vending Machine", 101, "Comedy", "12", 0.62],
  ["Saltwater Waltz", 134, "Romance", "PG", 0.72],
  ["Static on Channel Six", 97, "Horror", "18", 0.9],
];
const FIRST = ["Ada", "Bram", "Celia", "Dev", "Edie", "Farid", "Greta", "Hugo", "Ines", "Jonas", "Kavya", "Leo", "Maeve", "Niko", "Orla", "Pia", "Ravi", "Sana", "Theo", "Uma", "Vera", "Wes", "Yara", "Zeke"];
const LAST = ["Abbott", "Birch", "Castell", "Dunmore", "Ekwall", "Fenn", "Garrow", "Hale", "Iverson", "Joyce", "Kettle", "Lunn", "Marsh", "Nolan", "Oakes", "Pryce", "Quill", "Rusk", "Sethi", "Tamm"];
const ITEMS: [string, number, number][] = [["Popcorn, salted", 450, 5], ["Popcorn, sweet", 450, 4], ["Cola", 320, 4], ["Water", 220, 2], ["Tea", 240, 2], ["Chocolate raisins", 380, 2], ["Nachos", 620, 1.5]];
// Monday to Sunday
const WEEK = [0.42, 0.36, 0.55, 0.5, 0.82, 1, 0.78];

export type Insert = (table: string, rows: (string | number | null)[][]) => void;

export function cinemaData(insert: Insert, today = new Date(), weeks = 9): void {
  let seed = 20261;
  const chance = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(list: T[]): T => list[Math.floor(chance() * list.length)]!;
  const two = (n: number) => String(n).padStart(2, "0");
  const day = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

  insert("films", FILMS.map(([title, minutes, genre, certificate], i) => [i + 1, title, minutes, genre, certificate]));
  insert("staff", ["Manager", "Projection", "Front desk", "Front desk", "Counter", "Counter", "Cleaning"].map((job, i) => [i + 1, `${pick(FIRST)} ${pick(LAST)}`, job, [2650, 2100, 1540, 1490, 1420, 1420, 1450][i]!, `DEMO-${1000 + i * 137}`]));

  const members: (string | number)[][] = [];
  const cards: number[] = []; // Somebody who comes often is in here more often.
  for (let i = 1; i <= 320; i++) {
    const first = FIRST[(i * 7) % 24]!;
    const last = LAST[(i * 11 + Math.floor(i / 24)) % 20]!;
    cards.push(...Array<number>(2 + Math.floor(Math.pow(chance(), 3) * 5)).fill(i));
    const joined = new Date(today);
    joined.setDate(joined.getDate() - 70 - Math.floor(chance() * 900));
    members.push([i, `${first} ${last}`, `${first}.${last}${i}@example.com`.toLowerCase(), `555-01${two(i % 100)}`, `FS${1 + (i % 6)}`, day(joined)]);
  }
  insert("members", members);

  const showings: (string | number)[][] = [];
  const tickets: (string | number | null)[][] = [];
  const counter: (string | number)[][] = [];
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - weeks * 7);
  const seats = [120, 84, 46];
  for (let d = 0; d < weeks * 7; d++) {
    const date = new Date(start);
    date.setDate(start.getDate() + d);
    const crowd = WEEK[(date.getDay() + 6) % 7]!;
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    for (let screen = 1; screen <= 3; screen++) {
      for (const hour of weekend ? [11, 14, 17, 20] : [14, 17, 20]) {
        const film = Math.floor(chance() * FILMS.length);
        const liked = FILMS[film]![4];
        const id = showings.length + 1;
        const room = seats[screen - 1]!;
        showings.push([id, film + 1, screen, `${day(date)} ${two(hour)}:${screen === 2 ? "30" : "00"}`, room]);
        const evening = hour >= 17 ? 1 : 0.55;
        const sold = Math.min(room, Math.round(room * crowd * liked * evening * (0.55 + chance() * 0.35)));
        for (let n = 0; n < sold; n++) {
          const member = chance() < 0.24 ? pick(cards) : null;
          const kind = member ? "member" : pick(FILMS[film]![3] === "U" ? ["adult", "adult", "child", "child", "senior"] : ["adult", "adult", "adult", "adult", "senior"]);
          const price = { member: 850, adult: 1150, child: 750, senior: 900 }[kind]!;
          const before = new Date(date);
          before.setDate(before.getDate() - Math.floor(chance() * chance() * 6));
          tickets.push([tickets.length + 1, id, member, kind, price, `${day(before)} ${two(9 + Math.floor(chance() * 12))}:${two(Math.floor(chance() * 60))}`, chance() < 0.018 ? "refunded" : "sold"]);
        }
        for (let n = 0; n < sold * 0.33; n++) {
          const [item, price] = pick(ITEMS.flatMap((x) => Array<(typeof ITEMS)[number]>(Math.round(x[2] * 2)).fill(x)));
          counter.push([counter.length + 1, `${day(date)} ${two(hour)}:${two(Math.floor(chance() * 40))}`, item, chance() < 0.2 ? 2 : 1, price]);
        }
      }
    }
  }
  insert("showings", showings);
  insert("tickets", tickets);
  insert("counter", counter);
}

/** Fills an open SQLite database from the sqlite-wasm package. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function fillSqlite(db: any, today = new Date()): void {
  db.exec(SCHEMA);
  db.exec("begin");
  cinemaData((table, rows) => {
    const statement = db.prepare(`insert into ${table} values (${rows[0]!.map(() => "?").join(",")})`);
    for (const row of rows) statement.bind(row).stepReset();
    statement.finalize();
  }, today);
  db.exec("commit");
}
