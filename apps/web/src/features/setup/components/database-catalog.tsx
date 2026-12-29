import { Link } from "@tanstack/react-router";
import { ArrowRight, CircleCheck } from "lucide-react";
import { linkButton } from "@/components/ui/link-styles";
import { Panel } from "@/components/ui/panel";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/cn";
import type { RecipeSummary } from "../setup-contracts";
import { useRecipes } from "../setup-hooks";
import { RECIPE_STATE_LABELS } from "../setup-labels";
import { databaseCatalog } from "../setup-order";

/**
 * The database engines: optional, so they never count as "not done". The
 * ones already here come first with a way into Databases; the rest are
 * grouped by kind, a compact grid rather than a long list.
 */
export function DatabaseCatalog() {
  const recipes = useRecipes();
  if (!recipes.data) return null;
  const { installed, kinds } = databaseCatalog(recipes.data);
  if (installed.length === 0 && kinds.length === 0) return null;
  return (
    <section aria-labelledby="section-databases" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <h2 id="section-databases" className="text-lg font-semibold">
            Databases
          </h2>
          <p className="text-sm text-muted-foreground">
            Optional: install only the ones your apps use. Each one listens on this server only.
          </p>
        </div>
        <p className="font-mono text-xs text-muted-foreground">{installed.length} installed</p>
      </div>
      {installed.length > 0 ? <Installed engines={installed} /> : null}
      {kinds.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {kinds.map((kind) => (
            <Panel key={kind.id} className="overflow-hidden">
              <h3 className="border-b border-border px-4 py-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {kind.title}
              </h3>
              <ul className="divide-y divide-border">
                {kind.recipes.map((recipe) => (
                  <EngineRow key={recipe.id} recipe={recipe} />
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      ) : null}
      <p className="text-sm text-muted-foreground">
        Need a version your distribution doesn't ship, or two side by side?{" "}
        <Link to="/setup/recipes/$recipeId" params={{ recipeId: "database-container" }} className="text-signal-strong hover:underline">
          Run one in a container
        </Link>
        . To make a database and an account for one app, open the engine in{" "}
        <Link to="/databases" className="text-signal-strong hover:underline">
          Databases
        </Link>
        .
      </p>
    </section>
  );
}

function Installed({ engines }: { engines: RecipeSummary[] }) {
  return (
    <Panel className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <ul className="flex min-w-0 flex-1 flex-wrap gap-2">
        {engines.map((recipe) => (
          <li key={recipe.id}>
            <Link
              to="/setup/recipes/$recipeId"
              params={{ recipeId: recipe.id }}
              title={recipe.setUp}
              className="inline-flex items-center gap-1.5 rounded-full border border-signal-strong/40 px-2.5 py-1 text-sm hover:bg-muted"
            >
              <CircleCheck aria-hidden className="h-4 w-4 text-signal-strong" />
              {recipe.title}
            </Link>
          </li>
        ))}
      </ul>
      <Link to="/databases" className={cn(linkButton, "shrink-0 self-start sm:self-auto")}>
        Open in Databases
        <ArrowRight aria-hidden className="h-4 w-4" />
      </Link>
    </Panel>
  );
}

function EngineRow({ recipe }: { recipe: RecipeSummary }) {
  const state = RECIPE_STATE_LABELS[recipe.state];
  return (
    <li>
      <Link
        to="/setup/recipes/$recipeId"
        params={{ recipeId: recipe.id }}
        title={recipe.blocked ?? recipe.description}
        className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-muted focus-visible:bg-muted"
      >
        <span className="font-medium">{recipe.title}</span>
        {/* "Not set up" is the norm for an optional engine; only something else is worth a badge. */}
        {recipe.state === "todo" ? (
          <ArrowRight aria-hidden className="h-4 w-4 text-muted-foreground" />
        ) : (
          <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
        )}
      </Link>
    </li>
  );
}
