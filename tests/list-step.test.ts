import { describe, expect, it, vi } from "vitest";
import { makeListIfLead } from "@/app/api/search/step/list-step";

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
