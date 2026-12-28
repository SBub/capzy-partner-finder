/**
 * postcodes.io: free public lookup of UK places and postcodes, no key.
 * Docs: https://postcodes.io/docs/api/
 * - GET /places?q=      places from Ordnance Survey Open Names, each with a bounding box on the national grid
 * - GET /outcodes       postcode districts near a point (radius up to 25 km, up to 100 results)
 * - POST /postcodes     up to 100 postcodes per request, each with its grid position
 * Limits of the method: the boundary of a city is its bounding box, a rectangle, so a suburb in a corner
 * of the box counts as "in the city". Two places with the same name and type: the larger one is taken.
 */
import { fetchJson } from "./http";

const API = "https://api.postcodes.io";

export type Box = { minE: number; minN: number; maxE: number; maxN: number };
export type City = {
  name: string;
  type: string;
  county: string | null;
  lat: number;
  lon: number;
  box: Box;
  /** Postcode districts whose centre lies inside the box. */
  outcodes: string[];
  sourceUrl: string;
};

export type Place = {
  code: string;
  name_1: string;
  local_type: string;
  county_unitary: string | null;
  district_borough: string | null;
  latitude: number;
  longitude: number;
  min_eastings: number;
  min_northings: number;
  max_eastings: number;
  max_northings: number;
};

const TYPE_RANK = ["City", "Town", "Suburban Area", "Village", "Hamlet", "Other Settlement"];
const area = (p: Place) => (p.max_eastings - p.min_eastings) * (p.max_northings - p.min_northings);

/** The place the person most likely means: exact name, a city before a town before a village, then the largest. */
export function pickPlace(places: Place[], typed: string): Place | null {
  const want = typed.trim().toLowerCase().replace(/\s+/g, " ");
  const rank = (p: Place) => {
    const i = TYPE_RANK.indexOf(p.local_type);
    return i < 0 ? TYPE_RANK.length : i;
  };
  return (
    places
      .filter((p) => p.name_1?.toLowerCase() === want && p.max_eastings > p.min_eastings)
      .sort((a, b) => rank(a) - rank(b) || area(b) - area(a))[0] ?? null
  );
}

export const inBox = (pt: { e: number; n: number }, b: Box) =>
  pt.e >= b.minE && pt.e <= b.maxE && pt.n >= b.minN && pt.n <= b.maxN;

type Outcode = { outcode: string; eastings: number; northings: number };

export async function resolveCity(
  typed: string,
  deadline?: number,
  marginMeters = 0,
): Promise<City | null> {
  const places = await fetchJson<{ result: Place[] | null }>(
    `${API}/places?q=${encodeURIComponent(typed.trim())}&limit=100`,
    {
      label: "postcodes.io places",
      deadline,
    },
  );
  const place = pickPlace(places.data?.result ?? [], typed);
  if (!place) return null;
  const box = {
    minE: place.min_eastings - marginMeters,
    minN: place.min_northings - marginMeters,
    maxE: place.max_eastings + marginMeters,
    maxN: place.max_northings + marginMeters,
  };
  const halfDiagonal = Math.ceil(Math.hypot(box.maxE - box.minE, box.maxN - box.minN) / 2);
  const near = await fetchJson<{ result: Outcode[] | null }>(
    `${API}/outcodes?lon=${place.longitude}&lat=${place.latitude}&radius=${Math.min(25_000, halfDiagonal)}&limit=100`,
    { label: "postcodes.io outcodes", allow: [404], deadline },
  );
  const outcodes = (near.data?.result ?? [])
    .filter((o) => inBox({ e: o.eastings, n: o.northings }, box))
    .map((o) => o.outcode)
    .sort();
  return {
    name: place.name_1,
    type: place.local_type,
    county: place.county_unitary ?? place.district_borough,
    lat: place.latitude,
    lon: place.longitude,
    box,
    outcodes,
    sourceUrl: `${API}/places/${place.code}`,
  };
}

const known = new Map<string, { e: number; n: number } | null>();

/** Grid position of each postcode, or null when the postcode is unknown. Answers are remembered. */
export async function locatePostcodes(
  postcodes: string[],
  deadline?: number,
): Promise<Map<string, { e: number; n: number } | null>> {
  const todo = [...new Set(postcodes)].filter((p) => !known.has(p));
  for (let i = 0; i < todo.length; i += 100) {
    const batch = todo.slice(i, i + 100);
    const res = await fetchJson<{
      result: {
        query: string;
        result: { eastings: number | null; northings: number | null } | null;
      }[];
    }>(`${API}/postcodes?filter=postcode,eastings,northings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postcodes: batch }),
      label: "postcodes.io postcodes",
      deadline,
    });
    for (const r of res.data?.result ?? []) {
      const pt =
        r.result && r.result.eastings != null && r.result.northings != null
          ? { e: r.result.eastings, n: r.result.northings }
          : null;
      known.set(r.query, pt);
    }
  }
  return new Map(postcodes.map((p) => [p, known.get(p) ?? null]));
}

/** Which of these postcodes lie inside the city. Unknown postcodes are out: we could not confirm them. */
export async function postcodesInCity(
  postcodes: string[],
  box: Box,
  deadline?: number,
): Promise<Set<string>> {
  const located = await locatePostcodes(postcodes, deadline);
  return new Set(
    postcodes.filter((p) => {
      const pt = located.get(p);
      return !!pt && inBox(pt, box);
    }),
  );
}
