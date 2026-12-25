import { describe, expect, it } from "vitest";
import { isDirty, type OpenFile, tabsReducer, type Tabs } from "./open-files";

const file = (path: string): OpenFile => ({ path, saved: "x", draft: "x", base: "sha" });

describe("tabsReducer", () => {
  it("opens once and focuses an open file", () => {
    let s: Tabs = { files: [] };
    s = tabsReducer(s, { type: "open", file: file("a.ts") });
    s = tabsReducer(s, { type: "open", file: file("b.ts") });
    s = tabsReducer(s, { type: "open", file: file("a.ts") });
    expect(s.files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    expect(s.active).toBe("a.ts");
  });

  it("tracks unsaved changes until saved", () => {
    let s: Tabs = tabsReducer({ files: [] }, { type: "open", file: file("a.ts") });
    s = tabsReducer(s, { type: "edit", path: "a.ts", draft: "y" });
    expect(isDirty(s.files[0]!)).toBe(true);
    s = tabsReducer(s, { type: "saved", path: "a.ts", content: "y", base: "sha2" });
    expect(isDirty(s.files[0]!)).toBe(false);
    expect(s.files[0]?.base).toBe("sha2");
  });

  it("moves to a neighbour when the active tab closes", () => {
    let s: Tabs = { files: [file("a"), file("b"), file("c")], active: "b" };
    s = tabsReducer(s, { type: "close", path: "b" });
    expect(s.active).toBe("c");
    s = tabsReducer(s, { type: "close", path: "c" });
    expect(s.active).toBe("a");
    s = tabsReducer(s, { type: "close", path: "a" });
    expect(s).toEqual({ files: [], active: undefined });
  });

  it("follows a renamed folder and drops a deleted one", () => {
    let s: Tabs = { files: [file("src/a.ts"), file("src/lib/b.ts"), file("c.ts")], active: "src/lib/b.ts" };
    s = tabsReducer(s, { type: "renamed", from: "src", to: "app" });
    expect(s.files.map((f) => f.path)).toEqual(["app/a.ts", "app/lib/b.ts", "c.ts"]);
    expect(s.active).toBe("app/lib/b.ts");
    s = tabsReducer(s, { type: "removed", path: "app" });
    expect(s.files.map((f) => f.path)).toEqual(["c.ts"]);
    expect(s.active).toBe("c.ts");
  });
});
