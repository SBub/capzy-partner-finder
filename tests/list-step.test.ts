import { describe, expect, it, vi } from "vitest";
import { makeListIfLead, writeOpeningLinesWhenDone } from "@/app/api/search/step/list-step";

const done = { status: "done", cityKey: "zz-test-place" };

describe("the search step makes the first list for a sales lead only", () => {
  it("never makes the list when a salesperson's browser drives the search", async () => {
    const ensure = vi.fn(async () => undefined);
    expect(
      await makeListIfLead({ name: "TEST Person #abc123", role: "salesperson" }, done, ensure),
    ).toBeNull();
    expect(ensure).not.toHaveBeenCalled();
  });

  it("makes the list for a sales lead once the search is done, under their actor text", async () => {
    const ensure = vi.fn(async () => undefined);
    expect(
      await makeListIfLead({ name: "TEST Lead #abc123", role: "sales_lead" }, done, ensure),
    ).toBeNull();
    expect(ensure).toHaveBeenCalledWith("zz-test-place", "TEST Lead #abc123");
  });

  it("does nothing while the search is still running", async () => {
    const ensure = vi.fn(async () => undefined);
    await makeListIfLead(
      { name: "TEST Lead #abc123", role: "sales_lead" },
      { ...done, status: "running" },
      ensure,
    );
    expect(ensure).not.toHaveBeenCalled();
  });

  it("hands back the reason when the list could not be made", async () => {
    const ensure = vi.fn(async () => {
      throw new Error("no firms to choose from");
    });
    expect(
      await makeListIfLead({ name: "TEST Lead #abc123", role: "sales_lead" }, done, ensure),
    ).toBe("no firms to choose from");
  });
});

describe("the search step writes opening lines once the search is done", () => {
  it("asks for the city of the finished search and hands back how many firms are left", async () => {
    const write = vi.fn(async () => ({ left: 4 }));
    expect(await writeOpeningLinesWhenDone(done, write)).toBe(4);
    expect(write).toHaveBeenCalledWith("zz-test-place", expect.any(Number));
  });

  it("does nothing while the search is still running, or after it failed", async () => {
    const write = vi.fn(async () => ({ left: 4 }));
    expect(await writeOpeningLinesWhenDone({ ...done, status: "running" }, write)).toBe(0);
    expect(await writeOpeningLinesWhenDone({ ...done, status: "failed" }, write)).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("never fails the search: a problem means nothing is left to ask for now", async () => {
    const write = vi.fn(async () => {
      throw new Error("TEST the model service is down");
    });
    expect(await writeOpeningLinesWhenDone(done, write)).toBe(0);
  });
});
