/** The pure decisions of the firm page's Call tab: which phone numbers to show, and what stops a call. */

/** Digits only, with the UK country code written as a leading 0, so two spellings of one number compare equal. */
export const phoneDigits = (phone: string) => phone.replace(/\D/g, "").replace(/^(00)?44/, "0");

export type ShownPhone = { phone: string; tag?: "website" | "Google Maps" };

/**
 * The numbers for the Call tab, in the order shown. One number needs no tag; two different ones each say where
 * they are from. Without its source link (shown in Prep) the Google number is not used. Empty: no number found.
 */
export function phonesToShow(
  webPhone: string | null,
  google: { phone: string | null; mapsUrl: string | null },
): ShownPhone[] {
  const googlePhone = google.phone && google.mapsUrl ? google.phone : null;
  if (!googlePhone) return webPhone ? [{ phone: webPhone }] : [];
  if (!webPhone) return [{ phone: googlePhone }];
  if (phoneDigits(webPhone) === phoneDigits(googlePhone)) return [{ phone: webPhone }];
  return [
    { phone: webPhone, tag: "website" },
    { phone: googlePhone, tag: "Google Maps" },
  ];
}

/**
 * What stops a call to this firm because of the firm itself, most serious first: the do-not-call register,
 * "do not contact", or a final result. Null: nothing about the firm itself stops it.
 */
export function ownBlock(
  callLabel: string,
  status: string,
): "do_not_call" | "do_not_contact" | "final" | null {
  if (callLabel === "do_not_call") return "do_not_call";
  if (status === "do_not_contact") return "do_not_contact";
  return status === "joined" || status === "not_interested" ? "final" : null;
}
