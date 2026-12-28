import { describe, expect, it } from "vitest";
import { toPlaceResult } from "./google-places";
import { inBox, pickPlace, type Place } from "./postcodes";
import { htmlToText } from "./site";

const place = (
  name: string,
  type: string,
  size: number,
  code = `${name}-${type}-${size}`,
): Place => ({
  code,
  name_1: name,
  local_type: type,
  county_unitary: null,
  district_borough: null,
  latitude: 0,
  longitude: 0,
  min_eastings: 1000,
  min_northings: 1000,
  max_eastings: 1000 + size,
  max_northings: 1000 + size,
});

describe("choosing the place that was typed", () => {
  it("takes the exact name, not a longer one", () => {
    const got = pickPlace(
      [place("Little Exampleton", "Hamlet", 10), place("Exampleton", "Town", 500)],
      " exampleton ",
    );
    expect(got?.name_1).toBe("Exampleton");
  });
  it("prefers a city to a village with the same name, then the larger place", () => {
    expect(
      pickPlace(
        [place("Exampleton", "Village", 900), place("Exampleton", "City", 500)],
        "Exampleton",
      )?.local_type,
    ).toBe("City");
    expect(
      pickPlace(
        [place("Exampleton", "Town", 100, "small"), place("Exampleton", "Town", 800, "large")],
        "Exampleton",
      )?.code,
    ).toBe("large");
  });
  it("returns nothing when the name is not there", () => {
    expect(pickPlace([place("Exampleton", "Town", 500)], "Sampleford")).toBeNull();
    expect(pickPlace([], "Exampleton")).toBeNull();
  });
});

describe("inside the city boundary", () => {
  const box = { minE: 100, minN: 200, maxE: 300, maxN: 400 };
  it("keeps points in the box and drops the nearby town", () => {
    expect(inBox({ e: 200, n: 300 }, box)).toBe(true);
    expect(inBox({ e: 100, n: 400 }, box)).toBe(true);
    expect(inBox({ e: 301, n: 300 }, box)).toBe(false);
    expect(inBox({ e: 200, n: 199 }, box)).toBe(false);
  });
});

describe("a Google place, as used in memory", () => {
  it("reads postcode, area, website domain and phone", () => {
    const p = toPlaceResult({
      id: "place-1",
      displayName: { text: "Example Accounting" },
      addressComponents: [
        { longText: "zz1 2ab", types: ["postal_code"] },
        { longText: "Exampleton", types: ["postal_town"] },
      ],
      websiteUri: "https://www.example-accounting.test/",
      nationalPhoneNumber: "01632 960123",
      businessStatus: "OPERATIONAL",
    });
    expect(p).toMatchObject({
      placeId: "place-1",
      postcode: "ZZ1 2AB",
      area: "Exampleton",
      domain: "example-accounting.test",
      operating: true,
    });
  });
  it("a closed place is not operating; a missing website is null", () => {
    const p = toPlaceResult({ id: "place-2", businessStatus: "CLOSED_PERMANENTLY" });
    expect(p).toMatchObject({ operating: false, websiteUrl: null, domain: null, postcode: null });
  });
});

describe("page text", () => {
  it("drops scripts, styles and tags", () => {
    expect(
      htmlToText(
        "<style>p{}</style><p>Company number <b>01234567</b></p><script>var x = 1;</script>",
      ),
    ).toBe("Company number 01234567");
  });
});
