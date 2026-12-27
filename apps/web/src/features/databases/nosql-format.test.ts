import { describe, expect, it } from "vitest";
import {
  canEditText,
  changedText,
  consoleLines,
  documentCell,
  documentColumns,
  documentPreview,
  formatBytes,
  formatTtl,
  isReplyError,
  jsonProblem,
  kvDatabaseNumber,
  parseDocument,
  refFromName,
  replyText,
  ttlFromDraft,
  ttlSeconds,
} from "./nosql-format";

describe("formatTtl", () => {
  it("reads like a person would say it", () => {
    expect(formatTtl(null)).toBe("never expires");
    expect(formatTtl(1500)).toBe("2 s");
    expect(formatTtl(12 * 60_000 + 5000)).toBe("12 min");
    expect(formatTtl(3 * 3_600_000 + 4 * 60_000)).toBe("3 h 4 min");
    expect(formatTtl(3_600_000)).toBe("1 h");
    expect(formatTtl(2 * 86_400_000 + 3 * 3_600_000)).toBe("2 d 3 h");
  });
});

describe("formatBytes", () => {
  it("scales", () => {
    expect(formatBytes(null)).toBe("");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("kvDatabaseNumber", () => {
  it("falls back to 0 for anything that is not a database number", () => {
    expect(kvDatabaseNumber(undefined)).toBe(0);
    expect(kvDatabaseNumber("3")).toBe(3);
    expect(kvDatabaseNumber("shop")).toBe(0);
    expect(kvDatabaseNumber("5000")).toBe(0);
  });
});

describe("consoleLines", () => {
  it("keeps one command per line and skips blanks and comments", () => {
    expect(consoleLines("GET a\n\n  # note\r\nHGETALL user:1  \n")).toEqual(["GET a", "HGETALL user:1"]);
  });
});

describe("replyText", () => {
  it("prints like redis-cli", () => {
    expect(replyText(null)).toBe("(nil)");
    expect(replyText(3)).toBe("(integer) 3");
    expect(replyText("hi")).toBe('"hi"');
    expect(replyText({ error: "NOPERM" })).toBe("(error) NOPERM");
    expect(replyText([])).toBe("(empty array)");
    expect(replyText(["a", ["b", 2]])).toBe('1) "a"\n2) 1) "b"\n   2) (integer) 2');
  });

  it("tells errors apart", () => {
    expect(isReplyError({ error: "x" })).toBe(true);
    expect(isReplyError(["x"])).toBe(false);
    expect(isReplyError(null)).toBe(false);
  });
});

describe("jsonProblem", () => {
  it("accepts JSON of the right shape, and empty when optional", () => {
    expect(jsonProblem("", "object")).toBeUndefined();
    expect(jsonProblem('{ "age": { "$gt": 30 } }', "object")).toBeUndefined();
    expect(jsonProblem('[{ "$match": {} }]', "array")).toBeUndefined();
  });

  it("explains what is wrong", () => {
    expect(jsonProblem("", "array", false)).toMatch(/pipeline/);
    expect(jsonProblem("{ age: 1 }", "object")).toMatch(/double quotes/);
    expect(jsonProblem("{", "object")).toBe("This is not valid JSON.");
    expect(jsonProblem("{}", "array")).toMatch(/array of stages/);
    expect(jsonProblem("[]", "object")).toMatch(/JSON object/);
  });
});

describe("documents as a table", () => {
  const docs = [
    { id: "1", json: '{"_id":{"$oid":"65a"},"name":"Ada","tags":["x"]}', truncated: false },
    { id: "2", json: '{"_id":2,"email":"b@example.com","at":{"$date":"2026-01-01T00:00:00Z"}}', truncated: false },
    { id: "3", json: '{"_id":3,"big":"', truncated: true },
  ];

  it("lists _id first, then fields as they appear", () => {
    expect(documentColumns(docs)).toEqual(["_id", "name", "tags", "email", "at"]);
  });

  it("shows Extended JSON by its value", () => {
    const first = parseDocument(docs[0]!);
    expect(documentCell(first, "_id")).toBe("65a");
    expect(documentCell(first, "tags")).toBe('["x"]');
    expect(documentCell(first, "email")).toBe("");
    expect(documentCell(parseDocument(docs[1]!), "at")).toBe("2026-01-01T00:00:00Z");
    expect(parseDocument(docs[2]!)).toBeUndefined();
  });
});

describe("editing helpers", () => {
  it("turns a typed key into its base64 ref, UTF-8 included", () => {
    expect(refFromName("user:1")).toBe("dXNlcjox");
    expect(refFromName("é")).toBe("w6k=");
  });

  it("takes an expiry as whole seconds within ten years", () => {
    expect(ttlSeconds("60")).toBe(60);
    expect(ttlSeconds(" 5 ")).toBe(5);
    for (const bad of ["", "0", "1.5", "-3", "abc", String(11 * 365 * 24 * 3600)]) expect(ttlSeconds(bad)).toBeUndefined();
  });

  it("reads an expiry field", () => {
    expect(ttlFromDraft("keep")).toBe("keep");
    expect(ttlFromDraft("none")).toBe("none");
    expect(ttlFromDraft("90")).toBe(90);
    expect(ttlFromDraft("x")).toBeUndefined();
  });

  it("counts what changed", () => {
    expect(changedText(1, "key")).toBe("1 key changed");
    expect(changedText(3, "document")).toBe("3 documents changed");
  });

  it("only edits text it shows whole", () => {
    expect(canEditText({ type: "string", binary: false, truncated: false })).toBe(true);
    expect(canEditText({ type: "string", binary: true, truncated: false })).toBe(false);
    expect(canEditText({ type: "string", binary: false, truncated: true })).toBe(false);
    expect(canEditText({ type: "hash", binary: false, truncated: false })).toBe(false);
  });
});

describe("documentPreview", () => {
  const doc = (value: unknown, truncated = false) => ({ id: "1", json: JSON.stringify(value), truncated });

  it("shows the first fields and counts the rest", () => {
    const fields = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${String(i)}`, i]));
    const preview = documentPreview(doc(fields), 7);
    expect(preview?.lines.map((l) => l.key)).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6"]);
    expect(preview?.hidden).toBe(3);
  });

  it("writes ids and dates as Atlas does and keeps nested values on one line", () => {
    const preview = documentPreview(
      doc({
        _id: { $oid: "6a00" },
        at: { $date: "2026-01-02T00:00:00Z" },
        n: { $numberLong: "9007199254740993" },
        name: "Ola",
        phone: { code: "+234", number: "0701" },
        long: "x".repeat(200),
      }),
    );
    expect(preview?.lines).toEqual([
      { key: "_id", value: "ObjectId('6a00')" },
      { key: "at", value: "Date('2026-01-02T00:00:00Z')" },
      { key: "n", value: "9007199254740993" },
      { key: "name", value: '"Ola"' },
      { key: "phone", value: '{"code":"+234","number":"0701"}' },
      { key: "long", value: `"${"x".repeat(89)}…` },
    ]);
    expect(preview?.hidden).toBe(0);
  });

  it("leaves a document cut short to be shown whole", () => {
    expect(documentPreview({ id: "1", json: '{"a": 1', truncated: true })).toBeUndefined();
  });
});
