import { createElement } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FirmPageData } from "@/lib/queries/firms";

const FIRM = "11111111-1111-4111-8111-111111111111";
let query = "";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useSearchParams: () => new URLSearchParams(query),
  usePathname: () => `/firms/${FIRM}`,
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));
vi.mock("@/lib/auth/server", () => ({ requireActor: async () => ({ displayName: "TEST Alex" }) }));
vi.mock("@/lib/actions/calls", () => ({
  recordResultAction: async () => ({}),
  reportWrongAction: async () => ({}),
  startCallAction: async () => ({}),
  setRecordingAction: async () => ({ ok: true }),
}));
vi.mock("@/lib/search", () => ({ practicePlaceId: async () => null }));
vi.mock("@/lib/queries/practice", () => ({ getPracticeState: async () => null }));
// The call sheet is an extra on this page: without it the facts and the tabs are still shown.
vi.mock("@/lib/playbook", () => ({
  ensureSeed: async () => {
    throw new Error("TEST no call sheet");
  },
}));
vi.mock("@/lib/queries/firms", () => ({
  getFirmPage: async () =>
    ({
      firm: {
        id: FIRM,
        name: "TEST Made-up Accountants",
        companyNumber: "TEST0001",
        sizeLabel: "solo",
        callLabel: "not_checked",
        googlePlaceId: null,
      },
      website: null,
      status: { raw: "new", statusKey: "new", statusText: "New", detail: "New" },
      places: [],
      facts: [],
      possibleDuplicates: [],
      listPlace: null,
      samePracticeAs: null,
      openCall: null,
      history: [],
    }) as unknown as FirmPageData,
}));

const { default: FirmPage } = await import("@/app/(app)/firms/[firmId]/page");

async function tabs(address: string) {
  query = address;
  const { prelude } = await prerender(
    createElement(FirmPage, { params: Promise.resolve({ firmId: FIRM }) }),
  );
  const html = await new Response(prelude).text();
  return [...html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]*)/g)].map(([tag, label]) => ({
    label,
    selected: tag.includes('aria-selected="true"'),
  }));
}

describe("the tabs of the firm page", () => {
  beforeEach(() => {
    query = "";
  });

  it("are Call, Prep and History, with Call open", async () => {
    expect(await tabs("")).toEqual([
      { label: "Call", selected: true },
      { label: "Prep", selected: false },
      { label: "History", selected: false },
    ]);
  });

  it.each(["message", "follow-up"])("an old link to ?tab=%s opens Call", async (old) => {
    const shown = await tabs(`tab=${old}`);
    expect(shown.filter((tab) => tab.selected).map((tab) => tab.label)).toEqual(["Call"]);
  });

  it.each([
    ["prep", "Prep"],
    ["evidence", "Prep"],
    ["history", "History"],
  ])("a link to ?tab=%s still opens %s", async (id, label) => {
    const shown = await tabs(`tab=${id}`);
    expect(shown.filter((tab) => tab.selected).map((tab) => tab.label)).toEqual([label]);
  });
});
