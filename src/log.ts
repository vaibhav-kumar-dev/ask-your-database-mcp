import type { Rows } from "./database.js";

export type Entry = {
  at: string;
  /** What the person wanted to know, in their words. */
  question: string;
  sql: string;
  outcome: "answered" | "refused" | "failed";
  rows: number;
  ms: number;
  note: string;
};

/** Every question that reached the database, also the refused ones. Answers are not kept, only their size. */
export class QuestionLog {
  private readonly entries: Entry[] = [];
  constructor(private readonly write?: (line: string) => void) {}

  add(question: string, sql: string, result: Rows | { refused: string } | { failed: string }): Entry {
    const base = { at: new Date().toISOString(), question, sql };
    const entry: Entry =
      "refused" in result
        ? { ...base, outcome: "refused", rows: 0, ms: 0, note: result.refused }
        : "failed" in result
          ? { ...base, outcome: "failed", rows: 0, ms: 0, note: result.failed }
          : { ...base, outcome: "answered", rows: result.rows.length, ms: result.ms, note: result.more ? "There were more rows than it may show." : "" };
    this.entries.push(entry);
    if (this.entries.length > 500) this.entries.shift();
    this.write?.(JSON.stringify(entry));
    return entry;
  }
  last(count: number): Entry[] {
    return this.entries.slice(-count).reverse();
  }
}
