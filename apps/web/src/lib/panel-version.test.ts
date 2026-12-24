import { describe, expect, it } from "vitest";
import { formatPanelVersion } from "./panel-version";

describe("formatPanelVersion", () => {
  it("prefixes a release with v", () => {
    expect(formatPanelVersion("0.5.1")).toBe("v0.5.1");
    expect(formatPanelVersion("0.6.0-rc.1")).toBe("v0.6.0-rc.1");
  });

  it("says a checkout build in words", () => {
    expect(formatPanelVersion("dev")).toBe("dev build");
  });
});
