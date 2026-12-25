import { describe, expect, it } from "vitest";
import { blockingChanges, changeIndex, nameProblem, parentOf } from "./git-marks";

const status = {
  repo: true,
  branch: "main",
  truncated: false,
  changes: [
    { path: "src/lib/a.ts", status: "modified" as const },
    { path: "notes.txt", status: "untracked" as const },
  ],
};

describe("git marks", () => {
  it("marks files and the folders that hold them", () => {
    const index = changeIndex(status);
    expect(index.files.get("src/lib/a.ts")).toBe("modified");
    expect([...index.folders]).toEqual(["src", "src/lib"]);
  });
  it("counts what a deploy refuses to pull over", () => {
    expect(blockingChanges(status)).toBe(1);
    expect(blockingChanges(undefined)).toBe(0);
  });
  it("names", () => {
    expect(parentOf("src/a.ts")).toBe("src");
    expect(parentOf("a.ts")).toBe("");
    expect(nameProblem("a.ts")).toBeUndefined();
    expect(nameProblem("a/b")).toBeDefined();
    expect(nameProblem(".git")).toBeDefined();
    expect(nameProblem(" ")).toBeDefined();
  });
});
