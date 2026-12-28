import { describe, expect, it } from "vitest";
import { parseAccounts, settingsProblem } from "./terminal-settings-form";

const BASE = { enabled: true, admins: true, accounts: [], idleMinutes: 30, recording: false };

describe("Settings › Access › Browser terminal", () => {
  it("reads one account per line, or separated by commas and spaces", () => {
    expect(parseAccounts("ada\n bob, carol  ada\n")).toEqual(["ada", "bob", "carol"]);
  });

  it("refuses names the server wouldn't have, and idle limits outside 5 to 30 minutes", () => {
    expect(settingsProblem({ ...BASE, accounts: ["Ada"] })).toContain("isn't an account name");
    expect(settingsProblem({ ...BASE, idleMinutes: 45 })).toContain("5 to 30");
    expect(settingsProblem({ ...BASE, idleMinutes: 4 })).toContain("5 to 30");
    expect(settingsProblem({ ...BASE, accounts: ["deploy", "ci-bot"] })).toBeUndefined();
  });

  it("won't turn it on for nobody", () => {
    expect(settingsProblem({ ...BASE, admins: false })).toContain("nobody");
    expect(settingsProblem({ ...BASE, enabled: false, admins: false })).toBeUndefined();
  });
});
