import type { RecipeSummary } from "./setup-contracts";
import { SETUP_ORDER } from "./setup-labels";

export interface OrderedGroup {
  group: string;
  recipes: { recipe: RecipeSummary; step: number }[];
}

/**
 * Sorts recipes into setup order, grouped, and numbers them 1, 2, 3… as
 * shown, so the catalog reads as a checklist. A group appears where its
 * first recipe falls.
 */
export function orderRecipes(recipes: readonly RecipeSummary[]): OrderedGroup[] {
  const rank = (id: string) => {
    const index = SETUP_ORDER.indexOf(id);
    return index === -1 ? SETUP_ORDER.length : index;
  };
  const sorted = recipes
    .map((recipe, index) => ({ recipe, index }))
    .sort((a, b) => rank(a.recipe.id) - rank(b.recipe.id) || a.index - b.index);

  const groups: OrderedGroup[] = [];
  for (const { recipe } of sorted) {
    let group = groups.find((g) => g.group === recipe.group);
    if (!group) {
      group = { group: recipe.group, recipes: [] };
      groups.push(group);
    }
    group.recipes.push({ recipe, step: 0 });
  }
  // Numbered as shown, so the steps read 1, 2, 3… down the page.
  let step = 0;
  for (const group of groups) for (const item of group.recipes) item.step = ++step;
  return groups;
}

/** The first recipe in setup order that still needs doing, if any. */
export function nextRecipe(recipes: readonly RecipeSummary[]): RecipeSummary | undefined {
  return orderRecipes(recipes)
    .flatMap((g) => g.recipes)
    .find(({ recipe }) => recipe.state !== "done")?.recipe;
}
