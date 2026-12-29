/** The pure rule of a table row that opens a page when it is pressed anywhere. */

/** What keeps its own press inside a row: links, buttons, fields, and the pop-ups of an info button. */
export const ROW_CONTROLS =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='tooltip'], [popover]";

/**
 * True when a press on a row should open the row's page: a plain press with the main button, not on a control
 * inside the row, not already used by something else, and not the end of selecting text in the row.
 */
export function rowPressOpens(press: {
  /** The press landed on, or inside, one of ROW_CONTROLS. */
  onControl: boolean;
  /** The text selected in the window when the press ended. */
  selectedText: string;
  /** Something inside the row already took the press. */
  handled: boolean;
  /** 0 is the main button. */
  button: number;
}): boolean {
  if (press.onControl || press.handled || press.button !== 0) return false;
  return press.selectedText.trim() === "";
}
