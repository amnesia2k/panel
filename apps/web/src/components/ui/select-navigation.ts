/**
 * Which option a key moves to in the Select's list. Pure, so the keyboard
 * rules are tested without a browser. Returns null when the key isn't one
 * the list handles.
 */
export function nextIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : Math.min(current + 1, count - 1);
    case "ArrowUp":
      return current < 0 ? count - 1 : Math.max(current - 1, 0);
    case "Home":
    case "PageUp":
      return 0;
    case "End":
    case "PageDown":
      return count - 1;
    default:
      return null;
  }
}

/**
 * Type-ahead: the first option after the current one whose label starts
 * with what was typed, wrapping around, so pressing "d" twice walks
 * through every option starting with d. Case is ignored.
 */
export function matchIndex(labels: readonly string[], typed: string, current: number): number | null {
  const needle = typed.toLowerCase();
  if (!needle) return null;
  // A repeated single letter cycles; a longer word stays on a match that still fits.
  const start = needle.length === 1 ? current + 1 : Math.max(current, 0);
  for (let step = 0; step < labels.length; step++) {
    const index = (start + step) % labels.length;
    if (labels[index]?.toLowerCase().startsWith(needle)) return index;
  }
  return null;
}
