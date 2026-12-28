import { afterEach, describe, expect, it, vi } from "vitest";
import { locatePostcodes, postcodesInCity, resolveCity, type Place } from "./postcodes";

let asked: { url: URL; body: { postcodes: string[] } | null }[] = [];
function lookup(
  reply: (url: URL, body: { postcodes: string[] } | null) => { status?: number; body?: unknown },
) {
  asked = [];
  vi.stubGlobal("fetch", async (input: string, init?: { body?: string }) => {
    const url = new URL(input);
    const body = init?.body ? JSON.parse(init.body) : null;
    asked.push({ url, body });
    const { status = 200, body: answer = {} } = reply(url, body);
    return new Response(JSON.stringify(answer), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
}
afterEach(() => vi.unstubAllGlobals());

const place = (o: Partial<Place> = {}): Place => ({
  code: "testplace0001",
  name_1: "Madeupton",
  local_type: "Town",
  county_unitary: null,
  district_borough: "Invented District",
  latitude: 51.5,
  longitude: -1.5,
  min_eastings: 1000,
  min_northings: 2000,
  max_eastings: 4000,
  max_northings: 6000,
  ...o,
});

describe("finding the typed city", () => {
  it("an unknown name is null, and no districts are asked for", async () => {
    lookup(() => ({ body: { result: null } }));
    expect(await resolveCity("Nowhereville")).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("the box is widened by the margin on every side, and only districts whose centre is inside it are kept, in order", async () => {
    lookup((url) =>
      url.pathname === "/places"
        ? { body: { result: [place()] } }
        : {
            body: {
              result: [
                { outcode: "ZZ2", eastings: 2500, northings: 4000 },
                { outcode: "ZZ1", eastings: 900, northings: 1900 }, // inside only thanks to the margin
                { outcode: "ZZ9", eastings: 4101, northings: 4000 }, // one metre outside the widened box
                { outcode: "ZZ8", eastings: 2500, northings: 6101 },
              ],
            },
          },
    );
    const city = await resolveCity("  madeupton ", undefined, 100);
    expect(city).toMatchObject({
      name: "Madeupton",
      type: "Town",
      county: "Invented District",
      lat: 51.5,
      lon: -1.5,
      box: { minE: 900, minN: 1900, maxE: 4100, maxN: 6100 },
      outcodes: ["ZZ1", "ZZ2"],
      sourceUrl: "https://api.postcodes.io/places/testplace0001",
    });
    expect(asked[0].url.searchParams.get("q")).toBe("madeupton");
  });

  it("without a margin the box is the place's own", async () => {
    lookup((url) =>
      url.pathname === "/places"
        ? { body: { result: [place({ county_unitary: "Madeupshire" })] } }
        : { body: { result: [{ outcode: "ZZ1", eastings: 900, northings: 1900 }] } },
    );
    const city = await resolveCity("Madeupton");
    expect(city?.box).toEqual({ minE: 1000, minN: 2000, maxE: 4000, maxN: 6000 });
    expect(city?.outcodes).toEqual([]);
    expect(city?.county).toBe("Madeupshire");
  });

  it("districts are asked for around the centre, as far as the corner of the box and never further than 25 km", async () => {
    lookup((url) =>
      url.pathname === "/places" ? { body: { result: [place()] } } : { body: { result: [] } },
    );
    await resolveCity("Madeupton");
    // The box is 3000 by 4000 metres: its corner is 2500 metres from the centre.
    expect(asked[1].url.searchParams.get("radius")).toBe("2500");
    lookup((url) =>
      url.pathname === "/places"
        ? { body: { result: [place({ max_eastings: 91_000, max_northings: 92_000 })] } }
        : { body: { result: [] } },
    );
    await resolveCity("Madeupton");
    expect(asked[1].url.searchParams.get("radius")).toBe("25000");
  });

  it("no district near the place (404) is a city with no districts, not an error", async () => {
    lookup((url) =>
      url.pathname === "/places" ? { body: { result: [place()] } } : { status: 404 },
    );
    expect((await resolveCity("Madeupton"))?.outcodes).toEqual([]);
  });
});

describe("where postcodes are", () => {
  const answer = (
    body: { postcodes: string[] } | null,
    at: (postcode: string) => { eastings: number | null; northings: number | null } | null,
  ) => ({
    body: { result: (body?.postcodes ?? []).map((query) => ({ query, result: at(query) })) },
  });

  it("gives the grid position, and null for a postcode nobody knows or without a position", async () => {
    lookup((_url, body) =>
      answer(body, (p) =>
        p === "ZA1 1AA"
          ? { eastings: 10, northings: 20 }
          : p === "ZA1 1AB"
            ? { eastings: null, northings: null }
            : null,
      ),
    );
    const found = await locatePostcodes(["ZA1 1AA", "ZA1 1AB", "ZA1 1AC"]);
    expect([...found]).toEqual([
      ["ZA1 1AA", { e: 10, n: 20 }],
      ["ZA1 1AB", null],
      ["ZA1 1AC", null],
    ]);
  });

  it("asks 100 at a time, each postcode once, and remembers the answers", async () => {
    lookup((_url, body) => answer(body, () => ({ eastings: 1, northings: 1 })));
    const many = Array.from({ length: 150 }, (_, i) => `ZB${i} 1AA`);
    await locatePostcodes([...many, many[0], many[1]]);
    expect(asked.map((a) => a.body?.postcodes.length)).toEqual([100, 50]);
    await locatePostcodes([many[3], "ZB999 1AA"]);
    expect(asked.at(-1)?.body?.postcodes).toEqual(["ZB999 1AA"]);
    expect(asked).toHaveLength(3);
  });

  it("in the city: only postcodes located inside the box, edges included; an unknown postcode is out", async () => {
    const box = { minE: 0, minN: 0, maxE: 100, maxN: 100 };
    const positions: Record<string, [number, number]> = {
      "ZC1 1AA": [50, 50],
      "ZC1 1AB": [100, 0],
      "ZC1 1AC": [101, 50],
      "ZC1 1AD": [50, -1],
    };
    lookup((_url, body) =>
      answer(body, (p) =>
        positions[p] ? { eastings: positions[p][0], northings: positions[p][1] } : null,
      ),
    );
    const inside = await postcodesInCity(
      ["ZC1 1AA", "ZC1 1AB", "ZC1 1AC", "ZC1 1AD", "ZC1 1ZZ"],
      box,
    );
    expect([...inside]).toEqual(["ZC1 1AA", "ZC1 1AB"]);
  });
});
