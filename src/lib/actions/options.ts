export type FormState = {
  error?: string;
  ok?: string;
  /** Where to go to see why, shown after the error. */ link?: { href: string; label: string };
};

export const RESULTS = [
  "joined",
  "not_interested",
  "call_back",
  "do_not_contact",
  "no_answer",
] as const;
export type CallResult = (typeof RESULTS)[number];

export const WRONG_OPTIONS = [
  { id: "not_an_accountant", label: "Not an accountant" },
  { id: "wrong_person", label: "Wrong person" },
  { id: "closed", label: "Closed" },
  { id: "duplicate", label: "Duplicate" },
] as const;
