import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";
import { useSession } from "@/features/auth/auth-hooks";
import { useRecipes } from "../setup-hooks";
import { nextRecipe } from "../setup-order";
import { SetupOverviewGuide } from "../guides/page-guides";
import { JobHistory } from "./job-history";
import { RecipeCatalog } from "./recipe-catalog";

/** Server setup: what is set up, what isn't, and what was changed. */
export function SetupOverview() {
  const session = useSession();
  const recipes = useRecipes();
  const next = recipes.data && !session.data?.setupOnly ? nextRecipe(recipes.data) : undefined;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Server setup</h1>
        <p className="text-sm text-muted-foreground">
          Work down the list in order. Each step checks this server first and shows exactly what it would change before anything
          runs; steps already done are left alone.
        </p>
      </div>
      <SetupOverviewGuide />
      {next ? (
        <Link
          to="/setup/recipes/$recipeId"
          params={{ recipeId: next.id }}
          className="flex items-center gap-3 rounded-md border border-border bg-surface px-4 py-3 text-sm hover:bg-muted"
        >
          <span className="text-muted-foreground">Next step:</span>
          <span className="font-medium">{next.title}</span>
          <ArrowRight aria-hidden className="ml-auto h-4 w-4 text-muted-foreground" />
        </Link>
      ) : null}
      <RecipeCatalog />
      {/* Job details can show file contents and package lists, so only admins see them. */}
      {session.data?.role === "admin" ? <JobHistory /> : null}
    </div>
  );
}
