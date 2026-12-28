import { describe, expect, it } from "vitest";
import { ownBlock, phoneDigits, phonesToShow } from "@/components/firm-call";

// Numbers from the range kept for drama and tests: they belong to nobody.
const WEB = "01632 960123";
const SAME_AS_WEB = "+44 1632 960123";
const OTHER = "01632 960999";
const MAPS = "https://maps.example/place/1";

describe("comparing two spellings of one phone number", () => {
  it("ignores spaces, brackets and dashes, and reads +44 and 0044 as a leading 0", () => {
    expect(phoneDigits("(01632) 960-123")).toBe("01632960123");
    expect(phoneDigits("+44 1632 960123")).toBe("01632960123");
    expect(phoneDigits("0044 1632 960123")).toBe("01632960123");
  });

  it("keeps different numbers different", () => {
    expect(phoneDigits(WEB)).not.toBe(phoneDigits(OTHER));
  });
});

describe("the phone numbers on the Call tab", () => {
  it("shows one number, without a tag, when the website and Google agree", () => {
    expect(phonesToShow(WEB, { phone: SAME_AS_WEB, mapsUrl: MAPS })).toEqual([{ phone: WEB }]);
  });

  it("shows both numbers, each with where it is from, when they differ", () => {
    expect(phonesToShow(WEB, { phone: OTHER, mapsUrl: MAPS })).toEqual([
      { phone: WEB, tag: "website" },
      { phone: OTHER, tag: "Google Maps" },
    ]);
  });

  it("shows the only number there is", () => {
    expect(phonesToShow(WEB, { phone: null, mapsUrl: null })).toEqual([{ phone: WEB }]);
    expect(phonesToShow(null, { phone: OTHER, mapsUrl: MAPS })).toEqual([{ phone: OTHER }]);
  });

  it("never shows a Google number that has no source link", () => {
    expect(phonesToShow(null, { phone: OTHER, mapsUrl: null })).toEqual([]);
    expect(phonesToShow(WEB, { phone: OTHER, mapsUrl: null })).toEqual([{ phone: WEB }]);
  });

  it("shows nothing when no number was found", () => {
    expect(phonesToShow(null, { phone: null, mapsUrl: MAPS })).toEqual([]);
  });
});

describe("what stops a call because of the firm itself", () => {
  it("stops for the do-not-call register first, then do not contact, then a final result", () => {
    expect(ownBlock("do_not_call", "do_not_contact")).toBe("do_not_call");
    expect(ownBlock("do_not_call", "new")).toBe("do_not_call");
    expect(ownBlock("not_checked", "do_not_contact")).toBe("do_not_contact");
    expect(ownBlock("ok_to_call", "joined")).toBe("final");
    expect(ownBlock("ok_to_call", "not_interested")).toBe("final");
  });

  it("lets a new firm, a no answer and a call back be called", () => {
    for (const status of ["new", "no_answer", "call_back"])
      expect(ownBlock("not_checked", status), status).toBeNull();
  });
});
