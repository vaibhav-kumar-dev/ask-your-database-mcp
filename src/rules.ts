/** What the owner of the database decides, in one small file. */
export type RulesFile = {
  /** What a table holds, in plain words. It helps the model to pick the right one. */
  about?: Record<string, string>;
  /** Columns that nobody can ask for. "*" covers the whole table. */
  private?: Record<string, string[] | "*">;
  /** The most rows that one question gets back. */
  maxRows?: number;
  /** A question that takes longer is stopped. */
  timeoutMs?: number;
};

const key = (name: string) => name.toLowerCase();

export class Rules {
  readonly maxRows: number;
  readonly timeoutMs: number;
  private readonly covered = new Map<string, Set<string> | "*">();
  private readonly words = new Map<string, string>();

  constructor(file: RulesFile = {}) {
    this.maxRows = Math.min(Math.max(1, file.maxRows ?? 200), 1000);
    this.timeoutMs = Math.max(100, file.timeoutMs ?? 10_000);
    for (const [table, columns] of Object.entries(file.private ?? {}))
      this.covered.set(key(table), columns === "*" ? "*" : new Set(columns.map(key)));
    for (const [table, text] of Object.entries(file.about ?? {})) this.words.set(key(table), text);
  }

  about(table: string): string {
    return this.words.get(key(table)) ?? "";
  }
  tableIsPrivate(table: string): boolean {
    return this.covered.get(key(table)) === "*";
  }
  columnIsPrivate(table: string, column: string): boolean {
    const columns = this.covered.get(key(table));
    return columns === "*" || (columns?.has(key(column)) ?? false);
  }
  /** Names in the rules that the database does not have. A typing mistake here would leave a column open. */
  unknown(tables: { name: string; columns: { name: string }[] }[]): string[] {
    const missing: string[] = [];
    for (const [table, columns] of this.covered) {
      const found = tables.find((t) => key(t.name) === table);
      if (!found) missing.push(table);
      else if (columns !== "*") for (const c of columns) if (!found.columns.some((x) => key(x.name) === c)) missing.push(`${table}.${c}`);
    }
    return missing;
  }
}
