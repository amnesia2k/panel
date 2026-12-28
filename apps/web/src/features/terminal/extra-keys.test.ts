import { describe, expect, it } from "vitest";
import { applyModifiers, extraKeySequence, NO_MODIFIERS } from "./extra-keys";

const CTRL = { ctrl: true, alt: false };
const ALT = { ctrl: false, alt: true };

describe("the phone's extra key row", () => {
  it.each([
    ["esc", "\x1b"],
    ["tab", "\t"],
    ["|", "|"],
    ["~", "~"],
    ["/", "/"],
    ["-", "-"],
  ] as const)("%s sends what the key on a keyboard sends", (key, sequence) => {
    expect(extraKeySequence(key, NO_MODIFIERS, false)).toBe(sequence);
  });

  it("arrows use normal mode at the shell prompt and application mode in vim or less", () => {
    expect(extraKeySequence("up", NO_MODIFIERS, false)).toBe("\x1b[A");
    expect(extraKeySequence("down", NO_MODIFIERS, false)).toBe("\x1b[B");
    expect(extraKeySequence("right", NO_MODIFIERS, false)).toBe("\x1b[C");
    expect(extraKeySequence("left", NO_MODIFIERS, false)).toBe("\x1b[D");
    expect(extraKeySequence("up", NO_MODIFIERS, true)).toBe("\x1bOA");
    expect(extraKeySequence("left", NO_MODIFIERS, true)).toBe("\x1bOD");
  });

  it("Ctrl and Alt on an arrow send xterm's modifier parameter", () => {
    expect(extraKeySequence("left", CTRL, false)).toBe("\x1b[1;5D");
    expect(extraKeySequence("right", ALT, true)).toBe("\x1b[1;3C");
    expect(extraKeySequence("up", { ctrl: true, alt: true }, false)).toBe("\x1b[1;7A");
  });

  it("Ctrl and Alt themselves send nothing: they arm the next key", () => {
    expect(extraKeySequence("ctrl", NO_MODIFIERS, false)).toBe("");
    expect(extraKeySequence("alt", CTRL, false)).toBe("");
  });

  it("sticky Ctrl turns the next letter typed into its control character", () => {
    expect(applyModifiers("c", CTRL)).toBe("\x03");
    expect(applyModifiers("C", CTRL)).toBe("\x03");
    expect(applyModifiers("d", CTRL)).toBe("\x04");
    expect(applyModifiers("w", CTRL)).toBe("\x17");
    expect(applyModifiers("[", CTRL)).toBe("\x1b");
    expect(applyModifiers(" ", CTRL)).toBe("\x00");
  });

  it("sticky Alt prefixes ESC, as terminals send Meta", () => {
    expect(applyModifiers("b", ALT)).toBe("\x1bb");
    expect(applyModifiers("x", { ctrl: true, alt: true })).toBe("\x1b\x18");
    expect(extraKeySequence("esc", ALT, false)).toBe("\x1b\x1b");
  });

  it("text without a modifier, and Ctrl on a whole word, pass through", () => {
    expect(applyModifiers("ls", NO_MODIFIERS)).toBe("ls");
    expect(applyModifiers("ls", CTRL)).toBe("ls");
  });
});
