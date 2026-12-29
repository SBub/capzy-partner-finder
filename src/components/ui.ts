/**
 * Shared Tailwind class strings, so buttons and boxes look the same everywhere.
 * The colours, fonts, corners and shadow come from the tokens in src/app/globals.css.
 */
const control =
  "inline-flex items-center justify-center gap-2 rounded-full font-display font-semibold whitespace-nowrap disabled:cursor-not-allowed";
/**
 * Every button is one shape in one of three sizes, so two buttons side by side always match: give both the
 * same size and only the variant differs. "md" is the submit button on capzy.com/partners/apply (44px high,
 * 22px side padding, Sora 14px semibold); "sm" is field height, for toolbars; "xs" sits inside a line of text.
 * Where the pointer is a finger ("pointer-coarse": phones and tablets) the two small sizes grow to about 44px,
 * and so do the fields. A mouse sees no change.
 */
const BUTTON_SIZE = {
  md: "h-11 px-[22px] text-sm",
  sm: "h-9 px-4 text-[13px] pointer-coarse:h-11",
  xs: "h-7 px-2.5 text-xs pointer-coarse:h-9",
};
const BUTTON_VARIANT = {
  /** Lime, filled: the main action. */
  primary:
    "border border-transparent bg-lime text-ink hover:brightness-105 disabled:bg-hairline disabled:text-placeholder",
  /** White with an outline. */
  secondary:
    "border border-line-strong bg-surface text-ink hover:border-ink hover:bg-mint disabled:opacity-50",
  /** Outlined in red: removes something. */
  danger: "border border-bad-line bg-surface text-bad hover:bg-bad-bg disabled:opacity-50",
};
export type ButtonVariant = keyof typeof BUTTON_VARIANT;
export type ButtonSize = keyof typeof BUTTON_SIZE;
export function buttonClass(variant: ButtonVariant = "secondary", size: ButtonSize = "sm"): string {
  return `${control} ${BUTTON_SIZE[size]} ${BUTTON_VARIANT[variant]}`;
}
/** Shorthands for the common ones. For a pair of buttons use the Button component with one size for both. */
export const btn = buttonClass("secondary", "sm");
export const btnPrimary = buttonClass("primary", "md");
export const btnPrimarySmall = buttonClass("primary", "sm");
export const card = "rounded-card border border-line-soft bg-surface p-5";
/**
 * Form fields, as on capzy.com/partners/apply: 1px #dde3e0 border, 11px corners, 13px text, #9aaaa0 placeholder.
 * Focus: leaf border and a 3px mint ring. Error (aria-invalid): red border, pale red ring. Hover changes nothing.
 */
const field =
  "block w-full rounded-field border border-line bg-surface text-[13px] leading-[19.5px] font-normal text-ink placeholder:text-placeholder outline-none transition-[border-color,box-shadow] duration-150 focus:border-leaf focus:ring-[3px] focus:ring-mint aria-invalid:border-danger aria-invalid:focus:ring-danger-bg disabled:bg-hairline disabled:text-placeholder";
/** One-line field: 36px high, 12px side padding. For a finger: 44px high, and 16px text so a phone does not zoom in on focus. */
export const input = `${field} h-9 px-3 py-0 pointer-coarse:h-11 pointer-coarse:text-base`;
export const textarea = `${field} min-h-20 resize-y px-3 py-2 pointer-coarse:text-base`;
/** Field label: 13px semibold, 7px above the field. */
export const label = "mb-[7px] block text-[13px] leading-[19.5px] font-semibold text-ink";
/** A checkbox or radio with its text: 12px gap, 13px semibold. */
export const checkRow = "flex items-start gap-3 text-[13px] leading-5 font-semibold text-ink";
export const h1 = "font-display text-2xl font-extrabold tracking-[-0.03em] text-ink";
export const h2 = "font-display text-[17px] font-extrabold tracking-[-0.02em] text-ink";
export const muted = "text-sm text-ink-soft";
export const link = "font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong";
/** One short line about the search or the group, above the list. */
export const statusLine = "text-[13px] leading-5 text-ink-soft";
/** Small capital label, used for table headings. */
export const eyebrow = "text-[11px] font-bold uppercase tracking-[0.08em] text-leaf";
const box = "rounded-field border px-3 py-2 text-sm";
export const errorBox = `${box} border-bad-line bg-bad-bg text-bad`;
export const okBox = `${box} border-good-line bg-good-bg text-good`;
export const noteBox = `${box} border-warn-line bg-warn-bg text-warn`;
export const pill =
  "inline-flex items-center rounded-full border px-2 py-[3px] text-xs leading-4 font-bold whitespace-nowrap";

export const PILL_TONE: Record<string, string> = {
  neutral: "border-line bg-surface text-ink-faint",
  good: "border-good-line bg-good-bg text-good",
  warn: "border-warn-line bg-warn-bg text-warn",
  bad: "border-bad-line bg-bad-bg text-bad",
  info: "border-info-line bg-info-bg text-info",
  /* ours: "someone is on it now", told apart from the blue of a call back */
  busy: "border-[#c9bdea] bg-[#efeafa] text-[#43337f]",
  quiet: "border-line bg-stone-100 text-ink-soft",
  alert: "border-ink bg-ink text-white",
};
export const STATUS_TONE: Record<string, string> = {
  // One colour, one meaning. The charts on the Results page use the same hues for the same outcomes.
  notes_missing: "alert",
  reserved: "busy",
  new: "neutral",
  no_answer: "quiet",
  call_back: "info",
  joined: "good",
  not_interested: "warn",
  do_not_contact: "bad",
};
/** The small dot before a status word in the Firms list. Outcomes carry the hue they have in the Results charts. */
export const STATUS_DOT: Record<string, string> = {
  new: "border border-line-strong bg-surface",
  reserved: "bg-[#7a5cc0]",
  call_back: "bg-[#3b7fc4]",
  no_answer: "bg-[#9aa5a0]",
  joined: "bg-[#1f8a5b]",
  not_interested: "bg-[#c99a00]",
  do_not_contact: "bg-[#b83228]",
  notes_missing: "bg-ink",
};
export const CALL_TONE: Record<string, string> = {
  not_checked: "neutral",
  ok_to_call: "good",
  do_not_call: "bad",
};
