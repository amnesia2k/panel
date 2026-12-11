import { describe, expect, it } from "vitest";
import { formatUptime } from "./health-format";

describe("formatUptime", () => {
  it.each([
    [0, "0m"],
    [59, "0m"],
    [7 * 60, "7m"],
    [2 * 3_600 + 15 * 60, "2h 15m"],
    [3 * 86_400 + 4 * 3_600 + 59, "3d 4h"],
  ])("shows %i seconds as %s", (seconds, label) => {
    expect(formatUptime(seconds)).toBe(label);
  });
});
