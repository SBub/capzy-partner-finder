/**
 * Google Places API (New), Text Search and Place Details.
 * Docs: https://developers.google.com/maps/documentation/places/web-service/text-search
 * Storage rules: https://developers.google.com/maps/documentation/places/web-service/policies
 *   Only the place ID may be kept. Name, address, phone and website must not be saved, so everything
 *   returned here is used in memory during the search and then thrown away. To show or use those details
 *   later, call freshPlace(placeId) again. Anything shown from it needs the "Google Maps" attribution.
 * Limits: 20 results per page, at most 60 per query. Website and phone are billed at the highest rate
 * of Text Search, so the number of queries per city is capped in the search settings.
 */
import { domainOf, normalisePostcode } from "@/lib/search/address";
import { fetchJson, HttpError } from "./http";

const API = "https://places.googleapis.com/v1";

export type PlaceResult = {
  placeId: string;
  name: string;
  postcode: string | null;
  /** Town or district as Google gives it. */
  area: string | null;
  websiteUrl: string | null;
  /** Null when the website is a shared site such as a social network. */
  domain: string | null;
  phone: string | null;
  mapsUrl: string | null;
  operating: boolean;
};

type RawPlace = {
  id: string;
  displayName?: { text?: string };
  addressComponents?: { longText?: string; types?: string[] }[];
  websiteUri?: string;
  nationalPhoneNumber?: string;
  googleMapsUri?: string;
  businessStatus?: string;
};

const FIELDS = [
  "id",
  "displayName",
  "addressComponents",
  "websiteUri",
  "nationalPhoneNumber",
  "googleMapsUri",
  "businessStatus",
];

/** How many billable requests this process has made. The search moves these numbers into its saved progress. */
export const googleCalls = { textSearch: 0, details: 0 };

export function googlePlacesKey(): string {
  return (process.env.GOOGLE_PLACES_API_KEY ?? "").trim();
}

export function toPlaceResult(p: RawPlace): PlaceResult {
  const part = (type: string) =>
    p.addressComponents?.find((c) => c.types?.includes(type))?.longText ?? null;
  return {
    placeId: p.id,
    name: p.displayName?.text ?? "",
    postcode: normalisePostcode(part("postal_code")),
    area: part("postal_town") ?? part("locality"),
    websiteUrl: p.websiteUri ?? null,
    domain: domainOf(p.websiteUri),
    phone: p.nationalPhoneNumber ?? null,
    mapsUrl: p.googleMapsUri ?? null,
    operating: !p.businessStatus || p.businessStatus === "OPERATIONAL",
  };
}

/**
 * One page of accounting businesses for a text query. `expired` is true when Google no longer accepts
 * the page token (they live for a short time): the caller moves on to the next query.
 */
export async function searchAccountants(
  textQuery: string,
  pageToken: string | null,
  deadline?: number,
): Promise<{ places: PlaceResult[]; nextPageToken: string | null; expired: boolean }> {
  const body: Record<string, unknown> = {
    textQuery,
    includedType: "accounting",
    strictTypeFiltering: true,
    regionCode: "GB",
    pageSize: 20,
  };
  if (pageToken) body.pageToken = pageToken;
  googleCalls.textSearch++;
  try {
    const res = await fetchJson<{ places?: RawPlace[]; nextPageToken?: string }>(
      `${API}/places:searchText`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": googlePlacesKey(),
          "X-Goog-FieldMask": [...FIELDS.map((f) => `places.${f}`), "nextPageToken"].join(","),
        },
        body: JSON.stringify(body),
        deadline,
        label: "Google Places text search",
      },
    );
    return {
      places: (res.data?.places ?? []).map(toPlaceResult),
      nextPageToken: res.data?.nextPageToken ?? null,
      expired: false,
    };
  } catch (e) {
    if (pageToken && e instanceof HttpError && e.status === 400)
      return { places: [], nextPageToken: null, expired: true };
    throw e;
  }
}

/** The details of one place, loaded now and not saved. Null when the key is missing or the place is gone. */
export async function freshPlace(placeId: string, deadline?: number): Promise<PlaceResult | null> {
  const key = googlePlacesKey();
  if (!key) return null;
  googleCalls.details++;
  const res = await fetchJson<RawPlace>(`${API}/places/${encodeURIComponent(placeId)}`, {
    headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": FIELDS.join(",") },
    allow: [404],
    deadline,
    label: "Google Places details",
  });
  return res.data ? toPlaceResult(res.data) : null;
}

/**
 * Looks one business up by its name and postcode: one request, at most 5 results, and only the fields
 * needed to tell whether it is the same firm. Nothing of it is saved but, on a match, the place ID.
 */
export async function searchByName(textQuery: string, deadline?: number): Promise<PlaceResult[]> {
  googleCalls.textSearch++;
  const res = await fetchJson<{ places?: RawPlace[] }>(`${API}/places:searchText`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": googlePlacesKey(),
      "X-Goog-FieldMask": ["id", "displayName", "addressComponents", "businessStatus"]
        .map((f) => `places.${f}`)
        .join(","),
    },
    body: JSON.stringify({ textQuery, regionCode: "GB", pageSize: 5 }),
    deadline,
    label: "Google Places name search",
  });
  return (res.data?.places ?? []).map(toPlaceResult);
}
