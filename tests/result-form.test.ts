import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RESULTS } from "@/lib/actions/options";
import { RESULT_OPTIONS, resultFields } from "@/components/result-form";

// The form only needs the action to exist: nothing is sent in these tests.
vi.mock("@/lib/actions/calls", () => ({
  recordResultAction: async () => ({}),
  reportWrongAction: async () => ({}),
  startCallAction: async () => ({}),
}));

const doubts = ["Will my clients trust this?", "Is there a cost?"];
const fields = (
  chosen: Parameters<typeof resultFields>[0]["chosen"],
  more: Partial<Parameters<typeof resultFields>[0]> = {},
) => resultFields({ chosen, impliedResult: null, recordingRefused: false, doubts, ...more });

describe("the result form: which fields a result brings", () => {
  it("offers exactly the results the server accepts", () => {
    expect(RESULT_OPTIONS.map((option) => option.id).sort()).toEqual([...RESULTS].sort());
  });

  it("asks for a date only with Call back", () => {
    expect(fields("call_back").callbackDate).toBe(true);
    for (const result of ["", "joined", "not_interested", "do_not_contact", "no_answer"] as const)
      expect(fields(result).callbackDate, result).toBe(false);
  });

  it("warns that Do not contact is permanent, only for that result", () => {
    expect(fields("do_not_contact").permanentWarning).toBe(true);
    for (const result of ["", "joined", "not_interested", "call_back", "no_answer"] as const)
      expect(fields(result).permanentWarning, result).toBe(false);
  });

  it("asks nothing about doubts when the call was recorded", () => {
    expect(fields("joined").mainDoubt).toBeNull();
    expect(fields("not_interested").mainDoubt).toBeNull();
  });

  it("without a recording the main doubt must be chosen, from the script's doubts and two fixed answers", () => {
    const doubt = fields("not_interested", { recordingRefused: true }).mainDoubt;
    expect(doubt?.required).toBe(true);
    expect(doubt?.label).toBe("Main doubt");
    expect(doubt?.options.map((option) => option.value)).toEqual([
      ...doubts,
      "No doubt raised",
      "Another doubt (see notes)",
    ]);
  });

  it("the main doubt is required before any result is chosen, so the form cannot be sent without it", () => {
    expect(fields("", { recordingRefused: true }).mainDoubt?.required).toBe(true);
  });

  it("without a recording and with No answer the main doubt is optional and can be left as Not chosen", () => {
    const doubt = fields("no_answer", { recordingRefused: true }).mainDoubt;
    expect(doubt?.required).toBe(false);
    expect(doubt?.label).toBe("Main doubt (optional)");
    expect(doubt?.options[0]).toEqual({ value: "", label: "Not chosen" });
  });

  it("pre-selects the result a simulated conversation ended with, until the person picks one", () => {
    expect(fields("", { impliedResult: "call_back" })).toMatchObject({
      result: "call_back",
      suggested: true,
      callbackDate: true,
    });
    expect(fields("joined", { impliedResult: "call_back" })).toMatchObject({
      result: "joined",
      suggested: false,
      callbackDate: false,
    });
    expect(fields("")).toMatchObject({ result: "", suggested: false });
  });
});

describe("the result form on screen", () => {
  const render = async (props: Record<string, unknown>) => {
    const { ResultForm } = await import("@/components/CallForms");
    return renderToStaticMarkup(
      createElement(ResultForm, {
        callId: "call-1",
        recordingRefused: false,
        doubts,
        today: "2030-01-10",
        ...props,
      } as never),
    );
  };

  it("shows five results, notes and both Save buttons, and no extra field, for a recorded call", async () => {
    const html = await render({});
    expect(html.match(/type="radio"/g)).toHaveLength(5);
    expect(html).toContain("Save and open next firm");
    expect(html).toContain('name="notes"');
    expect(html).not.toContain('name="callbackDate"');
    expect(html).not.toContain('name="mainDoubt"');
    expect(html).not.toContain("permanent");
  });

  it("shows the date field, with its earliest day and the offered day, when the conversation ended in a call back", async () => {
    const html = await render({ impliedResult: "call_back", callbackDefault: "2030-01-17" });
    expect(html).toMatch(
      /name="callbackDate"[^>]*min="2030-01-10"|min="2030-01-10"[^>]*name="callbackDate"/,
    );
    expect(html).toContain('value="2030-01-17"');
    expect(html).toContain("Pre-selected from the conversation");
    expect(html).toMatch(
      /<input[^>]*value="call_back"[^>]*checked|<input[^>]*checked[^>]*value="call_back"/,
    );
  });

  it("shows the permanent warning when the conversation ended in do not contact", async () => {
    expect(await render({ impliedResult: "do_not_contact" })).toContain(
      "Do not contact is permanent",
    );
  });

  it("asks for the main doubt and their words when there is no recording", async () => {
    const html = await render({ recordingRefused: true });
    expect(html).toContain("No recording, so please note the main doubt.");
    expect(html).toContain('name="mainDoubt"');
    expect(html).toContain('name="theirQuestions"');
    expect(html).toContain("Will my clients trust this?");
  });
});
