import type { RecipeSummary } from "./setup-contracts";
import type { SettingsTab } from "@/features/settings/settings-tabs";
import { type RecipeNeed, SETUP_SECTIONS } from "./setup-labels";

/**
 * Groups whose recipes have their own page and run once per thing (one per
 * domain, one per app, one per tool), so they aren't steps of the setup checklist.
 */
const PAGE_GROUPS: readonly string[] = ["sites", "apps", "tools", "terminal", "panel"];

export interface SectionRecipe {
  recipe: RecipeSummary;
  need: RecipeNeed;
}

export interface OrderedSection {
  id: string;
  title: string;
  description: string;
  /** Still to do (or partly done, blocked, waiting for input), in setup order. */
  open: SectionRecipe[];
  /** Done, folded away under the section. */
  done: SectionRecipe[];
}

/** Recipes the sections don't list yet (added later) land here, so nothing is ever hidden. */
const OTHER = { id: "other", title: "More", description: "Other things this panel can set up." };

/** The catalog sorted into the setup sections, open steps first and done ones apart. */
export function sectionRecipes(all: readonly RecipeSummary[]): OrderedSection[] {
  const recipes = all.filter((recipe) => !PAGE_GROUPS.includes(recipe.group));
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const listed = new Set<string>();
  const sections = SETUP_SECTIONS.map((section) => {
    const items: SectionRecipe[] = [];
    for (const { id, need } of section.recipes) {
      const recipe = byId.get(id);
      if (!recipe) continue;
      listed.add(id);
      items.push({ recipe, need });
    }
    return { ...section, items };
  });
  const rest = recipes.filter((recipe) => !listed.has(recipe.id)).map((recipe) => ({ recipe, need: "optional" as const }));
  if (rest.length > 0) sections.push({ ...OTHER, recipes: [], items: rest });

  return sections
    .filter((section) => section.items.length > 0)
    .map(({ id, title, description, items }) => ({
      id,
      title,
      description,
      open: items.filter((item) => item.recipe.state !== "done"),
      done: items.filter((item) => item.recipe.state === "done"),
    }));
}

/**
 * The step to suggest next: the first recommended one not done, in setup
 * order. Optional steps are never pushed: whether you need one depends on
 * what you run.
 */
export function nextRecipe(recipes: readonly RecipeSummary[]): RecipeSummary | undefined {
  return sectionRecipes(recipes)
    .flatMap((section) => section.open)
    .find((item) => item.need === "recommended" && item.recipe.state !== "blocked")?.recipe;
}

/** How many recommended steps are done, for the page's progress line. */
export function recommendedProgress(recipes: readonly RecipeSummary[]): { done: number; total: number } {
  const all = sectionRecipes(recipes).flatMap((section) => [...section.open, ...section.done]);
  const recommended = all.filter((item) => item.need === "recommended");
  return { done: recommended.filter((item) => item.recipe.state === "done").length, total: recommended.length };
}

/** Where a page about one recipe (its job, its form) goes back to. */
export interface BackLink {
  to: "/setup" | "/setup/ssh-access" | "/sites" | "/apps" | "/tools" | "/settings";
  label: string;
  /** For Settings: the tab to open. */
  settingsTab?: SettingsTab;
}

const PAGE_BACK: Record<string, BackLink> = {
  sites: { to: "/sites", label: "Sites" },
  apps: { to: "/apps", label: "Apps" },
  tools: { to: "/tools", label: "Tools" },
  terminal: { to: "/settings", label: "Settings", settingsTab: "terminal" },
  panel: { to: "/settings", label: "Settings", settingsTab: "access" },
};

/**
 * A recipe's own page: a tool's job goes back to Tools, a site's to Sites,
 * everything else (or a recipe not loaded yet) to Server setup.
 */
export function backForGroup(group: string | undefined): BackLink {
  return (group && PAGE_BACK[group]) || { to: "/setup", label: "Server setup" };
}
