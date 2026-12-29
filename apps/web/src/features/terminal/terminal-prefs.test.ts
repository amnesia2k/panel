import { describe, expect, it } from "vitest";
import { clampFontSize, DEFAULT_PREFS, parsePrefs, pinchFontSize, readPrefs } from "./terminal-prefs";

describe("terminal preferences", () => {
  it("default to the Nerd Font, the panel's colours and starting in /", () => {
    expect(DEFAULT_PREFS).toEqual({
      font: "meslo",
      fontSize: 14,
      theme: "panel",
      cursorStyle: "block",
      cursorBlink: true,
      scrollback: 10_000,
      startIn: "root",
      keysNoteDismissed: false,
    });
  });

  it("keep what was saved and repair only the broken fields", () => {
    const prefs = parsePrefs({ font: "jetbrains", fontSize: 99, theme: "nope", startIn: "home", scrollback: "lots" });
    expect(prefs.font).toBe("jetbrains");
    expect(prefs.startIn).toBe("home");
    expect(prefs.fontSize).toBe(14);
    expect(prefs.theme).toBe("panel");
    expect(prefs.scrollback).toBe(10_000);
  });

  it("survive storage that holds junk or throws", () => {
    expect(readPrefs({ getItem: () => "{not json" })).toEqual(DEFAULT_PREFS);
    expect(
      readPrefs({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
  });

  it("pinch to zoom follows the fingers and stays between 8 and 32 px", () => {
    expect(pinchFontSize(14, 100, 200)).toBe(28);
    expect(pinchFontSize(14, 100, 50)).toBe(8);
    expect(pinchFontSize(20, 100, 400)).toBe(32);
    expect(pinchFontSize(14, 0, 100)).toBe(14);
    expect(clampFontSize(Number.NaN)).toBe(14);
  });
});
