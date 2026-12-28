/**
 * A made-up database for unit tests: tables are arrays in memory, and a query filters them the way
 * the real client would. Only the few query words the code under test uses are understood; an unknown
 * one throws, so a test never passes on a filter that was quietly ignored.
 *
 * Use:
 *   const fake = vi.hoisted(() => ({ db: null as unknown }));
 *   vi.mock("@/lib/db", async (original) => ({ ...(await original<typeof import("@/lib/db")>()), db: () => fake.db }));
 *   fake.db = fakeDb({ firm: [{ id: "f1" }] });
 */
type Row = Record<string, unknown>;
type Rpc = (args: Record<string, unknown>) => unknown;

const at = (row: Row, path: string): unknown =>
  path.split(".").reduce<unknown>((value, key) => (value as Row | null | undefined)?.[key], row);

class FakeQuery implements PromiseLike<{ data: unknown; error: null; count: number | null }> {
  private filters: ((row: Row) => boolean)[] = [];
  private sort: { column: string; ascending: boolean }[] = [];
  private window: [number, number] | null = null;
  private one = false;
  private countOnly = false;
  private patch: Row | null = null;

  constructor(private rows: Row[]) {}

  select(_columns?: string, options?: { count?: string; head?: boolean }): this {
    if (options?.head) this.countOnly = true;
    return this;
  }
  update(patch: Row): this {
    this.patch = patch;
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push((row) => at(row, column) === value);
    return this;
  }
  in(column: string, values: unknown[]): this {
    this.filters.push((row) => values.includes(at(row, column)));
    return this;
  }
  is(column: string, value: null): this {
    this.filters.push((row) => (at(row, column) ?? null) === value);
    return this;
  }
  not(column: string, operator: string, value: null): this {
    if (operator !== "is" || value !== null)
      throw new Error(`fake database: not(${operator}) is not understood`);
    this.filters.push((row) => (at(row, column) ?? null) !== null);
    return this;
  }
  gt(column: string, value: number | string): this {
    this.filters.push((row) => (at(row, column) as number | string) > value);
    return this;
  }
  gte(column: string, value: number | string): this {
    this.filters.push((row) => (at(row, column) as number | string) >= value);
    return this;
  }
  order(column: string, options?: { ascending?: boolean }): this {
    this.sort.push({ column, ascending: options?.ascending ?? true });
    return this;
  }
  limit(count: number): this {
    this.window = [0, count - 1];
    return this;
  }
  range(from: number, to: number): this {
    this.window = [from, to];
    return this;
  }
  maybeSingle(): this {
    this.one = true;
    return this;
  }

  private run(): { data: unknown; error: null; count: number | null } {
    let found = this.rows.filter((row) => this.filters.every((fits) => fits(row)));
    if (this.patch) for (const row of found) Object.assign(row, this.patch);
    for (const { column, ascending } of [...this.sort].reverse()) {
      found = [...found].sort((a, b) => {
        const [x, y] = [at(a, column) as string | number, at(b, column) as string | number];
        return (x < y ? -1 : x > y ? 1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (this.countOnly) return { data: null, error: null, count: found.length };
    if (this.window) found = found.slice(this.window[0], this.window[1] + 1);
    return { data: this.one ? (found[0] ?? null) : found, error: null, count: null };
  }

  then<A = { data: unknown; error: null; count: number | null }, B = never>(
    resolve?:
      ((value: { data: unknown; error: null; count: number | null }) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(resolve, reject);
  }
}

export function fakeDb(tables: Record<string, Row[]>, rpcs: Record<string, Rpc> = {}) {
  return {
    from(table: string) {
      if (!(table in tables)) throw new Error(`fake database: no table "${table}" in this test`);
      return new FakeQuery(tables[table]);
    },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      if (!(name in rpcs)) throw new Error(`fake database: no function "${name}" in this test`);
      return { data: rpcs[name](args), error: null };
    },
  };
}
