import { describe, expect, it } from "vitest";
import { forgetResumeKey, pruneResumeKeys, rememberResumeKey, resumeKeyFor } from "./resume-keys";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const items = new Map<string, string>();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
}

describe("resume keys", () => {
  it("are kept per terminal and dropped when it ends or the server no longer has it", () => {
    const storage = memoryStorage();
    rememberResumeKey("a", "key-a", storage);
    rememberResumeKey("b", "key-b", storage);
    expect(resumeKeyFor("a", storage)).toBe("key-a");
    forgetResumeKey("a", storage);
    expect(resumeKeyFor("a", storage)).toBeUndefined();
    pruneResumeKeys([], storage);
    expect(resumeKeyFor("b", storage)).toBeUndefined();
  });

  it("ignore junk in storage", () => {
    const storage = memoryStorage();
    storage.setItem("panel.terminal.resume", '{"a": 1}');
    expect(resumeKeyFor("a", storage)).toBeUndefined();
  });
});
