import { describe, expect, it } from "vitest";
import { isStalePage, pageVersion, rememberPageVersion } from "./page-version";

describe("isStalePage", () => {
  it("is stale when the server runs another version", () => {
    expect(isStalePage("0.5.1", "0.5.2")).toBe(true);
  });

  it("is fine on the same version", () => {
    expect(isStalePage("0.5.1", "0.5.1")).toBe(false);
  });

  it("is fine while either version is unknown", () => {
    expect(isStalePage(undefined, "0.5.2")).toBe(false);
    expect(isStalePage("0.5.1", undefined)).toBe(false);
  });
});

describe("rememberPageVersion", () => {
  it("keeps the first version seen", () => {
    rememberPageVersion(undefined);
    expect(pageVersion()).toBeUndefined();
    rememberPageVersion("0.5.1");
    rememberPageVersion("0.5.2");
    expect(pageVersion()).toBe("0.5.1");
  });
});
