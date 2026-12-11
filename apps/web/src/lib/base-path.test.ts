import { describe, expect, it } from "vitest";
import { readBasePath } from "./base-path";

describe("readBasePath", () => {
  it("drops the trailing slash the API writes into <base href>", () => {
    expect(readBasePath("/p-7f3a9c/")).toBe("/p-7f3a9c");
  });

  it("treats a missing or root base as no prefix", () => {
    expect(readBasePath(null)).toBe("");
    expect(readBasePath("/")).toBe("");
  });

  it("ignores any origin, so a crafted base cannot point the app elsewhere", () => {
    expect(readBasePath("https://evil.example/p-1/")).toBe("/p-1");
  });
});
