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

const parentOf = (column: string): string => column.split(".").slice(0, -1).join(".");

/** The joined tables a select marks as required: "a, firm!inner(fact!inner(key))" gives firm and firm.fact. */
function innerJoins(columns: string): string[] {
  const paths: string[] = [];
  const open: string[] = [];
  for (const part of columns.matchAll(/(\w+)(!inner)?\s*\(|\)/g)) {
    if (part[0] === ")") open.pop();
    else {
      open.push(part[1]);
      if (part[2]) paths.push(open.join("."));
    }
  }
  return paths;
}

class FakeQuery implements PromiseLike<{ data: unknown; error: null; count: number | null }> {
  private filters: { column: string; fits: (value: unknown) => boolean }[] = [];
  private inner: string[] = [];
  private sort: { column: string; ascending: boolean }[] = [];
  private window: [number, number] | null = null;
  private one = false;
  private countOnly = false;
  private patch: Row | null = null;

  constructor(private rows: Row[]) {}

  select(columns?: string, options?: { count?: string; head?: boolean }): this {
    if (options?.head) this.countOnly = true;
    this.inner = innerJoins(columns ?? "");
    return this;
  }
  private where(column: string, fits: (value: unknown) => boolean): this {
    this.filters.push({ column, fits });
    return this;
  }
  /**
   * A joined table that holds many rows per row (an array here) follows the real rule for a required
   * join: the row is kept when at least one joined row passes every filter on that table together.
   * A filter through such a join that the select did not mark `!inner` throws: the real database
   * would keep the row, so the filter would be quietly ignored.
   */
  private fits(row: Row): boolean {
    const own = this.filters.filter(({ column }) => !Array.isArray(at(row, parentOf(column))));
    if (!own.every(({ column, fits }) => fits(at(row, column)))) return false;
    const joined = this.filters.filter((filter) => !own.includes(filter));
    for (const { column } of joined)
      if (!this.inner.includes(parentOf(column)))
        throw new Error(`fake database: ${column} filters a joined table that is not !inner`);
    return this.inner.every((path) => {
      const value = at(row, path);
      if (!Array.isArray(value)) return (value ?? null) !== null;
      const about = joined.filter(({ column }) => parentOf(column) === path);
      return (value as Row[]).some((child) =>
        about.every(({ column, fits }) => fits(child[column.slice(path.length + 1)])),
      );
    });
  }
  update(patch: Row): this {
    this.patch = patch;
    return this;
  }
  eq(column: string, value: unknown): this {
    return this.where(column, (found) => found === value);
  }
  in(column: string, values: unknown[]): this {
    return this.where(column, (found) => values.includes(found));
  }
  is(column: string, value: null): this {
    return this.where(column, (found) => (found ?? null) === value);
  }
  not(column: string, operator: string, value: null): this {
    if (operator !== "is" || value !== null)
      throw new Error(`fake database: not(${operator}) is not understood`);
    return this.where(column, (found) => (found ?? null) !== null);
  }
  gt(column: string, value: number | string): this {
    return this.where(column, (found) => (found as number | string) > value);
  }
  gte(column: string, value: number | string): this {
    return this.where(column, (found) => (found as number | string) >= value);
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
    let found = this.rows.filter((row) => this.fits(row));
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
