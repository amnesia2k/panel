import { describe, expect, it } from "vitest";
import { matchIndex, nextIndex } from "./select-navigation";

describe("nextIndex", () => {
  it("moves down and up, stopping at the ends", () => {
    expect(nextIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextIndex("ArrowDown", 2, 3)).toBe(2);
    expect(nextIndex("ArrowUp", 1, 3)).toBe(0);
    expect(nextIndex("ArrowUp", 0, 3)).toBe(0);
  });

  it("starts from the matching end when nothing is highlighted", () => {
    expect(nextIndex("ArrowDown", -1, 3)).toBe(0);
    expect(nextIndex("ArrowUp", -1, 3)).toBe(2);
  });

  it("jumps to the first and last", () => {
    expect(nextIndex("Home", 2, 5)).toBe(0);
    expect(nextIndex("End", 0, 5)).toBe(4);
  });

  it("ignores other keys and empty lists", () => {
    expect(nextIndex("a", 0, 3)).toBeNull();
    expect(nextIndex("ArrowDown", -1, 0)).toBeNull();
  });
});

describe("matchIndex", () => {
  const labels = ["deploy", "ola", "dave", "Olu"];

  it("finds the next label starting with a letter, wrapping around", () => {
    expect(matchIndex(labels, "d", -1)).toBe(0);
    expect(matchIndex(labels, "d", 0)).toBe(2);
    expect(matchIndex(labels, "d", 2)).toBe(0);
  });

  it("ignores case", () => {
    expect(matchIndex(labels, "o", 1)).toBe(3);
  });

  it("keeps a longer word on the option that still matches", () => {
    expect(matchIndex(labels, "ol", 1)).toBe(1);
    expect(matchIndex(labels, "olu", 1)).toBe(3);
  });

  it("returns null with no match", () => {
    expect(matchIndex(labels, "z", 0)).toBeNull();
    expect(matchIndex(labels, "", 0)).toBeNull();
  });
});
