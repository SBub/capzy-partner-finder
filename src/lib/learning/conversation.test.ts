import { describe, expect, it } from "vitest";
import { SCRIPT_V1 } from "../playbook/script-v1";
import { assembleScript, type SheetStep } from "../playbook/sheet";
import {
  askText,
  buildBeats,
  buildConversation,
  cannedText,
  speakerRole,
  usableAccountantLine,
  type Intent,
} from "./conversation";
import { DOUBT_TYPES, doubtLabel } from "./doubts";
import { PERSONAS, type PersonaPlan } from "./personas";
import {
  NOTE_SPEAKER,
  SALESPERSON,
  SIMULATED_ACCOUNTANT,
  SIMULATED_NOTICE,
  TEMPLATE_NOTICE,
} from "./settings";

const steps = assembleScript(SCRIPT_V1, { askForNames: [], askOnCall: [] }).steps;
const persona = PERSONAS[0];
const plan = (over: Partial<PersonaPlan> = {}): PersonaPlan => ({
  persona,
  raised: [],
  accepted: [],
  outcome: "call_back",
  outcomeImprovedByRule: false,
  ...over,
});
const beatAfter = (beats: ReturnType<typeof buildBeats>, stepId: string) =>
  beats.find((b) => b.afterStep === stepId);
const step = (id: string, say: string[] = [`TEST line of ${id}.`], branch = false): SheetStep => ({
  id,
  title: id,
  number: branch ? null : 1,
  branch,
  when: null,
  say,
  instruction: null,
});

describe("the turns of the made-up accountant", () => {
  it("has one turn per spoken step, in order, and none for the receptionist's line", () => {
    const beats = buildBeats(steps, plan());
    expect(beats.map((b) => b.afterStep)).toEqual([
      "who_and_why",
      "permission",
      "recording",
      "trust",
      "question",
      "offer",
      "next_step",
    ]);
    expect(beats.map((b) => b.id)).toEqual(["a1", "a2", "a3", "a4", "a5", "a6", "a7"]);
    expect(beatAfter(beats, "permission")!.scriptLines).toEqual(
      SCRIPT_V1.steps.find((s) => s.id === "permission")!.say,
    );
  });

  it("an accountant who declines hears the closing question instead of the next step", () => {
    for (const outcome of ["not_interested", "do_not_contact"] as const) {
      const beats = buildBeats(steps, plan({ outcome }));
      expect(beatAfter(beats, "next_step")).toBeUndefined();
      expect(beatAfter(beats, "offer")!.intents).toEqual([{ kind: "reply", reply: "decline" }]);
      expect(beatAfter(beats, "not_interested")!.intents).toEqual([
        { kind: "reply", reply: outcome === "do_not_contact" ? "stop_calling" : "may_call_again" },
      ]);
    }
  });

  it("agrees to the meeting only when the call ends with joining", () => {
    expect(beatAfter(buildBeats(steps, plan({ outcome: "joined" })), "next_step")!.intents).toEqual(
      [{ kind: "reply", reply: "agree_meeting" }],
    );
    expect(
      beatAfter(buildBeats(steps, plan({ outcome: "call_back" })), "next_step")!.intents,
    ).toEqual([{ kind: "reply", reply: "call_back_later" }]);
    expect(
      beatAfter(buildBeats(steps, plan({ outcome: "joined" })), "not_interested"),
    ).toBeUndefined();
  });

  it("raises a doubt right after its step, in place of the plain reply", () => {
    const beats = buildBeats(
      steps,
      plan({
        raised: [
          { type: "client_trust", afterStep: "trust" },
          { type: "cost", afterStep: "offer" },
        ],
      }),
    );
    expect(beatAfter(beats, "trust")!.intents).toEqual([{ kind: "doubt", type: "client_trust" }]);
    expect(beatAfter(beats, "offer")!.intents).toEqual([{ kind: "doubt", type: "cost" }]);
    expect(beatAfter(beats, "question")!.intents).toEqual([{ kind: "reply", reply: "what_today" }]);
  });

  it("says an accepted answer before a raised doubt in the same turn", () => {
    const beats = buildBeats(
      steps,
      plan({
        accepted: [{ type: "cost", answeredInStep: "offer" }],
        raised: [{ type: "percentage", afterStep: "offer" }],
      }),
    );
    expect(beatAfter(beats, "offer")!.intents).toEqual([
      { kind: "accept", type: "cost" },
      { kind: "doubt", type: "percentage" },
    ]);
  });

  it("moves a doubt whose step this script does not have to the offer, or to the last ordinary step", () => {
    const raised = [{ type: "fca" as const, afterStep: "made_up_step" }];
    expect(beatAfter(buildBeats(steps, plan({ raised })), "offer")!.intents).toEqual([
      { kind: "doubt", type: "fca" },
    ]);

    const short = [step("who_and_why"), step("trust"), step("next_step")];
    const beats = buildBeats(short, plan({ raised }));
    expect(beatAfter(beats, "trust")!.intents).toEqual([{ kind: "doubt", type: "fca" }]);
    expect(beatAfter(beats, "next_step")!.intents).toEqual([
      { kind: "reply", reply: "call_back_later" },
    ]);
  });

  it("answers the find-out questions without describing a practice", () => {
    const withFindOut = assembleScript(SCRIPT_V1, {
      askForNames: [],
      askOnCall: [{ topic: "sectors", question: "TEST question?" }],
    }).steps;
    expect(beatAfter(buildBeats(withFindOut, plan()), "find_out")!.intents).toEqual([
      { kind: "reply", reply: "defer_details" },
    ]);
  });
});

