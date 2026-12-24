import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GUIDED_RECIPES } from "./guide-map";

// The helper's catalog is the list of recipes; each one deserves a guide.
const CATALOG = fileURLToPath(new URL("../../../../../helper/internal/recipes/catalog", import.meta.url));

describe("recipe guides", () => {
  it("cover every recipe in the catalog, and nothing else", () => {
    const recipes = readdirSync(CATALOG)
      .filter((file) => file.endsWith(".yaml"))
      .map((file) => file.replace(/\.yaml$/, ""))
      .sort();
    expect([...GUIDED_RECIPES].sort()).toEqual(recipes);
  });
});
