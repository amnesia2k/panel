import { describe, expect, it } from "vitest";
import { DATABASE_TAB_LABEL, DATABASE_TABS } from "./database-tabs";

describe("database tabs", () => {
  it("has a label for every tab, Browse first", () => {
    expect(DATABASE_TABS[0]).toBe("browse");
    for (const tab of DATABASE_TABS) expect(DATABASE_TAB_LABEL[tab]).toBeTruthy();
  });
});
