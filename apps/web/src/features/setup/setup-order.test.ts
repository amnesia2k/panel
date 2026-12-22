import { describe, expect, it } from "vitest";
import type { RecipeSummary } from "./setup-contracts";
import { nextRecipe, orderRecipes } from "./setup-order";

function recipe(id: string, group: string, state: RecipeSummary["state"] = "todo"): RecipeSummary {
  return { id, group, state, title: id, description: "" };
}

describe("orderRecipes", () => {
  it("numbers recipes in setup order across groups", () => {
    const groups = orderRecipes([
      recipe("firewall", "security"),
      recipe("admin-user", "access"),
      recipe("timezone", "base"),
      recipe("system-upgrade", "base"),
      recipe("brand-new", "base"),
    ]);
    expect(groups.map((g) => g.group)).toEqual(["base", "access", "security"]);
    expect(groups[0]?.recipes.map((r) => [r.recipe.id, r.step])).toEqual([
      ["system-upgrade", 1],
      ["timezone", 2],
      ["brand-new", 3],
    ]);
    expect(groups[1]?.recipes[0]?.step).toBe(4);
  });

  it("finds the first recipe not done yet", () => {
    const list = [recipe("firewall", "security"), recipe("system-upgrade", "base", "done"), recipe("admin-user", "access", "partial")];
    expect(nextRecipe(list)?.id).toBe("admin-user");
    expect(nextRecipe([recipe("timezone", "base", "done")])).toBeUndefined();
  });
});
