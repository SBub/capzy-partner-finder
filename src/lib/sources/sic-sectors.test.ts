import { describe, expect, it } from "vitest";
import { SECTORS } from "@/lib/facts";
import { sectorOfSic, sectorsOfCompany, SIC_SECTOR_RANGES } from "./sic-sectors";

describe("business type code to sector", () => {
  it.each([
    ["41201", "construction"],
    ["43210", "construction"],
    ["56101", "hospitality"],
    ["55100", "hospitality"],
    ["47110", "retail"],
    ["45111", "retail"],
    ["45200", "workshops_garages"],
    ["95110", "workshops_garages"],
    ["25620", "manufacturing"],
    ["86230", "healthcare"],
    ["75000", "healthcare"],
    ["70229", "professional_services"],
    ["49410", "transport_logistics"],
    ["78200", "recruitment"],
  ])("%s is %s", (code, sector) => {
    expect(sectorOfSic(code)).toBe(sector);
  });
  it("codes outside the 9 sectors map to nothing", () => {
    for (const code of ["64209", "68100", "99999", "62020", "01110", "46900", "", "abc"])
      expect(sectorOfSic(code)).toBeNull();
  });
  it("a company counts once per sector", () => {
    expect(sectorsOfCompany(["56101", "56302", "47110"]).sort()).toEqual(["hospitality", "retail"]);
    expect(sectorsOfCompany(undefined)).toEqual([]);
  });
  it("every sector has at least one range and every range is valid", () => {
    for (const s of SECTORS) expect(SIC_SECTOR_RANGES.some((r) => r.sector === s)).toBe(true);
    for (const r of SIC_SECTOR_RANGES) expect(r.from).toBeLessThanOrEqual(r.to);
  });
});
