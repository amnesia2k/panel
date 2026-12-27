import { describe, expect, it } from "vitest";
import { DATABASE_TAB_LABEL, DATABASE_TABS, databaseTabLabel } from "./database-tabs";

describe("database tabs", () => {
  it("has a label for every tab, Browse first", () => {
    expect(DATABASE_TABS[0]).toBe("browse");
    for (const tab of DATABASE_TABS) expect(DATABASE_TAB_LABEL[tab]).toBeTruthy();
  });

  it("calls a key-value store's Query tab the console", () => {
    expect(databaseTabLabel("query", "key-value")).toBe("Console");
    expect(databaseTabLabel("query", "document")).toBe("Query");
    expect(databaseTabLabel("browse", "key-value")).toBe("Browse");
  });
});
