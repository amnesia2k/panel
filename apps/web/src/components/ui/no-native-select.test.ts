import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The browser's <select> opens a list the page can't style, so it looks out
// of place next to everything else: every dropdown uses ui/select.tsx.
const SRC = fileURLToPath(new URL("../../", import.meta.url));

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

describe("dropdowns", () => {
  it("never use the browser's <select>", () => {
    const offenders = tsxFiles(SRC)
      .filter((file) => file !== join(SRC, "components", "ui", "select.tsx")) // the component names <select> in its comment
      .filter((file) => /<select[\s>]/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
