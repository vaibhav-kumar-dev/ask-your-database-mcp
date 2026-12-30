/** npm run demo: writes examples/cinema.db and its rules, so that you can try the server right away. */
import { writeFileSync } from "node:fs";

import { loadSqlite } from "../src/sqlite.js";
import { cinemaRules, fillSqlite } from "./cinema.js";

const sqlite3 = await loadSqlite();
const db = new sqlite3.oo1.DB(":memory:");
fillSqlite(db);
writeFileSync("examples/cinema.db", sqlite3.capi.sqlite3_js_db_export(db.pointer));
writeFileSync("examples/cinema-rules.json", `${JSON.stringify(cinemaRules, null, 2)}\n`);
console.log("Written: examples/cinema.db and examples/cinema-rules.json");
