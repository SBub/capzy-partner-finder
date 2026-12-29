import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import { FACT } from "@/lib/facts";
import type { FirmPageData } from "@/lib/queries/firms";

const FIRM = "11111111-1111-4111-8111-111111111111";
const PHONE = "TEST 0000 000 000";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useSearchParams: () => new URLSearchParams(""),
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
      status: {
        raw: "do_not_contact",
        statusKey: "do_not_contact",
        statusText: "Do not contact",
        detail: "Do not contact",
      },
      places: ["TEST 1AA"],
      facts: [
        {
          key: FACT.webPhone,
          status: "found",
          value: PHONE,
          source_url: "https://made-up.example/contact",
        },
      ],
      possibleDuplicates: [],
      listPlace: null,
      samePracticeAs: null,
      openCall: null,
      history: [],
    }) as unknown as FirmPageData,
}));

const { default: FirmPage } = await import("@/app/(app)/firms/[firmId]/page");

async function page() {
  const { prelude } = await prerender(
    createElement(FirmPage, { params: Promise.resolve({ firmId: FIRM }) }),
  );
  return new Response(prelude).text();
}
const words = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "|");

describe("the phone number on the firm page", () => {
  it("is plain text: no copy button beside it and nothing that dials or writes", async () => {
    const html = await page();
    expect(html).toContain(PHONE);
    expect(html).not.toMatch(/tel:|mailto:|sms:/);
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inside]) =>
      words(inside).replaceAll("|", ""),
    );
    expect(buttons.filter((text) => /copy/i.test(text))).toEqual([]);
  });
});

describe("the tags under the firm name", () => {
  it("are one list: size, status, call label and the office, in that order", async () => {
    const html = await page();
    const list = html.match(/<ul[^>]*aria-label="About this firm"[^>]*>(.*?)<\/ul>/)?.[1] ?? "";
    const tags = [...list.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(([, inside]) =>
      words(inside).replaceAll("|", ""),
    );
    expect(tags).toEqual(["Solo", "Do not contact", "Call label: Not checked", "Office: TEST 1AA"]);
  });

  it("the firm that asked us to stop keeps its notice in the panel", async () => {
    expect(words(await page())).toContain("Do not contact: this firm asked us to stop.");
  });
});