describe("the fixed lines", () => {
  const everyIntent: Intent[] = [
    ...DOUBT_TYPES.flatMap((type) => [
      { kind: "doubt" as const, type },
      { kind: "accept" as const, type },
    ]),
    ...(
      [
        "greet",
        "time_ok",
        "recording_ok",
        "ack",
        "what_today",
        "defer_details",
        "ack_offer",
        "decline",
        "agree_meeting",
        "call_back_later",
        "stop_calling",
        "may_call_again",
      ] as const
    ).map((reply) => ({ kind: "reply" as const, reply })),
  ];

  it("every one of them passes the rule a model line has to pass", () => {
    for (const intent of everyIntent)
      expect(usableAccountantLine(cannedText([intent])), JSON.stringify(intent)).toBe(true);
  });

  it("joins the parts of one turn in order", () => {
    const text = cannedText([
      { kind: "accept", type: "cost" },
      { kind: "doubt", type: "percentage" },
    ]);
    expect(text).toBe(
      "I was going to ask about what it costs, but you've just covered that. What percentage of the commission would I get?",
    );
  });

  it("asks the model to raise a doubt in the playbook's words", () => {
    const text = askText([
      { kind: "doubt", type: "fca" },
      { kind: "reply", reply: "decline" },
    ]);
    expect(text).toContain(`"${doubtLabel("fca")}"`);
    expect(text).toContain(" Then: Say politely that this is not for you.");
  });
});

describe("a line the model wrote for the accountant", () => {
  it("is used when it states nothing that could be checked", () => {
    expect(usableAccountantLine("Yes, go on then.")).toBe(true);
  });

  it.each([
    ["a digit", "We have 40 clients."],
    ["a money sign", "It costs £ nothing?"],
    ["a percent sign", "What % do I get?"],
    ["an email sign", "Write to me @ the office."],
    ["a gap in brackets", "Hello [name]."],
    ["a line break", "Yes.\nGo on."],
    ["a company form", "We are Example Ltd, go on."],
    ["a web address", "See www dot something."],
    ["one character", "k"],
    ["a very long speech", "word ".repeat(100)],
  ])("is refused when it has %s", (_what, line) => {
    expect(usableAccountantLine(line)).toBe(false);
  });

  it("is refused when it is not text at all", () => {
    expect(usableAccountantLine(undefined)).toBe(false);
    expect(usableAccountantLine(12)).toBe(false);
  });
});

describe("the written conversation", () => {
  const short = [
    step("gatekeeper", ["TEST may I speak to [name]?"], true),
    step("who_and_why", [
      "Hi [name], it's [me]. I'm calling because [true reason from the firm's sheet].",
    ]),
    step("offer"),
  ];
  const beats = buildBeats(short, plan());
  const build = (modelLines?: Map<string, string>) =>
    buildConversation({
      steps: short,
      beats,
      salespersonName: "TEST Person A",
      openingReason: "TEST reason",
      modelLines,
    });

  it("starts with the notice, fills the script's gaps, and never writes a person's name for the accountant", () => {
    const conversation = build();
    expect(conversation.lines[0]).toEqual({ speaker: NOTE_SPEAKER, text: SIMULATED_NOTICE });
    expect(conversation.lines[1]).toEqual({ speaker: NOTE_SPEAKER, text: TEMPLATE_NOTICE });
    expect(conversation.lines[2]).toEqual({
      speaker: SALESPERSON,
      text: "Hi there, it's TEST Person A. I'm calling because TEST reason.",
      step: "who_and_why",
    });
    expect(conversation.lines[3]).toEqual({
      speaker: SIMULATED_ACCOUNTANT,
      text: "Yes, speaking. Go on.",
    });
    expect(conversation.lines.some((l) => l.text.includes("may I speak"))).toBe(false);
    expect(conversation.written).toBe("template");
    expect(conversation.lines).toHaveLength(6);
  });

  it("uses the model's lines when they are usable, tidied, and then leaves the template notice out", () => {
    const conversation = build(
      new Map([
        ["a1", "  Speaking,   go on. "],
        ["a2", "That is clear."],
      ]),
    );
    expect(conversation.written).toBe("model");
    expect(conversation.lines.filter((l) => l.speaker === NOTE_SPEAKER)).toEqual([
      { speaker: NOTE_SPEAKER, text: SIMULATED_NOTICE },
    ]);
    expect(
      conversation.lines.filter((l) => l.speaker === SIMULATED_ACCOUNTANT).map((l) => l.text),
    ).toEqual(["Speaking, go on.", "That is clear."]);
  });

  it("replaces one unusable model line by the fixed one and says the conversation is mixed", () => {
    const conversation = build(
      new Map([
        ["a1", "Speaking, go on."],
        ["a2", "We already have 300 clients."],
      ]),
    );
    expect(conversation.written).toBe("mixed");
    expect(conversation.lines.at(-1)).toEqual({
      speaker: SIMULATED_ACCOUNTANT,
      text: "Understood. That is clear enough.",
    });
  });
});

describe("whose line it is", () => {
  it("knows the note, the salesperson by role or by name, and takes everyone else for the accountant", () => {
    expect(speakerRole(" note ")).toBe("note");
    expect(speakerRole("Salesperson")).toBe("salesperson");
    expect(speakerRole("salesperson (TEST)")).toBe("salesperson");
    expect(speakerRole("TEST Person A", " test person a ")).toBe("salesperson");
    expect(speakerRole("TEST Person A")).toBe("accountant");
    expect(speakerRole(SIMULATED_ACCOUNTANT, "TEST Person A")).toBe("accountant");
  });
});
