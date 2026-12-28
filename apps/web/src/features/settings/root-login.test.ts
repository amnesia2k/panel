import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dismissSuggestion, readSuggestionDismissed, rootLoginSavedMessage, rootOffWarning, shouldSuggestRootOff } from "./root-login";

describe("root login", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("says before turning it off which sessions end, yours first", () => {
    expect(rootOffWarning(2, true)).toMatch(/logs you out too/);
    expect(rootOffWarning(0, false)).toBe("Root has no open panel sessions now.");
    expect(rootOffWarning(1, false)).toBe("This ends root's 1 open panel session.");
    expect(rootOffWarning(3, false)).toBe("This ends root's 3 open panel sessions.");
  });

  it("reports what the change did", () => {
    expect(rootLoginSavedMessage(true, 0)).toBe("Saved. Root may log in to the panel.");
    expect(rootLoginSavedMessage(false, 2)).toMatch(/2 root sessions were logged out/);
  });

  it("suggests turning root off only to an admin, once an admin account exists, until dismissed", () => {
    const base = { isAdmin: true, allowRoot: true, adminUserDone: true, dismissed: false };
    expect(shouldSuggestRootOff(base)).toBe(true);
    expect(shouldSuggestRootOff({ ...base, adminUserDone: false })).toBe(false);
    expect(shouldSuggestRootOff({ ...base, allowRoot: false })).toBe(false);
    expect(shouldSuggestRootOff({ ...base, allowRoot: undefined })).toBe(false);
    expect(shouldSuggestRootOff({ ...base, isAdmin: false })).toBe(false);
    expect(shouldSuggestRootOff({ ...base, dismissed: true })).toBe(false);
  });

  it("remembers Not now in this browser", () => {
    expect(readSuggestionDismissed()).toBe(false);
    dismissSuggestion();
    expect(readSuggestionDismissed()).toBe(true);
  });
});
