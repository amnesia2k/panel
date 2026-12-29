import { describe, expect, it } from "vitest";
import { ApiRequestError } from "@/lib/api/request";
import { installLabel, packForEngine, packFromError } from "./driver-packs-format";

describe("driver packs", () => {
  it("knows which engines need a pack", () => {
    expect(packForEngine("mssql")).toBe("sqlserver");
    expect(packForEngine("neo4j")).toBe("neo4j");
    expect(packForEngine("postgresql")).toBeUndefined();
    expect(packForEngine(undefined)).toBeUndefined();
  });

  it("says how big the download is", () => {
    expect(installLabel({ label: "SQL Server", bytes: 3.4 * 1024 * 1024 })).toBe("Install the SQL Server driver (3.4 MB)");
    expect(installLabel({ label: "Oracle", bytes: 2000 })).toBe("Install the Oracle driver (0.1 MB)");
    expect(installLabel({ label: "Neo4j", bytes: null })).toBe("Install the Neo4j driver");
  });

  it("reads the pack from the API's 4130 error only", () => {
    const body = (code: number, pack: unknown) => ({ status: "error" as const, message: "x", data: { statusCode: 409, code, details: { pack } } });
    expect(packFromError(new ApiRequestError(409, "x", body(4130, "oracle")))).toBe("oracle");
    expect(packFromError(new ApiRequestError(409, "x", body(4130, "nope")))).toBeUndefined();
    expect(packFromError(new ApiRequestError(409, "x", body(3003, "oracle")))).toBeUndefined();
    expect(packFromError(new Error("x"))).toBeUndefined();
  });
});
