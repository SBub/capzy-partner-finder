import { db, must } from "@/lib/db";
import { freshPlace } from "@/lib/sources/google-places";
import { practicePlaceId } from "./practice";

/**
 * The firm's website address, for reading it now.
 * Google's rules do not let us save the website it tells us, so only the place ID is kept and the
 * address is asked again here each time. A domain proven on the firm's own pages is used first.
 * A firm without a listing of its own uses the listing of another company of the same practice.
 * Null when no website is known (or the Google key is missing).
 */
export async function websiteForFirm(firmId: string): Promise<string | null> {
  const rows = must(
    await db().from("firm").select("website_domain, google_place_id").eq("id", firmId),
  ) as {
    website_domain: string | null;
    google_place_id: string | null;
  }[];
  const firm = rows[0];
  if (!firm) return null;
  if (firm.website_domain) return `https://${firm.website_domain}`;
  const placeId = firm.google_place_id ?? (await practicePlaceId(firmId));
  if (!placeId) return null;
  const place = await freshPlace(placeId);
  return place?.domain ? place.websiteUrl : null;
}
