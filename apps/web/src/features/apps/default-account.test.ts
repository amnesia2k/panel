import { describe, expect, it } from "vitest";
import { defaultAccount } from "./default-account";

const accounts = [
  { name: "deploy", admin: false },
  { name: "ola", admin: true },
];

describe("defaultAccount", () => {
  it("starts on you when you have an account", () => {
    expect(defaultAccount(accounts, "deploy")).toBe("deploy");
  });

  it("starts on the first admin otherwise (root logged in, say)", () => {
    expect(defaultAccount(accounts, "root")).toBe("ola");
  });

  it("falls back to the first account, or nothing", () => {
    expect(defaultAccount([{ name: "deploy", admin: false }], undefined)).toBe("deploy");
    expect(defaultAccount([], "ola")).toBe("");
    expect(defaultAccount(undefined, "ola")).toBe("");
  });
});
