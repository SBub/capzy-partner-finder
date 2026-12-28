import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { ProposalView } from "@/lib/learning/proposals";
import { SCRIPT_V1 } from "@/lib/playbook/script-v1";
import { assembleScript } from "@/lib/playbook/sheet";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/script",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/actions/learning", () => ({
  approveProposalAction: async () => ({}),
  promoteApprovedAction: async () => ({}),
  rejectProposalAction: async () => ({}),
  withdrawApprovalAction: async () => ({}),
}));
vi.mock("@/lib/analytics/client", () => ({ track: () => {} }));

const { ScriptReview } = await import("@/components/ScriptReview");

const VERSION = 2;
const steps = assembleScript(SCRIPT_V1, {
  askForNames: [],
  askOnCall: [],
  version: VERSION,
}).steps;

function suggestion(
  id: string,
  status: "open" | "approved",
  stepId: string,
  over: Partial<ProposalView> = {},
): ProposalView {
  const step = SCRIPT_V1.steps.find((s) => s.id === stepId)!;
  const lines = [`TEST words of ${id}.`];
  return {
    id,
    status,
    scriptVersion: VERSION,
    raisedInVersion: VERSION,
    doubtType: "cost",
    doubt: `TEST doubt of ${id}?`,
    action: "add_line",
    step: {
      id: step.id,
      title: step.title,
      currentLines: step.say,
      proposedLines: [...step.say, ...lines],
    },
    addedLines: lines,
    wordingSource: "approved_answer",
    wordingNote: null,
    approvedAnswer: null,
    reason: "TEST reason",
    counts: {
      callsRaised: 3,
      callsAnalysed: 5,
      simulatedCallsRaised: 3,
      simulatedCallsAnalysed: 5,
      threshold: 3,
    },
    countsText: "Raised in 3 of 5 simulated calls",
    simulatedOnly: true,
    evidence: [],
    createdAt: "2030-03-04T12:00:00Z",
    decision:
      status === "open"
        ? null
        : {
            by: "TEST Lead #a1b2c3",
            at: "2030-03-05T12:00:00Z",
            reason: null,
            finalLines: lines,
            edited: false,
            resultVersion: null,
          },
    ...over,
  };
}

async function render(open: ProposalView[], waiting: ProposalView[]) {
  const { prelude } = await prerender(
    createElement(ScriptReview, {
      steps,
      doubts: SCRIPT_V1.doubts,
      version: VERSION,
      open,
      waiting,
      decided: [],
      minCalls: 3,
    }),
  );
  // React separates neighbouring pieces of text with empty comments.
  const html = (await new Response(prelude).text()).replaceAll("<!-- -->", "");
  const [page, rest] = html.split("<dialog");
  return {
    headings: [...html.matchAll(/<h2[^>]*>([^<]*)/g)].map((match) => match[1]),
    page,
    dialog: rest.split("</dialog>")[0],
    promote: page.match(/<button[^>]*>Promote to version \d+/)?.[0] ?? "",
  };
}

describe("the Script page", () => {
  const waiting = [
    suggestion("first", "approved", "trust"),
    suggestion("second", "approved", "offer"),
  ];

  it("keeps apart what is to decide and what waits, and promotes to the next version", async () => {
    const shown = await render([suggestion("undecided", "open", "offer")], waiting);
    expect(shown.headings).toEqual([
      "To decide (1)",
      "Approved, waiting to be promoted (2)",
      "Promote to version 3?",
      "Script in use: version 2",
    ]);
    expect(shown.promote).toContain("Promote to version 3");
    expect(shown.promote).not.toContain('disabled=""');
    expect(shown.page).toContain("approved by TEST Lead, 5 Mar 2030");
  });

  it("lists in the dialog the lines that will be added, in script order, and what stays undecided", async () => {
    const { dialog } = await render([suggestion("undecided", "open", "offer")], waiting);
    const places = ["TEST words of first.", "TEST words of second."].map((text) =>
      dialog.indexOf(text),
    );
    expect(places[0]).toBeGreaterThan(0);
    expect(places[1]).toBeGreaterThan(places[0]);
    expect(dialog).not.toContain("TEST words of undecided.");
    expect(dialog).toContain("1 undecided suggestion stays under To decide.");
    expect(dialog).toContain(
      "Calls started after this use version 3. Calls already started keep theirs.",
    );
  });

  it("cannot promote while nothing waits, and says what to do first", async () => {
    const shown = await render([suggestion("undecided", "open", "offer")], []);
    expect(shown.headings).toContain("Approved, waiting to be promoted (0)");
    expect(shown.page).toContain("Nothing is waiting. Approve a suggestion first.");
    expect(shown.promote).toContain('disabled=""');
  });

  it("says on which version a carried suggestion was raised", async () => {
    const { page } = await render(
      [suggestion("carried", "open", "offer", { raisedInVersion: 1 })],
      [],
    );
    expect(page).toContain("Raised in 3 of 5 calls on version 1");
  });
});
