/**
 * Whether to use the plain text editor: Monaco is built for a mouse and a
 * keyboard and is hard to use by touch, so phones and touch-only tablets
 * get a textarea with the same save rules. People can switch either way;
 * the choice is remembered in this browser.
 */
const STORAGE_KEY = "panel.editor.plain";

export function prefersPlainEditor(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch {
    // Storage may be blocked; fall back to the device.
  }
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function savePlainEditor(plain: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, plain ? "1" : "0");
  } catch {
    // Private windows may block storage; the choice holds for this visit.
  }
}
