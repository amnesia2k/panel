import { Link } from "@tanstack/react-router";
import { ArrowRight, CircleCheck, KeyRound } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { useSession } from "@/features/auth/auth-hooks";
import { TerminalOffer } from "@/features/terminal/components/terminal-offer";
import { SetupOverviewGuide } from "../guides/page-guides";
import { useRecipes } from "../setup-hooks";
import { nextRecipe, recommendedProgress } from "../setup-order";
import { DatabaseCatalog } from "./database-catalog";
import { JobHistory } from "./job-history";
import { RecipeCatalog } from "./recipe-catalog";
import { RootLoginSuggestion } from "./root-login-suggestion";

/** Server setup: what is set up, what isn't, and what was changed. */
export function SetupOverview() {
  const session = useSession();
  const recipes = useRecipes();
  const next = recipes.data && !session.data?.setupOnly ? nextRecipe(recipes.data) : undefined;
  const progress = recipes.data ? recommendedProgress(recipes.data) : undefined;
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-8">
      <PageHeader
        title="Server setup"
        description="Each step checks this server first and shows exactly what it would change before anything runs. Steps already done are left alone."
        help={<SetupOverviewGuide />}
      />
      {progress ? <NextStep next={next} done={progress.done} total={progress.total} /> : null}
      <RootLoginSuggestion
        isAdmin={session.data?.role === "admin" && !session.data.setupOnly}
        adminUserDone={recipes.data?.some((r) => r.id === "admin-user" && r.state === "done") === true}
      />
      {session.data?.setupOnly ? null : (
        <Link
          to="/setup/ssh-access"
          className="flex items-center gap-3 rounded-xl border border-border bg-surface p-4 text-sm hover:bg-muted"
        >
          <KeyRound aria-hidden className="h-5 w-5 shrink-0 text-signal-strong" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">SSH access</span>
            <span className="block text-muted-foreground">Add an SSH key from your computer, see the keys on each account, and choose password login per account.</span>
          </span>
          <ArrowRight aria-hidden className="h-4 w-4 shrink-0" />
        </Link>
      )}
      {/* The last offer of the wizard, once the recommended steps are done. */}
      {progress && !next && session.data?.role === "admin" && !session.data.setupOnly ? <TerminalOffer /> : null}
      <RecipeCatalog />
      <DatabaseCatalog />
      {/* Job details can show file contents and package lists, so only admins see them. */}
      {session.data?.role === "admin" ? <JobHistory /> : null}
    </div>
  );
}

interface NextStepProps {
  next?: { id: string; title: string; description: string };
  done: number;
  total: number;
}

/** Where to go now, and how far along the recommended steps are. */
function NextStep({ next, done, total }: NextStepProps) {
  const percent = total === 0 ? 100 : Math.round((done / total) * 100);
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <p className="text-sm text-muted-foreground">
          {done} of {total} recommended steps done
        </p>
        <div
          role="progressbar"
          aria-label="Recommended steps done"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full rounded-full bg-signal transition-[width] duration-500" style={{ width: `${percent}%` }} />
        </div>
      </div>
      {next ? (
        <Link
          to="/setup/recipes/$recipeId"
          params={{ recipeId: next.id }}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md bg-signal-strong px-4 text-sm font-medium text-on-signal hover:opacity-90"
        >
          Next: {next.title}
          <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
      ) : (
        <p className="flex items-center gap-2 text-sm font-medium text-signal-strong">
          <CircleCheck aria-hidden className="h-5 w-5" />
          The recommended setup is done. Add what your apps need below.
        </p>
      )}
    </div>
  );
}
