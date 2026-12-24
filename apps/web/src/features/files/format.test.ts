import { describe, expect, it } from "vitest";
import { formatBytes, joinPath, parentPath } from "./format";

describe("file browser formatting", () => {
  it("formats sizes", () => {
    expect(formatBytes(812)).toBe("812 B");
    expect(formatBytes(4300)).toBe("4.2 KB");
    expect(formatBytes(50 * 1024 * 1024)).toBe("50 MB");
  });

  it("joins and splits paths inside the folder", () => {
    expect(joinPath("", "src")).toBe("src");
    expect(joinPath("src", "main.ts")).toBe("src/main.ts");
    expect(parentPath("src/app/main.ts")).toBe("src/app");
    expect(parentPath("main.ts")).toBe("");
  });
});
