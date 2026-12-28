/**
 * What a key does on the app's choose-one list (Select). Pure, so the keyboard rules can be tested without a
 * browser: Enter, Space or the arrows open the list; arrows, Home and End move; a letter jumps to the next
 * option starting with it; Enter or Space chooses; Escape closes.
 */
export type SelectKeyState = {
  /** The option labels, in the order shown. */
  labels: string[];
  open: boolean;
  /** The highlighted option while the list is open, or -1. */
  active: number;
  /** The option that holds the current value, or -1 when nothing is chosen. */
  chosen: number;
};

export type SelectKeyAction =
  | { do: "show"; at: number }
  | { do: "move"; to: number }
  | { do: "choose"; index: number }
  | { do: "close" };

/** `handled` says the key is ours: the browser's own reaction to it (scrolling, submitting) is switched off. */
export type SelectKeyResult = { action: SelectKeyAction; handled: boolean } | null;

export function selectKey(
  key: string,
  state: SelectKeyState,
  withModifier = false,
): SelectKeyResult {
  const { labels, open, active } = state;
  if (labels.length === 0) return null;
  const last = labels.length - 1;
  const at = Math.max(0, state.chosen);
  const clamp = (index: number) => Math.max(0, Math.min(last, index));

  if (key === "ArrowDown" || key === "ArrowUp") {
    return {
      action: open
        ? { do: "move", to: clamp(active + (key === "ArrowDown" ? 1 : -1)) }
        : { do: "show", at },
      handled: true,
    };
  }
  if (key === "Home" || key === "End") {
    return open ? { action: { do: "move", to: key === "Home" ? 0 : last }, handled: true } : null;
  }
  if (key === "Enter" || key === " ") {
    return {
      action: open && active >= 0 ? { do: "choose", index: active } : { do: "show", at },
      handled: true,
    };
  }
  if (key === "Escape") {
    return open ? { action: { do: "close" }, handled: true } : null;
  }
  if (key.length === 1 && /\S/.test(key) && !withModifier) {
    // The next option that starts with this letter, looking on from the active one.
    const letter = key.toLowerCase();
    const from = open ? active : at;
    for (let step = 1; step <= labels.length; step++) {
      const index = (from + step) % labels.length;
      if (labels[index].toLowerCase().startsWith(letter)) {
        return {
          action: open ? { do: "move", to: index } : { do: "show", at: index },
          handled: false,
        };
      }
    }
  }
  return null;
}
