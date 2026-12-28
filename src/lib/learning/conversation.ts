import { fillPlaceholders, piecesToText } from "@/components/fill";
import type { SheetStep } from "../playbook/sheet";
import { doubtLabel, type DoubtType } from "./doubts";
import type { PersonaPlan } from "./personas";
import {
  NOTE_SPEAKER,
  SALESPERSON,
  SIMULATED_ACCOUNTANT,
  SIMULATED_NOTICE,
  TEMPLATE_NOTICE,
} from "./settings";

/** One line of a transcript, as it travels through the webhook. `step` is an optional hint: the script step a salesperson line belongs to. */
export type TranscriptLine = { speaker: string; text: string; step?: string };

type Reply =
  | "greet"
  | "time_ok"
  | "recording_ok"
  | "ack"
  | "what_today"
  | "defer_details"
  | "ack_offer"
  | "decline"
  | "agree_meeting"
  | "call_back_later"
  | "stop_calling"
  | "may_call_again";

export type Intent =
  | { kind: "doubt"; type: DoubtType }
  | { kind: "accept"; type: DoubtType }
  | { kind: "reply"; reply: Reply };

/** One turn of the made-up accountant: what they answer to, and what they mean to say. */
export type Beat = {
  id: string;
  afterStep: string;
  /** The script lines just spoken, with their gaps left open: this is what the model sees. No firm data. */
  scriptLines: string[];
  intents: Intent[];
};

/**
 * The fixed lines, used when the model is not available or gives a line we cannot use.
 * None of them states anything about a firm: no names, no numbers, no places, no sectors.
 */
const CANNED_DOUBT: Record<DoubtType, string> = {
  client_trust:
    "My worry is my clients. If this goes badly it is my name they see, and their trust in me that suffers.",
  extra_work: "Honestly, I can't take on anything that means extra work for me right now.",
  cost: "What does it cost me to be part of this?",
  earnings: "And what would I actually earn from it?",
  credit_score: "Would this leave a mark on my client's credit score?",
  commission_allowed:
    "I'm not sure I'm even allowed to take commission. My professional body has rules about that.",
  fca: "Are you authorised by the FCA?",
  other_broker: "We already pass clients who need finance to a broker we know.",
  new_company: "I haven't come across Capzy before. Who else uses you?",
  percentage: "What percentage of the commission would I get?",
};

const ACCEPT_TOPIC: Record<DoubtType, string> = {
  client_trust: "what this would mean for my clients' trust in me",
  extra_work: "how much extra work this would be for me",
  cost: "what it costs",
  earnings: "what I would earn",
  credit_score: "my client's credit score",
  commission_allowed: "whether I'm allowed to take commission",
  fca: "your FCA status",
  other_broker: "the broker we already use",
  new_company: "who else uses you",
  percentage: "the percentage",
};

const CANNED_REPLY: Record<Reply, string> = {
  greet: "Yes, speaking. Go on.",
  time_ok: "I have a couple of minutes, go ahead.",
  recording_ok: "Yes, that's fine, you can record.",
  ack: "Right, I see.",
  what_today: "It depends on the client. I'd rather hear what you do first.",
  defer_details:
    "I'd rather not go through the details of the practice on a first call. Ask me again when we speak properly.",
  ack_offer: "Understood. That is clear enough.",
  decline: "Thank you, but it's not for us.",
  agree_meeting: "Yes, I'd like to go ahead. Let's book the fifteen minutes.",
  call_back_later: "Not right now. Call me back in a couple of weeks and we can look at it then.",
  stop_calling: "Yes, please don't call again.",
  may_call_again: "No, that's fine. You can try again another time.",
};

/** What the model is asked to express for each intent. */
const ASK_REPLY: Record<Reply, string> = {
  greet: "Confirm briefly that you are the right person and let them continue.",
  time_ok: "Say you have a couple of minutes.",
  recording_ok: "Agree to the call being recorded.",
  ack: "Acknowledge what was said, briefly and neutrally.",
  what_today:
    "Do not describe what your practice does. Say it depends on the client and that you would rather hear their side first.",
  defer_details:
    "Decline politely to give details about your practice on a first call; say they can ask again when you speak properly.",
  ack_offer: "Say briefly that the offer is clear.",
  decline: "Say politely that this is not for you.",
  agree_meeting: "Say you would like to go ahead and agree to book the short meeting.",
  call_back_later: "Say not now, and ask them to call back in a couple of weeks.",
  stop_calling: "Say yes, you would like them not to call again.",
  may_call_again: "Say no, they may try again another time.",
};

export function cannedText(intents: Intent[]): string {
  return intents
    .map((intent) => {
      if (intent.kind === "doubt") return CANNED_DOUBT[intent.type];
      if (intent.kind === "accept")
        return `I was going to ask about ${ACCEPT_TOPIC[intent.type]}, but you've just covered that.`;
      return CANNED_REPLY[intent.reply];
    })
    .join(" ");
}

export function askText(intents: Intent[]): string {
  return intents
    .map((intent) => {
      if (intent.kind === "doubt")
        return `Raise this doubt clearly, in your own words, as a worry or a question: "${doubtLabel(intent.type)}"`;
      if (intent.kind === "accept")
        return `Say that you had been wondering about ${ACCEPT_TOPIC[intent.type]}, and that what the salesperson just said answers it.`;
      return ASK_REPLY[intent.reply];
    })
    .join(" Then: ");
}

const FALLBACK_REPLY: Record<string, Reply> = {
  who_and_why: "greet",
  permission: "time_ok",
  recording: "recording_ok",
  trust: "ack",
  question: "what_today",
  find_out: "defer_details",
};

