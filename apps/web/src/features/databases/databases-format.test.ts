import { describe, expect, it } from "vitest";
import {
  cellText,
  connectionWhere,
  engineFromConnectionString,
  formatEstimate,
  maskConnectionString,
  newQueryId,
  resultSummary,
  resultToCsv,
} from "./databases-format";

describe("connection strings", () => {
  it("hides the password", () => {
    expect(maskConnectionString("postgres://app:s3cret@db.example.com:5432/shop")).toBe("postgres://app:••••••@db.example.com:5432/shop");
    expect(maskConnectionString("mysql://root@localhost/app")).toBe("mysql://root@localhost/app");
    expect(maskConnectionString("postgres://u:@h/d")).toBe("postgres://u:@h/d");
  });

  it("reads the engine", () => {
    expect(engineFromConnectionString(" postgresql://x@h/d")).toBe("postgresql");
    expect(engineFromConnectionString("mysql://x@h/d")).toBe("mysql");
    expect(engineFromConnectionString("redis://h")).toBe("redis");
    expect(engineFromConnectionString("rediss://h")).toBe("redis");
    expect(engineFromConnectionString("mongodb+srv://h/d")).toBe("mongodb");
    expect(engineFromConnectionString("memcached://h")).toBeUndefined();
  });
});

describe("format", () => {
  it("says where a connection points", () => {
    const base = { engine: "postgresql" as const, host: "db.example.com", port: 5432, socket: "", database: "shop", username: "app", sqlitePath: "" };
    expect(connectionWhere(base)).toBe("app@db.example.com:5432/shop");
    expect(connectionWhere({ ...base, socket: "/run/mysqld/mysqld.sock", database: "" })).toBe("app@/run/mysqld/mysqld.sock");
    expect(connectionWhere({ ...base, engine: "sqlite", sqlitePath: "/srv/app/db.sqlite" })).toBe("/srv/app/db.sqlite");
  });

  it("rounds row estimates", () => {
    expect(formatEstimate(null)).toBe("");
    expect(formatEstimate(12)).toBe("~12");
    expect(formatEstimate(1234)).toBe("~1.2k");
    expect(formatEstimate(56_000)).toBe("~56k");
    expect(formatEstimate(3_400_000)).toBe("~3.4M");
  });

  it("shows NULL and booleans plainly", () => {
    expect(cellText(null)).toBe("NULL");
    expect(cellText(false)).toBe("false");
    expect(cellText(3)).toBe("3");
  });

  it("writes CSV with quoting and defused formulas", () => {
    expect(resultToCsv(["a", "b"], [["x,y", null], ["=1+1", 2]])).toBe('a,b\r\n"x,y",\r\n\'=1+1,2');
  });

  it("summarises a result", () => {
    expect(resultSummary({ rows: [1, 2], rowsAffected: null, hasMore: false, durationMs: 34 })).toBe("2 rows in 34 ms");
    expect(resultSummary({ rows: [1], rowsAffected: null, hasMore: true, durationMs: 1500 })).toBe("1+ rows in 1.5 s");
    expect(resultSummary({ rows: [], rowsAffected: 1, hasMore: false, durationMs: 5 })).toBe("1 row changed in 5 ms");
  });

  it("makes query ids the API accepts", () => {
    expect(newQueryId()).toMatch(/^[a-f0-9]{24}$/);
  });
});
