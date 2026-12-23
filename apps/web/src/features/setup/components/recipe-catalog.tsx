import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Panel } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useRecipes } from "../setup-hooks";
import { GROUP_LABELS, RECIPE_STATE_LABELS } from "../setup-labels";
import { orderRecipes } from "../setup-order";

/** Recipes as a numbered checklist, in the order a new server is best set up. */
export function RecipeCatalog() {
  const recipes = useRecipes();
  if (recipes.isPending) return <LoadingState label="Checking what is set up…" />;
  if (recipes.isError) return <ErrorState message={recipes.error.message} />;

  return (
    <div className="flex flex-col gap-6">
      {orderRecipes(recipes.data).map(({ group, recipes: list }) => (
        <section key={group} aria-labelledby={`group-${group}`}>
          <h2 id={`group-${group}`} className="mb-2 text-sm font-medium text-muted-foreground">
            {GROUP_LABELS[group] ?? group}
          </h2>
          <Panel>
            <ol className="divide-y divide-border">
              {list.map(({ recipe, step }) => (
                <li key={recipe.id}>
                  <Link
                    to="/setup/recipes/$recipeId"
                    params={{ recipeId: recipe.id }}
                    className="flex items-center gap-4 px-5 py-4 hover:bg-muted"
                  >
                    <span aria-hidden className="w-5 shrink-0 text-right font-mono text-sm text-muted-foreground">
                      {step}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">
                        <span className="sr-only">Step {step}: </span>
                        {recipe.title}
                      </p>
                      <p className="text-sm text-muted-foreground">{recipe.description}</p>
                      {recipe.blocked ? <p className="mt-1 text-sm text-amber-strong">{recipe.blocked}</p> : null}
                    </div>
                    <StatusBadge tone={RECIPE_STATE_LABELS[recipe.state].tone}>{RECIPE_STATE_LABELS[recipe.state].label}</StatusBadge>
                    <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ol>
          </Panel>
        </section>
      ))}
    </div>
  );
}
