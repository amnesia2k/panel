import { describe, expect, it } from "vitest";
import { daysLeft, isSiteFieldHidden, siteInputs } from "./site-form";

describe("site form", () => {
  it("turns stored settings into the recipe's inputs", () => {
    const inputs = siteInputs({ domain: "a.example.com", www: true, upstream: "folder", https: true, websocket: false, maxUploadMb: 50, enabled: true, compress: false });
    expect(inputs).toMatchObject({ domain: "a.example.com", upstream: "folder", port: 3000, address: "", max_upload: 50, staging: false, compress: false });
  });

  it("hides fields the chosen kind doesn't use", () => {
    expect(isSiteFieldHidden("port", { upstream: "address" })).toBe(true);
    expect(isSiteFieldHidden("address", { upstream: "address" })).toBe(false);
    expect(isSiteFieldHidden("websocket", { upstream: "folder" })).toBe(true);
    expect(isSiteFieldHidden("staging", { https: false })).toBe(true);
    expect(isSiteFieldHidden("domain", {})).toBe(false);
  });

  it("counts whole days left", () => {
    expect(daysLeft("2026-12-31T00:00:00Z", Date.parse("2026-12-23T12:00:00Z"))).toBe(7);
  });
});
