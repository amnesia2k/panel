const STORAGE_KEY = "panel.files.wrap";

/** Whether long lines wrap in the file viewer. Storage can be blocked, so reads never throw. */
export function readWrap(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

/** Remembers the choice for this browser, so every file opens the same way. */
export function saveWrap(wrap: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, wrap ? "on" : "off");
  } catch {
    // Private windows may block storage; the choice still holds for this visit.
  }
}
