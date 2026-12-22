import { describe, expect, it } from "vitest";
import { formatDuration } from "./setup-format";

describe("formatDuration", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 11, 22, 14, 0, seconds)).toISOString();

  it("reads like a person would say it", () => {
    expect(formatDuration(at(0), at(45))).toBe("45 s");
    expect(formatDuration(at(0), at(200))).toBe("3 min 20 s");
    expect(formatDuration(at(0), at(180))).toBe("3 min");
    expect(formatDuration(at(0), at(3900))).toBe("1 h 5 min");
  });
});
