import { describe, expect, it } from "vitest";
import type { RecipeSummary } from "./setup-contracts";
import { backForGroup, databaseCatalog, nextRecipe, recommendedProgress, sectionRecipes } from "./setup-order";

function recipe(id: string, group: string, state: RecipeSummary["state"] = "todo"): RecipeSummary {
  return { id, group, state, title: id, description: "" };
}

describe("sectionRecipes", () => {
  it("groups by goal, in setup order, with done steps apart", () => {
    const sections = sectionRecipes([
      recipe("firewall", "security"),
      recipe("admin-user", "access", "done"),
      recipe("timezone", "base"),
      recipe("essentials", "base"),
      recipe("node", "software"),
      recipe("site", "sites"),
    ]);
    expect(sections.map((s) => s.id)).toEqual(["start", "secure", "apps"]);
    expect(sections[0]?.open.map((r) => r.recipe.id)).toEqual(["essentials", "timezone"]);
    expect(sections[0]?.done.map((r) => r.recipe.id)).toEqual(["admin-user"]);
    expect(sections[2]?.open[0]?.need).toBe("optional");
  });

  it("leaves out what isn't a one-time setup step", () => {
    const sections = sectionRecipes([
      recipe("system-upgrade", "updates"),
      recipe("ssh-key-add", "ssh"),
      recipe("postgres-database", "databases"),
      recipe("postgresql", "software"),
      recipe("redis", "software", "done"),
    ]);
    expect(sections).toEqual([]);
  });

  it("keeps recipes it doesn't know under More", () => {
    const sections = sectionRecipes([recipe("brand-new", "base")]);
    expect(sections.map((s) => [s.id, s.open.length])).toEqual([["other", 1]]);
  });
});

describe("nextRecipe", () => {
  it("suggests the first recommended step not done, never an optional one", () => {
    const list = [recipe("firewall", "security"), recipe("essentials", "base", "done"), recipe("admin-user", "access", "partial")];
    expect(nextRecipe(list)?.id).toBe("admin-user");
    expect(nextRecipe([recipe("timezone", "base", "done"), recipe("redis", "software")])).toBeUndefined();
  });

  it("skips a blocked step", () => {
    expect(nextRecipe([recipe("essentials", "base", "blocked"), recipe("timezone", "base")])?.id).toBe("timezone");
  });
});

describe("recommendedProgress", () => {
  it("counts recommended steps only, never a database", () => {
    const list = [
      recipe("firewall", "security", "done"),
      recipe("fail2ban", "security"),
      recipe("redis", "software", "done"),
      recipe("postgresql", "software"),
    ];
    expect(recommendedProgress(list)).toEqual({ done: 1, total: 2 });
  });
});

describe("databaseCatalog", () => {
  it("puts installed engines first and groups the rest by kind", () => {
    const catalog = databaseCatalog([
      recipe("postgresql", "software", "done"),
      recipe("mysql", "software"),
      recipe("redis", "software", "done"),
      recipe("valkey", "software", "blocked"),
      recipe("neo4j", "software"),
      recipe("postgres-database", "databases"),
    ]);
    expect(catalog.installed.map((r) => r.id)).toEqual(["postgresql", "redis"]);
    expect(catalog.kinds.map((k) => [k.id, k.recipes.map((r) => r.id)])).toEqual([
      ["relational", ["mysql"]],
      ["key-value", ["valkey"]],
      ["graph", ["neo4j"]],
    ]);
  });
});

describe("backForGroup", () => {
  it("sends a job back to the page its recipe lives on", () => {
    expect(backForGroup("tools")).toEqual({ to: "/tools", label: "Tools" });
    expect(backForGroup("terminal")).toEqual({ to: "/settings", label: "Settings", settingsTab: "terminal" });
    expect(backForGroup("panel")).toEqual({ to: "/settings", label: "Settings", settingsTab: "access" });
    expect(backForGroup("sites").to).toBe("/sites");
    expect(backForGroup("apps").to).toBe("/apps");
    expect(backForGroup("updates")).toEqual({ to: "/settings", label: "Server updates", settingsTab: "server-updates" });
    expect(backForGroup("ssh").to).toBe("/setup/ssh-access");
    expect(backForGroup("databases").to).toBe("/databases");
    expect(backForGroup("base")).toEqual({ to: "/setup", label: "Server setup" });
    expect(backForGroup(undefined).to).toBe("/setup");
  });
});
