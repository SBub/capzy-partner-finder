import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadFirmsPage } from "./firms-page";

const read = vi.hoisted(() => ({
  getCities: vi.fn(),
  getFirmList: vi.fn(),
  currentGroup: vi.fn(),
  getSearchRun: vi.fn(),
  simulationProgress: vi.fn(),
}));
vi.mock("./firms", () => ({ getCities: read.getCities, getFirmList: read.getFirmList }));
vi.mock("@/lib/pick", () => ({ currentGroup: read.currentGroup }));
vi.mock("@/lib/search", () => ({ getSearchRun: read.getSearchRun }));
vi.mock("@/lib/learning", () => ({ simulationProgress: read.simulationProgress }));

const cities = [
  { cityKey: "made upton", cityLabel: "Made Upton" },
  { cityKey: "sampleford", cityLabel: "Sampleford" },
];
const group = { groupId: "g1", members: [{ firmId: "a" }, { firmId: "b" }] };
const lead = { simulation: true };

beforeEach(() => {
  vi.resetAllMocks();
  read.getCities.mockResolvedValue(cities);
  read.currentGroup.mockResolvedValue(group);
  read.getFirmList.mockResolvedValue({ groupId: "g1", rows: [] });
  read.getSearchRun.mockResolvedValue({ id: "run" });
  read.simulationProgress.mockResolvedValue({ total: 2 });
});

describe("what the Firms page reads", () => {
  it("the city asked for, or the one searched last", async () => {
    const whole = {
      cities,
      run: { id: "run" },
      list: { groupId: "g1", rows: [] },
      readError: null,
      simulation: { total: 2 },
    };
    expect(await loadFirmsPage("", lead)).toEqual({ ...whole, cityKey: "made upton" });
    expect(await loadFirmsPage("sampleford", lead)).toEqual({ ...whole, cityKey: "sampleford" });
    expect(read.simulationProgress).toHaveBeenCalledWith("g1", { firmIds: ["a", "b"] });
  });

  it("nothing more when no city was ever searched", async () => {
    read.getCities.mockResolvedValue([]);
    expect(await loadFirmsPage("", lead)).toMatchObject({ cityKey: "", list: null, run: null });
    expect(read.getSearchRun).not.toHaveBeenCalled();
  });

  it("no simulation for a person who is not a sales lead, or for a city without a list", async () => {
    expect((await loadFirmsPage("", { simulation: false })).simulation).toBeNull();
    read.currentGroup.mockResolvedValue(null);
    expect(await loadFirmsPage("", lead)).toMatchObject({ list: null, simulation: null });
    expect(read.simulationProgress).not.toHaveBeenCalled();
  });
});

describe("a read that fails", () => {
  const broken = new Error("TEST connection lost");

  it("the run or the list: said in readError, and neither is shown", async () => {
    const failed = { cities, run: null, list: null, readError: broken.message };
    for (const name of ["getSearchRun", "currentGroup", "getFirmList"] as const) {
      read[name].mockRejectedValueOnce(broken);
      expect(await loadFirmsPage("sampleford", lead)).toMatchObject(failed);
    }
  });

  it("the simulation: the list still shows", async () => {
    read.simulationProgress.mockRejectedValue(broken);
    expect(await loadFirmsPage("", lead)).toMatchObject({
      list: { groupId: "g1" },
      readError: null,
      simulation: null,
    });
  });

  it("the cities: thrown, with or without a city in the address", async () => {
    read.getCities.mockRejectedValue(broken);
    await expect(loadFirmsPage("", lead)).rejects.toThrow(broken.message);
    await expect(loadFirmsPage("sampleford", lead)).rejects.toThrow(broken.message);
  });
});
