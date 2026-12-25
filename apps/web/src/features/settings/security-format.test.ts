import { describe, expect, it } from "vitest";
import { describeAgent, newPasswordProblem, parseAllowlist, qrPath } from "./security-format";

describe("parseAllowlist", () => {
  it("takes one entry per line, commas, spaces and comments", () => {
    expect(parseAllowlist("203.0.113.7  # office\n\n10.0.0.0/8, 2001:db8::/32\n# home\n")).toEqual([
      "203.0.113.7",
      "10.0.0.0/8",
      "2001:db8::/32",
    ]);
    expect(parseAllowlist("  \n")).toEqual([]);
  });
});

describe("describeAgent", () => {
  it("names common browsers and systems", () => {
    expect(describeAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(describeAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(describeAgent("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Linux");
    expect(describeAgent("")).toBe("Unknown browser");
  });
});

describe("newPasswordProblem", () => {
  it("checks length, control characters and the confirmation", () => {
    expect(newPasswordProblem("short", "short")).toMatch(/at least 10/);
    expect(newPasswordProblem("long enough\npass", "long enough\npass")).toMatch(/line break/);
    expect(newPasswordProblem("long-enough-pass", "long-enough-pas")).toMatch(/don't match/);
    expect(newPasswordProblem("long-enough-pass", "long-enough-pass")).toBeUndefined();
  });
});

describe("qrPath", () => {
  it("draws one square per dark module", () => {
    expect(qrPath([
      [true, false],
      [false, true],
    ])).toBe("M0 0h1v1h-1zM1 1h1v1h-1z");
  });
});
