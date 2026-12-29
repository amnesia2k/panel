import { describe, expect, it } from "vitest";
import { activeSettingsTab, visibleSettingsTabs } from "./settings-tabs";

describe("settings tabs", () => {
  it("shows admins every tab and others only their own", () => {
    expect(visibleSettingsTabs(true, false)).toEqual(["account", "terminal", "accounts", "access", "audit", "server-updates", "updates"]);
    expect(visibleSettingsTabs(false, false)).toEqual(["account", "terminal", "server-updates", "updates"]);
  });

  it("gives root's setup session Updates alone", () => {
    expect(visibleSettingsTabs(true, true)).toEqual(["updates"]);
  });

  it("falls back to the first tab when the asked one isn't allowed", () => {
    expect(activeSettingsTab("audit", visibleSettingsTabs(false, false))).toBe("account");
    expect(activeSettingsTab("account", ["updates"])).toBe("updates");
    expect(activeSettingsTab("access", visibleSettingsTabs(true, false))).toBe("access");
  });
});
