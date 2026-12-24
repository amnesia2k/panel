import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Panel } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/cn";
import type { RecipeSummary } from "../setup-contracts";
import { useRecipes } from "../setup-hooks";
import { NEED_LABELS, RECIPE_STATE_LABELS, type RecipeNeed } from "../setup-labels";
import { type OrderedSection, type SectionRecipe, sectionRecipes } from "../setup-order";

/** Every setup step, grouped by goal; done steps fold away under each group. */
export function RecipeCatalog() {
  const recipes = useRecipes();
  if (recipes.isPending) return <LoadingState label="Checking what is set up…" />;
  if (recipes.isError) return <ErrorState message={recipes.error.message} />;
  return (
    <div className="flex flex-col gap-8">
      {sectionRecipes(recipes.data).map((section) => (
        <CatalogSection key={section.id} section={section} />
      ))}
    </div>
  );
}

function CatalogSection({ section }: { section: OrderedSection }) {
  const total = section.open.length + section.done.length;
  return (
    <section aria-labelledby={`section-${section.id}`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2 id={`section-${section.id}`} className="text-lg font-semibold">
            {section.title}
          </h2>
          <p className="text-sm text-muted-foreground">{section.description}</p>
        </div>
        <p className="font-mono text-xs text-muted-foreground">
          {section.done.length} of {total} done
        </p>
      </div>
      <Panel className="overflow-hidden">
        {section.open.length > 0 ? (
          <ul className="divide-y divide-border">
            {section.open.map((item) => (
              <RecipeRow key={item.recipe.id} item={item} />
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-sm text-muted-foreground">Everything here is done.</p>
        )}
        {section.done.length > 0 ? (
          <details className="group border-t border-border">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm text-muted-foreground hover:bg-muted [&::-webkit-details-marker]:hidden">
              <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-open:rotate-180" />
              Done ({section.done.length})
            </summary>
            <ul className="divide-y divide-border border-t border-border">
              {section.done.map((item) => (
                <RecipeRow key={item.recipe.id} item={item} />
              ))}
            </ul>
          </details>
        ) : null}
      </Panel>
    </section>
  );
}

const NEED_CLASS: Record<RecipeNeed, string> = {
  recommended: "border-signal-strong/40 text-signal-strong",
  optional: "border-border text-muted-foreground",
};

function RecipeRow({ item }: { item: SectionRecipe }) {
  const { recipe, need } = item;
  const state = RECIPE_STATE_LABELS[recipe.state];
  return (
    <li>
      <Link
        to="/setup/recipes/$recipeId"
        params={{ recipeId: recipe.id }}
        className="flex items-center gap-4 px-5 py-4 hover:bg-muted focus-visible:bg-muted"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className={cn("font-medium", recipe.state === "done" && "text-muted-foreground")}>{recipe.title}</p>
            <span className={cn("rounded border px-1.5 py-px text-[11px] font-medium", NEED_CLASS[need])}>{NEED_LABELS[need]}</span>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">{recipe.description}</p>
          {recipe.blocked ? <p className="mt-1 text-sm text-amber-strong">{recipe.blocked}</p> : null}
          {recipe.setUp ? <p className="mt-1 text-sm text-signal-strong">{recipe.setUp}</p> : null}
        </div>
        <StatusBadge tone={state.tone} className="hidden shrink-0 sm:inline-flex">
          {state.label}
        </StatusBadge>
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
      </Link>
      {/* On phones the badge sits under the text instead of squeezing it. */}
      <MobileState recipe={recipe} />
    </li>
  );
}

function MobileState({ recipe }: { recipe: RecipeSummary }) {
  const state = RECIPE_STATE_LABELS[recipe.state];
  return (
    <div className="-mt-2 px-5 pb-3 sm:hidden">
      <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
    </div>
  );
}