/**
 * The turns of the made-up accountant, in the order of the firm's assembled script.
 * Pure: same steps and same plan give the same turns.
 */
export function buildBeats(steps: SheetStep[], plan: PersonaPlan): Beat[] {
  const declined = plan.outcome === "not_interested" || plan.outcome === "do_not_contact";
  const spoken = steps.filter((s) => {
    if (s.branch) return false; // the line for a receptionist is not part of the conversation
    if (s.id === "not_interested") return declined;
    if (s.id === "next_step") return !declined;
    return true;
  });
  // A doubt whose step this script does not have is raised after the offer, or after the last ordinary step.
  const ordinary = spoken.filter((s) => s.id !== "next_step" && s.id !== "not_interested");
  const home = (wanted: string) =>
    spoken.some((s) => s.id === wanted)
      ? wanted
      : (ordinary.find((s) => s.id === "offer") ?? ordinary.at(-1) ?? spoken[0])?.id;

  return spoken.map((step, i) => {
    const intents: Intent[] = [
      ...plan.accepted
        .filter((a) => home(a.answeredInStep) === step.id)
        .map((a) => ({ kind: "accept" as const, type: a.type })),
      ...plan.raised
        .filter((d) => home(d.afterStep) === step.id)
        .map((d) => ({ kind: "doubt" as const, type: d.type })),
    ];
    if (step.id === "offer") {
      if (declined) intents.push({ kind: "reply", reply: "decline" });
      else if (intents.length === 0) intents.push({ kind: "reply", reply: "ack_offer" });
    } else if (step.id === "next_step") {
      intents.push({
        kind: "reply",
        reply: plan.outcome === "joined" ? "agree_meeting" : "call_back_later",
      });
    } else if (step.id === "not_interested") {
      intents.push({
        kind: "reply",
        reply: plan.outcome === "do_not_contact" ? "stop_calling" : "may_call_again",
      });
    } else if (intents.length === 0) {
      intents.push({ kind: "reply", reply: FALLBACK_REPLY[step.id] ?? "ack" });
    }
    return { id: `a${i + 1}`, afterStep: step.id, scriptLines: step.say, intents };
  });
}

/**
 * A line of the made-up accountant must not state anything checkable: no digits, no money, no web address,
 * no company form. A line that does is replaced by the fixed one.
 */
export function usableAccountantLine(text: unknown): text is string {
  if (typeof text !== "string") return false;
  const t = text.trim();
  if (t.length < 2 || t.length > 400) return false;
  if (/[\d£$€%@\[\]<>{}\n]/.test(t)) return false;
  if (/\b(ltd|limited|llp|plc|https?|www)\b/i.test(t)) return false;
  return true;
}

export type Conversation = { lines: TranscriptLine[]; written: "model" | "template" | "mixed" };

/**
 * Puts the transcript together. The salesperson's lines are the script lines, word for word, with the
 * values of the firm's call sheet written in. Two things are deliberately NOT written in:
 *   * the name of the person to ask for: the other speaker is made up, and a real name on a made-up
 *     conversation would put invented words in a real person's mouth. The greeting says "there".
 *   * anything the call sheet does not hold.
 * `modelLines`: the accountant's lines from the model, by beat id; a missing or unusable one falls back to the fixed line.
 */
export function buildConversation(input: {
  steps: SheetStep[];
  beats: Beat[];
  salespersonName: string;
  openingReason: string;
  modelLines?: Map<string, string> | null;
}): Conversation {
  const byStep = new Map(input.beats.map((b) => [b.afterStep, b]));
  const body: TranscriptLine[] = [];
  let fromModel = 0;
  let fromTemplate = 0;
  for (const step of input.steps) {
    const beat = byStep.get(step.id);
    if (!beat || step.branch) continue;
    const said = step.say
      .map((line) =>
        piecesToText(
          fillPlaceholders(line, {
            theirName: "there",
            myName: input.salespersonName,
            reason: input.openingReason,
          }),
        ),
      )
      .join(" ");
    body.push({ speaker: SALESPERSON, text: said, step: step.id });
    const candidate = input.modelLines?.get(beat.id);
    if (usableAccountantLine(candidate)) {
      fromModel++;
      body.push({ speaker: SIMULATED_ACCOUNTANT, text: candidate.trim().replace(/\s+/g, " ") });
    } else {
      fromTemplate++;
      body.push({ speaker: SIMULATED_ACCOUNTANT, text: cannedText(beat.intents) });
    }
  }
  const written = fromTemplate === 0 ? "model" : fromModel === 0 ? "template" : "mixed";
  const notes: TranscriptLine[] = [{ speaker: NOTE_SPEAKER, text: SIMULATED_NOTICE }];
  if (written === "template") notes.push({ speaker: NOTE_SPEAKER, text: TEMPLATE_NOTICE });
  return { lines: [...notes, ...body], written };
}

/** Whose line is it? Notes belong to nobody; the salesperson is named by role or by the name on the call. */
export function speakerRole(
  speaker: string,
  salespersonName?: string | null,
): "note" | "salesperson" | "accountant" {
  const s = speaker.trim().toLowerCase();
  if (s === NOTE_SPEAKER.toLowerCase()) return "note";
  if (
    s === SALESPERSON.toLowerCase() ||
    s.startsWith("salesperson") ||
    (salespersonName && s === salespersonName.trim().toLowerCase())
  )
    return "salesperson";
  return "accountant";
}
