import { describe, expect, it } from "vitest";
import { formatBytes, formatLoad, formatPercent, formatRate, usageLevel } from "./monitoring-format";

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [512, "512 B"],
    [1536, "1.5 KiB"],
    [10 * 1024, "10 KiB"],
    [12 * 1024 ** 3, "12 GiB"],
    [3.25 * 1024 ** 4, "3.3 TiB"],
  ])("shows %i bytes as %s", (bytes, label) => {
    expect(formatBytes(bytes)).toBe(label);
  });

  it("shows a dash for nonsense", () => {
    expect(formatBytes(-1)).toBe("–");
    expect(formatBytes(Number.NaN)).toBe("–");
  });

  it("stops at the largest unit", () => {
    expect(formatBytes(2048 * 1024 ** 5)).toBe("2048 PiB");
  });
});

describe("formatRate", () => {
  it("adds per second", () => {
    expect(formatRate(1024 * 1024 * 1.2)).toBe("1.2 MiB/s");
  });
});

describe("formatPercent", () => {
  it.each([
    [0, "0%"],
    [12.34, "12.3%"],
    [99.96, "100%"],
    [100, "100%"],
  ])("shows %f as %s", (value, label) => {
    expect(formatPercent(value)).toBe(label);
  });
});

describe("formatLoad", () => {
  it("uses two decimals like uptime", () => {
    expect(formatLoad(0.5)).toBe("0.50");
  });
});

describe("usageLevel", () => {
  it.each([
    [0, "normal"],
    [79.9, "normal"],
    [80, "high"],
    [89.9, "high"],
    [90, "critical"],
    [100, "critical"],
  ])("puts %f%% at %s", (percent, level) => {
    expect(usageLevel(percent)).toBe(level);
  });
});
