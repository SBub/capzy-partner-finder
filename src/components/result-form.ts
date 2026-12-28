import type { CallResult } from "@/lib/actions/options";

/** The pure rules of the result form: which fields a chosen result brings with it. */

export const RESULT_OPTIONS: { id: CallResult; label: string }[] = [
  { id: "joined", label: "Joined" },
  { id: "call_back", label: "Call back" },
  { id: "not_interested", label: "Not interested" },
  { id: "do_not_contact", label: "Do not contact" },
  { id: "no_answer", label: "No answer" },
];

export type ResultFields = {
  /** The result shown as chosen: what the person picked, else what a simulated conversation ended with. */
  result: CallResult | "";
  /** True while the shown result is only the conversation's, not yet the person's own choice. */
  suggested: boolean;
  /** "Call back" needs its date. */
  callbackDate: boolean;
  /** "Do not contact" is permanent, and says so before it is saved. */
  permanentWarning: boolean;
  /**
   * Without a recording the person is the only source, so the main doubt is asked for: null with a recording,
   * else whether it must be chosen (not for "No answer": nobody spoke) and the options to choose from.
   */
  mainDoubt: {
    required: boolean;
    label: string;
    placeholder: string;
    options: { value: string; label: string }[];
  } | null;
};

export function resultFields({
  chosen,
  impliedResult,
  recordingRefused,
  doubts,
}: {
  chosen: CallResult | "";
  impliedResult: CallResult | null;
  recordingRefused: boolean;
  doubts: string[];
}): ResultFields {
  // The conversation may arrive after the form is on screen: what the person picked always wins.
  const result: CallResult | "" = chosen || impliedResult || "";
  const required = recordingRefused && result !== "no_answer";
  return {
    result,
    suggested: chosen === "" && !!impliedResult,
    callbackDate: result === "call_back",
    permanentWarning: result === "do_not_contact",
    mainDoubt: recordingRefused
      ? {
          required,
          label: `Main doubt${required ? "" : " (optional)"}`,
          placeholder: required ? "Choose the main doubt" : "Not chosen",
          options: [
            ...(required ? [] : [{ value: "", label: "Not chosen" }]),
            ...doubts.map((doubt) => ({ value: doubt, label: doubt })),
            { value: "No doubt raised", label: "No doubt raised" },
            { value: "Another doubt (see notes)", label: "Another doubt (write it in the notes)" },
          ],
        }
      : null,
  };
}
