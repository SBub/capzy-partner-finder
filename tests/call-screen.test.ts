import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CallLearning } from "@/lib/learning/queries";

// The screen as it is first drawn for a given saved state. Nothing is pressed, so the actions only need to exist.
vi.mock("@/lib/actions/calls", () => ({
  recordResultAction: async () => ({}),
  reportWrongAction: async () => ({}),
  startCallAction: async () => ({}),
  setRecordingAction: async () => ({ ok: true }),
}));
vi.mock("@/lib/actions/learning", () => ({
  callLearningAction: async () => null,
  retryAnalysisAction: async () => null,
  simulateCallAction: async () => ({ ok: true }),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));

const { CallScreen } = await import("@/components/CallScreen");

type Transcript = NonNullable<CallLearning["transcript"]>;
const lines: NonNullable<Transcript["lines"]> = [
  {
    number: 1,
    speaker: "Note",
    role: "note",
    text: "Simulated conversation. Nobody was phoned.",
    step: null,
  },
  {
    number: 2,
    speaker: "TEST Person",
    role: "salesperson",
    text: "Hello, this is a made-up opening.",
    step: "who_and_why",
  },
  {
    number: 3,
    speaker: "Accountant",
    role: "accountant",
    text: "Well, is there a cost for my clients?",
    step: null,
  },
];
const transcript = (more: Partial<Transcript> = {}): Transcript => ({
  status: "analysed",
  statusReason: null,
  source: "simulator",
  notice: "Simulated.",
  written: "model",
  templateNotice: null,
  persona: { id: "busy", label: "Busy and short of time" },
  impliedResult: null,
  outcomeImprovedByRule: false,
  lines,
  receivedAt: "2030-01-01T10:00:00Z",
  deleteAfter: "2030-04-01T10:00:00Z",
  textDeletedAt: null,
  analysedAt: "2030-01-01T10:01:00Z",
  doubtsRejected: 0,
  ...more,
});
const learning = (more: Partial<CallLearning> = {}): CallLearning => ({
  callId: "call-1",
  isSimulated: true,
  noTranscriptReason: null,
  canSimulate: false,
  transcript: null,
  doubts: [],
  ...more,
});
const doubt = {
  id: "d1",
  type: "cost",
  label: "Is there a cost?",
  quote: "is there a cost",
  lineNumber: 3,
  afterStep: "who_and_why",
  afterStepTitle: "Who and why",
  answered: false,
};
const form = { doubts: ["Is there a cost?"], today: "2030-01-10" };

const screen = (props: {
  initial?: CallLearning;
  recording?: "agreed" | "refused" | null;
  saved?: ReactNode | null;
  form?: typeof form | null;
}) =>
  renderToStaticMarkup(
    createElement(CallScreen, {
      callId: "call-1",
      initial: learning(),
      recording: null,
      recordingStep: 3,
      script: createElement("p", null, "THE-SCRIPT"),
      stepLabels: { who_and_why: "1. Who and why" },
      saved: null,
      form,
      ...props,
    }),
  );
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

describe("the call screen before the recording question is answered", () => {
  const text = words(screen({}));

  it("shows the script, and says which step the conversation is waiting for", () => {
    expect(text).toContain("THE-SCRIPT");
    expect(text).toContain("Waiting for the recording answer (step 3).");
  });

  it("offers the result form at once, and says such a call counts as not recorded", () => {
    expect(text).toContain(
      "No recording answer yet. Saved like this, the call counts as not recorded.",
    );
    expect(text).toContain("Save and open next firm");
    expect(text).toContain("No recording, so please note the main doubt.");
  });
});

describe("the call screen after recording was refused", () => {
  const html = screen({
    recording: "refused",
    initial: learning({ noTranscriptReason: "recording_refused" }),
  });
  const text = words(html);

  it("shows the script beside the form, with no conversation and no tabs", () => {
    expect(text).toContain("THE-SCRIPT");
    expect(html).not.toContain('role="tablist"');
    expect(text).not.toContain("Waiting for the recording answer");
  });

  it("asks for the main doubt, because the person is the only source", () => {
    expect(html).toContain('name="mainDoubt"');
  });
});

describe("the call screen with an analysed conversation", () => {
  const html = screen({
    recording: "agreed",
    initial: learning({
      transcript: transcript({ impliedResult: "call_back", doubtsRejected: 2 }),
      doubts: [doubt],
    }),
  });
  const text = words(html);

  it("shows the conversation line by line, each sales line with its script step, under the simulation note", () => {
    expect(text).toContain("Simulated conversation. Nobody was phoned.");
    expect(text).toContain("TEST Person · 1. Who and why");
    expect(text).toContain("Well, is there a cost for my clients?");
    expect(text).toContain("Character: Busy and short of time");
  });

  it("does not ask for the main doubt: it is read from the conversation", () => {
    expect(html).not.toContain('name="mainDoubt"');
  });

  it("pre-selects the result the conversation ended with", () => {
    expect(text).toContain("Pre-selected from the conversation.");
    expect(html).toContain('name="callbackDate"');
  });

  it("lists each doubt with its exact quote, whether the script answered it, and the step it followed", () => {
    expect(html).toMatch(/Analysis<span[^>]*>1<\/span>/);
    expect(text).toContain("Is there a cost? Not answered by the script");
    expect(text).toContain("“is there a cost”");
    expect(text).toContain("After step: 1. Who and why");
  });

  it("marks the quoted words inside the line they came from, in the Analysis tab only", () => {
    expect(html.match(/<mark[^>]*>is there a cost<\/mark>/g)).toHaveLength(1);
  });

  it("says how many quotes were dropped because they were not in the transcript", () => {
    expect(text).toContain("2 quotes were dropped because they were not in the transcript.");
    const one = words(
      screen({
        recording: "agreed",
        initial: learning({ transcript: transcript({ doubtsRejected: 1 }) }),
      }),
    );
    expect(one).toContain("1 quote was dropped because it was not in the transcript.");
    expect(one).toContain("No doubts found in this call.");
  });
});

describe("the call screen in its other states", () => {
  it("shows that the conversation is being written after recording was agreed", () => {
    const text = words(screen({ recording: "agreed", initial: learning({ canSimulate: true }) }));
    expect(text).toContain("Conversation in progress");
    expect(text).toContain(
      "Analysing in the background. Nothing here is needed to save the result.",
    );
  });

  it("offers Retry when the analysis failed, with the reason and one full stop", () => {
    const text = words(
      screen({
        recording: "agreed",
        initial: learning({
          transcript: transcript({ status: "failed", statusReason: "the model did not answer. " }),
        }),
      }),
    );
    expect(text).toContain(
      "The conversation could not be analysed: the model did not answer. Retry",
    );
    expect(text).not.toContain("No doubts found");
  });

  it("says the text was deleted after 90 days, and keeps what was found", () => {
    const text = words(
      screen({
        recording: "agreed",
        initial: learning({
          transcript: transcript({ lines: null, textDeletedAt: "2030-04-01T10:00:00Z" }),
          doubts: [{ ...doubt, quote: null }],
        }),
      }),
    );
    expect(text).toContain("The text of this conversation was deleted");
    expect(text).toContain("Is there a cost?");
    expect(text).toContain("The quote was deleted with the conversation text.");
  });

  it("shows the saved result in place of the form, and no buttons to answer about recording", () => {
    const html = screen({
      recording: "agreed",
      saved: createElement("p", null, "SAVED-RESULT"),
      form: null,
      initial: learning({ transcript: transcript() }),
    });
    expect(html).toContain("SAVED-RESULT");
    expect(html).not.toContain("Save and open next firm");
  });

  it("does not wait for a recording answer on a call that someone else holds", () => {
    const text = words(screen({ saved: createElement("p", null, "NOT-YOURS"), form: null }));
    expect(text).toContain("NOT-YOURS");
    expect(text).not.toContain("Waiting for the recording answer");
    expect(text).not.toContain("No recording answer yet");
  });
});
