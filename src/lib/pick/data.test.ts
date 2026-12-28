import { describe, expect, it } from "vitest";
import { allRows, chunks } from "./data";

const page = (count: number, start = 0) =>
  Array.from({ length: count }, (_, i) => ({ n: start + i }));

describe("reading every row of a long table", () => {
  it("asks for the next 1000 until a page comes back short, so nothing is cut off", async () => {
    const asked: [number, number][] = [];
    const rows = await allRows(async (from, to) => {
      asked.push([from, to]);
      return { data: page(from === 2000 ? 5 : 1000, from), error: null };
    });
    expect(asked).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
    expect(rows).toHaveLength(2005);
    expect(rows[2004]).toEqual({ n: 2004 });
  });

  it("exactly 1000 rows: one more request finds the end", async () => {
    let requests = 0;
    const rows = await allRows(async (from) => {
      requests += 1;
      return { data: from === 0 ? page(1000) : [], error: null };
    });
    expect(rows).toHaveLength(1000);
    expect(requests).toBe(2);
  });

  it("an empty table and a null answer are both no rows", async () => {
    expect(await allRows(async () => ({ data: [], error: null }))).toEqual([]);
    expect(await allRows(async () => ({ data: null, error: null }))).toEqual([]);
  });

  it("a database error is thrown with its message, never returned as fewer rows", async () => {
    await expect(
      allRows(async (from) =>
        from === 0
          ? { data: page(1000), error: null }
          : { data: null, error: { message: "made-up failure" } },
      ),
    ).rejects.toThrow("made-up failure");
  });
});

describe("splitting a long list of ids into requests", () => {
  it("keeps every item once and in order", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([1, 2], 2)).toEqual([[1, 2]]);
    expect(chunks([], 2)).toEqual([]);
  });

  it("is 100 at a time unless told otherwise", () => {
    const parts = chunks(page(250));
    expect(parts.map((p) => p.length)).toEqual([100, 100, 50]);
  });
});
