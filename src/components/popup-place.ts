/**
 * Where a pop-up goes on screen: the tooltip of an info button and the list of a choose-one field.
 * Both are placed from the position of their button, so nothing can cut them off. Pure numbers, in pixels.
 */

type Box = { top: number; bottom: number; left: number; right: number; width: number };
type View = { width: number; height: number };

const TIP_GAP = 6; // between the button and the tooltip
const TIP_EDGE = 8; // kept free at the window edges

/**
 * The tooltip opens below its button (or above, with `above`), flips to the other side when there is no room
 * there but there is on the other, and moves sideways to stay inside the window.
 */
export function tipPlace(
  button: Box,
  tip: { width: number; height: number },
  view: View,
  side: "left" | "right",
  above: boolean,
): { top: number; left: number } {
  const below = button.bottom + TIP_GAP;
  const over = button.top - TIP_GAP - tip.height;
  const fitsBelow = below + tip.height <= view.height - TIP_EDGE;
  const fitsOver = over >= TIP_EDGE;
  const top = above
    ? fitsOver || !fitsBelow
      ? over
      : below
    : fitsBelow || !fitsOver
      ? below
      : over;
  const wanted = side === "left" ? button.left - TIP_EDGE : button.right + TIP_EDGE - tip.width;
  const left = Math.min(
    Math.max(wanted, TIP_EDGE),
    Math.max(TIP_EDGE, view.width - tip.width - TIP_EDGE),
  );
  return { top: Math.max(TIP_EDGE, top), left };
}

export type ListPlace = {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxHeight: number;
};

/**
 * The list of a choose-one field opens under its button, as wide as the button at least. With little room
 * below and more above it opens upwards. Its height is what the window leaves, between 120 and 360.
 */
export function listPlace(button: Box, view: View): ListPlace {
  const below = view.height - button.bottom - 12;
  const above = button.top - 12;
  const up = below < 180 && above > below;
  return {
    left: Math.max(8, Math.min(button.left, view.width - button.width - 8)),
    minWidth: button.width,
    maxHeight: Math.max(120, Math.min(360, up ? above : below)),
    ...(up ? { bottom: view.height - button.top + 4 } : { top: button.bottom + 4 }),
  };
}
