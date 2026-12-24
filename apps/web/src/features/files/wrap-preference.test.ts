import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWrap, saveWrap } from "./wrap-preference";

describe("wrap preference", () => {
  beforeEach(() => {
    // Tests run outside a browser: a minimal stand-in for localStorage.
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is off until turned on, and remembered", () => {
    expect(readWrap()).toBe(false);
    saveWrap(true);
    expect(readWrap()).toBe(true);
    saveWrap(false);
    expect(readWrap()).toBe(false);
  });

  it("is off when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => saveWrap(true)).not.toThrow();
    expect(readWrap()).toBe(false);
  });
});
