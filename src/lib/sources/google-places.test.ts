import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  freshPlace,
  googleCalls,
  searchAccountants,
  searchByName,
  toPlaceResult,
} from "./google-places";

type Request = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
};
let requests: Request[] = [];

function google(reply: (request: Request) => { status?: number; body?: unknown }) {
  requests = [];
  vi.stubGlobal(
    "fetch",
    async (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string },
    ) => {
      const request = {
        url: String(url),
        method: init?.method ?? "GET",
        headers: init?.headers ?? {},
        body: init?.body ? JSON.parse(init.body) : null,
      };
      requests.push(request);
      const { status = 200, body = {} } = reply(request);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    },
  );
}

const raw = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  displayName: { text: `Made-Up Practice ${id}` },
  addressComponents: [
    { longText: "zz1 1zz", types: ["postal_code"] },
    { longText: "Madeupton", types: ["postal_town"] },
  ],
  ...o,
});

beforeEach(() => {
  vi.stubEnv("GOOGLE_PLACES_API_KEY", "made-up-key");
  googleCalls.textSearch = googleCalls.details = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  googleCalls.textSearch = googleCalls.details = 0;
});

describe("one listing as the rest of the code sees it", () => {
  it("a listing with nothing but an id is still a listing, open by default", () => {
    expect(toPlaceResult({ id: "TESTPLACE-1" })).toEqual({
      placeId: "TESTPLACE-1",
      name: "",
      postcode: null,
      area: null,
      websiteUrl: null,
      domain: null,
      phone: null,
      mapsUrl: null,
      operating: true,
    });
  });

  it("only a listing that says it is closed counts as closed", () => {
    expect(toPlaceResult(raw("a", { businessStatus: "OPERATIONAL" })).operating).toBe(true);
    expect(toPlaceResult(raw("a", { businessStatus: "CLOSED_PERMANENTLY" })).operating).toBe(false);
    expect(toPlaceResult(raw("a", { businessStatus: "CLOSED_TEMPORARILY" })).operating).toBe(false);
  });

  it("the area is the post town, or the locality when there is no post town", () => {
    expect(toPlaceResult(raw("a")).area).toBe("Madeupton");
    expect(
      toPlaceResult(
        raw("a", {
          addressComponents: [{ longText: "Inventedby", types: ["locality", "political"] }],
        }),
      ).area,
    ).toBe("Inventedby");
  });
});

describe("searching for accounting businesses", () => {
  it("asks for accounting businesses in the UK only, 20 a page, and counts one billable request", async () => {
    google(() => ({ body: { places: [raw("a"), raw("b")], nextPageToken: "next-1" } }));
    const page = await searchAccountants("accountant Madeupton", null);
    expect(page.places.map((p) => p.placeId)).toEqual(["a", "b"]);
    expect(page).toMatchObject({ nextPageToken: "next-1", expired: false });
    expect(requests[0].body).toEqual({
      textQuery: "accountant Madeupton",
      includedType: "accounting",
      strictTypeFiltering: true,
      regionCode: "GB",
      pageSize: 20,
    });
    expect(requests[0].headers["X-Goog-Api-Key"]).toBe("made-up-key");
    expect(googleCalls).toEqual({ textSearch: 1, details: 0 });
  });

  it("the next page is asked for with the token; no more pages is null", async () => {
    google(() => ({ body: { places: [] } }));
    const page = await searchAccountants("accountant Madeupton", "next-1");
    expect(requests[0].body?.pageToken).toBe("next-1");
    expect(page).toEqual({ places: [], nextPageToken: null, expired: false });
  });

  it("a page token Google no longer accepts ends this query quietly", async () => {
    google(() => ({ status: 400 }));
    expect(await searchAccountants("accountant Madeupton", "old-token")).toEqual({
      places: [],
      nextPageToken: null,
      expired: true,
    });
  });

  it("the same refusal on a first page is a real error", async () => {
    google(() => ({ status: 400 }));
    await expect(searchAccountants("accountant Madeupton", null)).rejects.toThrow(
      "Google Places text search: HTTP 400",
    );
  });
});

describe("the details of one listing, loaded now", () => {
  it("without the key nothing is asked and nothing is counted", async () => {
    vi.stubEnv("GOOGLE_PLACES_API_KEY", "");
    google(() => ({ body: raw("a") }));
    expect(await freshPlace("TESTPLACE-1")).toBeNull();
    expect(requests).toEqual([]);
    expect(googleCalls.details).toBe(0);
  });

  it("returns the listing and counts one billable request", async () => {
    google(() => ({
      body: raw("TESTPLACE/1", {
        websiteUri: "https://www.made-up-practice.example/contact",
        nationalPhoneNumber: "made-up number",
      }),
    }));
    const place = await freshPlace("TESTPLACE/1");
    expect(place).toMatchObject({
      placeId: "TESTPLACE/1",
      postcode: "ZZ1 1ZZ",
      websiteUrl: "https://www.made-up-practice.example/contact",
      domain: "made-up-practice.example",
      phone: "made-up number",
    });
    expect(requests[0].url).toBe("https://places.googleapis.com/v1/places/TESTPLACE%2F1");
    expect(googleCalls).toEqual({ textSearch: 0, details: 1 });
  });

  it("a listing that is gone (404) is null", async () => {
    google(() => ({ status: 404 }));
    expect(await freshPlace("TESTPLACE-1")).toBeNull();
  });
});

describe("looking one business up by name", () => {
  it("asks for at most 5 results and never for the phone or the website, which are billed at the highest rate", async () => {
    google(() => ({ body: { places: [raw("a")] } }));
    const found = await searchByName("Made-Up Practice ZZ1 1ZZ");
    expect(found.map((p) => [p.placeId, p.postcode])).toEqual([["a", "ZZ1 1ZZ"]]);
    expect(requests[0].body).toEqual({
      textQuery: "Made-Up Practice ZZ1 1ZZ",
      regionCode: "GB",
      pageSize: 5,
    });
    const mask = requests[0].headers["X-Goog-FieldMask"];
    expect(mask).toBe(
      "places.id,places.displayName,places.addressComponents,places.businessStatus",
    );
    expect(googleCalls.textSearch).toBe(1);
  });

  it("no result is an empty list", async () => {
    google(() => ({ body: {} }));
    expect(await searchByName("Made-Up Practice ZZ1 1ZZ")).toEqual([]);
  });
});
