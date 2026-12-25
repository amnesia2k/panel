import { describe, expect, it } from "vitest";
import type { RecipeSummary } from "./setup-contracts";
import { backForGroup, nextRecipe, recommendedProgress, sectionRecipes } from "./setup-order";

function recipe(id: string, group: string, state: RecipeSummary["state"] = "todo"): RecipeSummary {
  return { id, group, state, title: id, description: "" };
}

describe("sectionRecipes", () => {
  it("groups by goal, in setup order, with done steps apart", () => {
    const sections = sectionRecipes([
      recipe("firewall", "security"),
      recipe("admin-user", "access", "done"),
      recipe("timezone", "base"),
      recipe("system-upgrade", "base"),
      recipe("redis", "software"),
      recipe("site", "sites"),
    ]);
    expect(sections.map((s) => s.id)).toEqual(["start", "secure", "databases"]);
    expect(sections[0]?.open.map((r) => r.recipe.id)).toEqual(["system-upgrade", "timezone"]);
    expect(sections[0]?.done.map((r) => r.recipe.id)).toEqual(["admin-user"]);
    expect(sections[2]?.open[0]?.need).toBe("optional");
  });

  it("keeps recipes it doesn't know under More", () => {
    const sections = sectionRecipes([recipe("brand-new", "base")]);
    expect(sections.map((s) => [s.id, s.open.length])).toEqual([["other", 1]]);
  });
});

describe("nextRecipe", () => {
  it("suggests the first recommended step not done, never an optional one", () => {
    const list = [recipe("firewall", "security"), recipe("system-upgrade", "base", "done"), recipe("admin-user", "access", "partial")];
    expect(nextRecipe(list)?.id).toBe("admin-user");
    expect(nextRecipe([recipe("timezone", "base", "done"), recipe("redis", "software")])).toBeUndefined();
  });

  it("skips a blocked step", () => {
    expect(nextRecipe([recipe("system-upgrade", "base", "blocked"), recipe("timezone", "base")])?.id).toBe("timezone");
  });
});

describe("recommendedProgress", () => {
  it("counts recommended steps only", () => {
    const list = [recipe("firewall", "security", "done"), recipe("fail2ban", "security"), recipe("redis", "software", "done")];
    expect(recommendedProgress(list)).toEqual({ done: 1, total: 2 });
  });
});

describe("backForGroup", () => {
  it("sends a job back to the page its recipe lives on", () => {
    expect(backForGroup("tools")).toEqual({ to: "/tools", label: "Tools" });
    expect(backForGroup("terminal")).toEqual({ to: "/settings", label: "Settings", settingsTab: "terminal" });
    expect(backForGroup("panel")).toEqual({ to: "/settings", label: "Settings", settingsTab: "access" });
    expect(backForGroup("sites").to).toBe("/sites");
    expect(backForGroup("apps").to).toBe("/apps");
    expect(backForGroup("base")).toEqual({ to: "/setup", label: "Server setup" });
    expect(backForGroup(undefined).to).toBe("/setup");
  });
});
