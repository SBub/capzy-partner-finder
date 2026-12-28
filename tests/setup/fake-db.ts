import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * A made-up database for unit tests: tables are plain arrays in memory, and a query is answered from
 * them with no network. It knows only the few query words the app uses (eq, neq, in, is, not, like, order, range,
 * limit, single, maybeSingle, insert, upsert, update, and a count with `head`). A database function
 * (rpc) is answered by the function the test gives under its name; an unknown name is an error, as in
 * the real database. `defaults` are the column defaults a new row of a table gets, as the real table would give them.
 *
 * It does not enforce any database rule (locks, triggers, unique keys other than an upsert's own
 * conflict columns): those are proven by the database tests, never here.
 */
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
type RpcAnswer = unknown | { error: string; hint?: string };
export type FakeDb = {
  client: SupabaseClient;
  tables: Tables;
  /** Every database function called, in order, with its arguments. */
  rpcCalls: { name: string; args: Row }[];
};

const valueAt = (row: Row, column: string): unknown =>
  column
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        typeof value === "object" && value !== null ? (value as Row)[key] : undefined,
      row,
    );

class Query {
  private filters: ((row: Row) => boolean)[] = [];
  private sorts: { column: string; ascending: boolean }[] = [];
  private window: [number, number] | null = null;
  private one: "single" | "maybeSingle" | null = null;
  private write: {
    kind: "insert" | "upsert" | "update";
    rows: Row[];
    conflict: string[];
    ignoreDuplicates: boolean;
  } | null = null;
  private countOnly = false;

  constructor(
    private readonly rows: Row[],
    private readonly defaults: Row,
  ) {}

  select(_columns?: string, options?: { count?: string; head?: boolean }) {
    if (options?.head) this.countOnly = true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.write = { kind: "insert", rows: [rows].flat(), conflict: [], ignoreDuplicates: false };
    return this;
  }
  upsert(rows: Row | Row[], options: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.write = {
      kind: "upsert",
      rows: [rows].flat(),
      conflict: (options.onConflict ?? "").split(",").filter(Boolean),
      ignoreDuplicates: options.ignoreDuplicates === true,
    };
    return this;
  }
  update(patch: Row) {
    this.write = { kind: "update", rows: [patch], conflict: [], ignoreDuplicates: false };
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => valueAt(row, column) === value);
    return this;
  }
  neq(column: string, value: unknown) {
    this.filters.push((row) => valueAt(row, column) !== value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.filters.push((row) => values.includes(valueAt(row, column)));
    return this;
  }
  is(column: string, value: unknown) {
    this.filters.push((row) => (valueAt(row, column) ?? null) === value);
    return this;
  }
  /** Only the one form the app uses: `.not(column, "is", null)`. */
  not(column: string, _operator: "is", value: null) {
    this.filters.push((row) => (valueAt(row, column) ?? null) !== value);
    return this;
  }
  /** Only a pattern that ends with "%": the text starts with what stands before it. */
  like(column: string, pattern: string) {
    this.filters.push((row) => String(valueAt(row, column)).startsWith(pattern.replace(/%$/, "")));
    return this;
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.sorts.push({ column, ascending: options.ascending !== false });
    return this;
  }
  range(from: number, to: number) {
    this.window = [from, to];
    return this;
  }
  limit(count: number) {
    this.window = [0, count - 1];
    return this;
  }
  single() {
    this.one = "single";
    return this;
  }
  maybeSingle() {
    this.one = "maybeSingle";
    return this;
  }

  private run(): { data: unknown; error: { message: string } | null; count: number | null } {
    let found: Row[];
    if (this.write?.kind === "update") {
      found = this.rows.filter((row) => this.filters.every((f) => f(row)));
      for (const row of found) Object.assign(row, this.write.rows[0]);
    } else if (this.write) {
      found = [];
      for (const row of this.write.rows) {
        const { conflict } = this.write;
        const existing =
          conflict.length > 0
            ? this.rows.find((r) => conflict.every((c) => r[c] === row[c]))
            : undefined;
        if (existing && this.write.ignoreDuplicates) continue;
        if (existing) Object.assign(existing, row);
        else this.rows.push({ id: `row-${this.rows.length + 1}`, ...this.defaults, ...row });
        found.push(existing ?? this.rows[this.rows.length - 1]);
      }
    } else {
      found = this.rows.filter((row) => this.filters.every((f) => f(row)));
      for (const sort of [...this.sorts].reverse()) {
        found = [...found].sort((a, b) => {
          const [x, y] = [valueAt(a, sort.column), valueAt(b, sort.column)] as [
            string | number,
            string | number,
          ];
          return (x < y ? -1 : x > y ? 1 : 0) * (sort.ascending ? 1 : -1);
        });
      }
    }
    if (this.countOnly) return { data: null, error: null, count: found.length };
    if (this.window) found = found.slice(this.window[0], this.window[1] + 1);
    if (this.one === "single" && found.length !== 1)
      return { data: null, error: { message: "no single row" }, count: null };
    if (this.one) return { data: found[0] ?? null, error: null, count: null };
    return { data: found, error: null, count: null };
  }

  then<A, B>(resolve: (value: ReturnType<Query["run"]>) => A, reject?: (reason: unknown) => B) {
    return Promise.resolve()
      .then(() => this.run())
      .then(resolve, reject);
  }
}

export function fakeDb(
  tables: Tables = {},
  rpc: Record<string, (args: Row, tables: Tables) => RpcAnswer> = {},
  defaults: Record<string, Row> = {},
): FakeDb {
  const rpcCalls: FakeDb["rpcCalls"] = [];
  const client = {
    from: (table: string) => new Query((tables[table] ??= []), defaults[table] ?? {}),
    rpc: async (name: string, args: Row = {}) => {
      rpcCalls.push({ name, args });
      if (!rpc[name]) return { data: null, error: { message: `function ${name} does not exist` } };
      const answer = rpc[name](args, tables);
      if (typeof answer === "object" && answer !== null && "error" in answer) {
        const { error, hint = null } = answer as { error: unknown; hint?: string | null };
        return { data: null, error: { message: String(error), hint } };
      }
      return { data: answer, error: null };
    },
  };
  return { client: client as unknown as SupabaseClient, tables, rpcCalls };
}
