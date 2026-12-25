import { describe, expect, it } from "vitest";
import type { JournalEntry } from "./logs-contracts";
import { appendEntries, entryTime, journalText, MAX_KEPT_ENTRIES, priorityClass, searchMatcher } from "./logs-format";

const entry = (message: string, priority = 6): JournalEntry => ({ time: "2026-12-24T10:00:00Z", unit: "nginx.service", priority, message });

describe("searchMatcher", () => {
  it("uses a regular expression when it is one", () => {
    const match = searchMatcher("fail(ed)?\\b");
    expect(match?.("Connection FAILED")).toBe(true);
    expect(match?.("all good")).toBe(false);
  });

  it("falls back to plain text for a broken expression", () => {
    expect(searchMatcher("[oops")?.("an [oops here")).toBe(true);
  });

  it("matches everything when empty", () => {
    expect(searchMatcher("  ")).toBeUndefined();
  });
});

describe("appendEntries", () => {
  it("keeps the newest lines", () => {
    const kept = Array.from({ length: MAX_KEPT_ENTRIES }, (_, i) => entry(String(i)));
    const next = appendEntries(kept, [entry("new")]);
    expect(next).toHaveLength(MAX_KEPT_ENTRIES);
    expect(next.at(-1)?.message).toBe("new");
    expect(next[0]?.message).toBe("1");
  });
});

describe("formatting", () => {
  it("colours by level", () => {
    expect(priorityClass(3)).toBe("text-danger");
    expect(priorityClass(4)).toBe("text-amber-strong");
    expect(priorityClass(6)).toBe("");
  });

  it("adds the date only when it isn't today", () => {
    expect(entryTime("2026-12-24T10:00:00Z", new Date("2026-12-24T12:00:00Z"))).not.toMatch(/Dec/);
    expect(entryTime("2026-12-20T10:00:00Z", new Date("2026-12-24T12:00:00Z"))).toMatch(/Dec/);
  });

  it("prints lines like journalctl", () => {
    expect(journalText([entry("bind() failed", 3)])).toBe("2026-12-24T10:00:00Z nginx.service[err]: bind() failed\n");
    expect(journalText([])).toBe("");
  });
});
