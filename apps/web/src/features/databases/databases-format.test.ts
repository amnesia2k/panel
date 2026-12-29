import { describe, expect, it } from "vitest";
import { ApiRequestError } from "@/lib/api/request";
import {
  accountRecipeFor,
  cellText,
  confirmFromError,
  connectionWhere,
  cutColumnsByRow,
  discoveredPrefill,
  engineFromConnectionString,
  formatEstimate,
  maskConnectionString,
  newQueryId,
  resultSummary,
  resultToCsv,
  rowKeyFor,
  rowsChangedText,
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
    // http(s):// fits whichever HTTP engine is picked, and no other.
    expect(engineFromConnectionString("https://elastic:pw@search.example.com", "elasticsearch")).toBe("elasticsearch");
    expect(engineFromConnectionString("http://127.0.0.1:8086/panel", "influxdb")).toBe("influxdb");
    expect(engineFromConnectionString("http://127.0.0.1:8123", "postgresql")).toBeUndefined();
    expect(engineFromConnectionString("http://127.0.0.1:8123")).toBeUndefined();
    expect(engineFromConnectionString("sqlserver://h:1433;databaseName=app")).toBe("mssql");
    expect(engineFromConnectionString("oracle://u:p@h:1521/FREEPDB1")).toBe("oracle");
    expect(engineFromConnectionString("scylla://h/ks")).toBe("cassandra");
    expect(engineFromConnectionString("neo4j+s://h")).toBe("neo4j");
    expect(engineFromConnectionString("bolt://h")).toBe("neo4j");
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

describe("editing helpers", () => {
  const columns = ["id", "region", "note"];

  it("picks a row by its whole primary key", () => {
    expect(rowKeyFor(columns, [7, "eu", "x"], ["id", "region"])).toEqual([
      { column: "id", cellValue: 7 },
      { column: "region", cellValue: "eu" },
    ]);
  });

  it("gives no key without one, with an empty part, or a part cut for display", () => {
    expect(rowKeyFor(columns, [7, "eu", "x"], [])).toBeUndefined();
    expect(rowKeyFor(columns, [7, null, "x"], ["id", "region"])).toBeUndefined();
    expect(rowKeyFor(columns, [7, "eu", "x"], ["id", "missing"])).toBeUndefined();
    expect(rowKeyFor(columns, [7, "eu", "x"], ["id", "region"], new Set([1]))).toBeUndefined();
  });

  it("groups cut cells by row", () => {
    expect(cutColumnsByRow([[0, 2], [0, 1], [3, 0]])).toEqual(new Map([[0, new Set([2, 1])], [3, new Set([0])]]));
  });

  it("reads what to type from a 4111 error", () => {
    const error = new ApiRequestError(409, "Type shop", {
      status: "error",
      message: "Type shop",
      data: { statusCode: 409, code: 4111, details: { reason: "It empties a whole table.", confirmName: "shop" } },
    });
    expect(confirmFromError(error)).toEqual({ reason: "It empties a whole table.", confirmName: "shop" });
    expect(confirmFromError(new Error("x"))).toBeUndefined();
    expect(confirmFromError(new ApiRequestError(400, "x"))).toBeUndefined();
  });

  it("counts changed rows", () => {
    expect(rowsChangedText(1)).toBe("1 row changed");
    expect(rowsChangedText(3)).toBe("3 rows changed");
  });
});

describe("discoveredPrefill", () => {
  const found = { engine: "influxdb", host: "0.0.0.0", port: 8086, installedByPanel: true, source: "docker" as const };
  it("fills the recipe's login for a container the panel installed", () => {
    expect(discoveredPrefill(found)).toEqual({ engine: "influxdb", host: "127.0.0.1", port: 8086, username: "admin", database: "panel" });
  });
  it("leaves the login to type for one installed some other way", () => {
    expect(discoveredPrefill({ ...found, engine: "elasticsearch", host: "127.0.0.1", port: 9200, installedByPanel: false })).toEqual({
      engine: "elasticsearch",
      host: "127.0.0.1",
      port: 9200,
    });
  });
  it("is only for the HTTP engines", () => {
    expect(discoveredPrefill({ ...found, engine: "postgresql", port: 5432 })).toBeUndefined();
  });
});

describe("accountRecipeFor", () => {
  it("offers a database and account for an engine on this server, not in a container", () => {
    expect(accountRecipeFor("mysql", true)).toEqual({ recipeId: "mysql-database", label: "New database" });
    expect(accountRecipeFor("valkey", true)).toEqual({ recipeId: "redis-user", label: "New account" });
    expect(accountRecipeFor("postgresql", false)).toBeUndefined();
    expect(accountRecipeFor("neo4j", true)).toBeUndefined();
  });
});
