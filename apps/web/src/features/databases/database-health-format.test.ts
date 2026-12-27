import { describe, expect, it } from "vitest";
import { connectionsShare, formatAge, formatFigure, formatMs, formatSize } from "./database-health-format";
import { visibleDatabaseTabs } from "./database-tabs";

describe("database health formatting", () => {
  it("formats sizes up to terabytes", () => {
    expect(formatSize(null)).toBe("—");
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(1536)).toBe("1.5 KB");
    expect(formatSize(5 * 1024 ** 4)).toBe("5.0 TB");
  });

  it("shows the two largest parts of an age", () => {
    expect(formatAge(0)).toBe("0 s");
    expect(formatAge(42)).toBe("42 s");
    expect(formatAge(3_605)).toBe("1 h");
    expect(formatAge(93_784)).toBe("1 d 2 h");
    expect(formatAge(null)).toBe("—");
  });

  it("formats a health figure by its unit", () => {
    const base = { label: "x", hint: "", warn: false };
    expect(formatFigure({ ...base, value: 99.5, unit: "percent" })).toBe("99.50%");
    expect(formatFigure({ ...base, value: 100, unit: "percent" })).toBe("100%");
    expect(formatFigure({ ...base, value: 12345, unit: "count" })).toBe("12,345");
    expect(formatFigure({ ...base, value: "wal", unit: "text" })).toBe("wal");
    expect(formatFigure({ ...base, value: null, unit: "count" })).toBe("—");
  });

  it("formats query times and connection use", () => {
    expect(formatMs(3.456)).toBe("3.46 ms");
    expect(formatMs(250)).toBe("250 ms");
    expect(formatMs(2_500)).toBe("2.5 s");
    expect(connectionsShare(80, 100)).toEqual({ percent: 80, warn: true });
    expect(connectionsShare(3, null)).toEqual({ percent: null, warn: false });
  });
});

describe("visible database tabs", () => {
  const all = { overview: true, activity: true, users: true };
  it("shows health tabs only where the engine fills them, and admin tabs only to admins", () => {
    expect(visibleDatabaseTabs(undefined, true)).toEqual(["browse", "query"]);
    expect(visibleDatabaseTabs(all, true)).toEqual(["browse", "query", "overview", "activity", "users"]);
    expect(visibleDatabaseTabs(all, false)).toEqual(["browse", "query", "overview"]);
    expect(visibleDatabaseTabs({ overview: true, activity: false, users: false }, true)).toEqual(["browse", "query", "overview"]);
  });
});
