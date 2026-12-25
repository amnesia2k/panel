import { InlineError } from "@/components/ui/inline-error";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { rememberSetupUser } from "@/features/auth/setup-mode";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { initialValues, toInputs, type FieldValue, type FormValues } from "../recipe-form";
import type { RecipeDetail, RecipeInputs, RecipePlan } from "../setup-contracts";
import { useApplyRecipe, usePlanRecipe, useRecipe } from "../setup-hooks";
import { ADMIN_USER_RECIPE } from "../setup-labels";
import { RecipeGuide } from "../guides/recipe-guides";
import { PlanPreview } from "./plan-preview";
import { RecipeField } from "./recipe-field";
import { PageHeader } from "@/components/layout/page-header";
import { backForGroup, type BackLink } from "../setup-order";

/**
 * How another page (Sites) reuses a recipe's form: its own title and back
 * link, starting values instead of the last applied ones, fields that can't
 * change (a site's domain), fields hidden by other values, and an intro.
 */
export interface RecipeFormOptions {
  title?: string;
  description?: string;
  back?: BackLink;
  start?: Record<string, unknown>;
  locked?: readonly string[];
  isHidden?: (name: string, values: FormValues) => boolean;
  /** Shown above the form, after the guide (what Apps found in the repository). */
  intro?: ReactNode;
  /** Drawn under the form from what it holds now (the prompt's live preview). */
  preview?: (values: FormValues) => ReactNode;
}

interface RecipePageProps {
  recipeId: string;
  options?: RecipeFormOptions;
}

/** One recipe: its form, the preview of what it would change, and the apply button. */
export function RecipePage({ recipeId, options = {} }: RecipePageProps) {
  const recipe = useRecipe(recipeId);
  const back = options.back ?? backForGroup(recipe.data?.recipe.group);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <Link to={back.to} className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="h-4 w-4" />
        {back.label}
      </Link>
      {recipe.isPending ? <LoadingState /> : null}
      {recipe.isError ? <ErrorState message={recipe.error.message} /> : null}
      {/* Keyed so a different recipe starts with a fresh form. */}
      {recipe.data ? (
        <RecipeWorkspace
          key={recipe.data.recipe.id}
          recipe={recipe.data.recipe}
          lastInputs={options.start ? undefined : recipe.data.lastInputs}
          setUp={recipe.data.setUp}
          options={options}
        />
      ) : null}
    </div>
  );
}

interface PlannedChanges {
  plan: RecipePlan;
  inputs: RecipeInputs;
}

interface RecipeWorkspaceProps {
  recipe: RecipeDetail;
  lastInputs: Record<string, unknown> | undefined;
  /** Set when the software is already on the server, put there without the panel. */
  setUp: string | undefined;
  options: RecipeFormOptions;
}

function RecipeWorkspace({ recipe, lastInputs, setUp, options }: RecipeWorkspaceProps) {
  const navigate = useNavigate();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  // Root in setup mode may preview anything but only apply the admin account.
  const setupLocked = session.data?.setupOnly === true && recipe.id !== ADMIN_USER_RECIPE;
  const planMutation = usePlanRecipe(recipe.id);
  const applyMutation = useApplyRecipe(recipe.id);
  const [values, setValues] = useState<FormValues>(() => initialValues(recipe, options.start ?? lastInputs));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [planned, setPlanned] = useState<PlannedChanges>();
  const [formError, setFormError] = useState<string>();
  const [askPassword, setAskPassword] = useState(false);

  const change = (name: string, value: FieldValue) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    // The preview no longer matches the form.
    setPlanned(undefined);
    setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([field]) => field !== name)));
  };

  const plan = async (event?: FormEvent) => {
    event?.preventDefault();
    setFormError(undefined);
    const { inputs, errors } = toInputs(recipe, values);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    try {
      const result = await planMutation.mutateAsync(inputs);
      if (result.inputErrors.length > 0) {
        setFieldErrors(Object.fromEntries(result.inputErrors.map((e) => [e.field, e.message])));
        setPlanned(undefined);
        return;
      }
      setPlanned({ plan: result, inputs });
    } catch (error: unknown) {
      setFormError(messageOf(error));
    }
  };

  const apply = async () => {
    if (!planned) return;
    setFormError(undefined);
    try {
      const job = await applyMutation.mutateAsync({ inputs: planned.inputs, planHash: planned.plan.planHash });
      if (session.data?.setupOnly && recipe.id === ADMIN_USER_RECIPE && typeof planned.inputs.username === "string") {
        // When the job succeeds root is logged out; the login screen then
        // says to log in as this account.
        rememberSetupUser(planned.inputs.username);
      }
      await navigate({ to: "/setup/jobs/$jobId", params: { jobId: job.id } });
    } catch (error: unknown) {
      if (error instanceof ApiRequestError && error.code === API_ERROR_CODES.reauthRequired) {
        setAskPassword(true);
        return;
      }
      if (error instanceof ApiRequestError && error.code === API_ERROR_CODES.conflict) {
        // The server moved on since the preview: show the message and a fresh plan.
        setFormError(error.message);
        setPlanned(undefined);
        await plan();
        return;
      }
      setFormError(messageOf(error));
    }
  };

  const busy = planMutation.isPending || applyMutation.isPending;

  return (
    <>
      <PageHeader
        title={options.title ?? recipe.title}
        description={
          <>
            {options.description ?? recipe.description}
            {lastInputs ? <span className="mt-1 block text-xs">The form shows the settings you last applied.</span> : null}
          </>
        }
        help={<RecipeGuide recipeId={recipe.id} values={values} />}
      />
      {setUp ? (
        <p className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          <span className="font-medium">Nothing to do here. </span>
          {setUp} You don't need to apply this recipe.
        </p>
      ) : null}
            {options.intro}

      <Panel>
        <PanelHeader title="Settings" />
        <PanelBody>
          <form noValidate onSubmit={(event) => void plan(event)} className="flex flex-col gap-5">
            {recipe.inputs.length === 0 ? <p className="text-sm text-muted-foreground">This recipe has nothing to choose.</p> : null}
            {recipe.inputs
              .filter((input) => !options.isHidden?.(input.name, values))
              .map((input) => (
              <RecipeField
                key={input.name}
                input={input}
                value={values[input.name] ?? ""}
                error={fieldErrors[input.name]}
                disabled={!isAdmin || busy || options.locked?.includes(input.name) === true}
                username={typeof values.username === "string" ? values.username : undefined}
                onChange={(value) => change(input.name, value)}
              />
            ))}
            {isAdmin ? (
              <div>
                <Button type="submit" variant={planned ? "outline" : "primary"} isPending={planMutation.isPending} pendingLabel="Checking the server…">
                  {planned ? "Check again" : "Preview changes"}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Only admins can preview and apply changes.</p>
            )}
          </form>
          {options.preview ? <div className="mt-5 border-t border-border pt-5">{options.preview(values)}</div> : null}
        </PanelBody>
      </Panel>

      {formError ? (
        <InlineError>
          {formError}
        </InlineError>
      ) : null}

      {planned ? (
        <Panel aria-label="Preview">
          <PanelHeader title="What will change" />
          <PanelBody className="flex flex-col gap-5">
            {planned.plan.blocked ? (
              <p role="alert" className="rounded-md bg-amber-soft px-3 py-2 text-sm">
                <span className="font-medium">Can't run yet. </span>
                {planned.plan.blocked}
              </p>
            ) : (
              <PlanPreview plan={planned.plan} />
            )}
            {setupLocked && planned.plan.changes.length > 0 ? (
              <p className="border-t border-border pt-4 text-sm text-muted-foreground">
                Create your admin account first, then log in as it to apply this.
              </p>
            ) : null}
            {!setupLocked && planned.plan.changes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <Button onClick={() => void apply()} isPending={applyMutation.isPending} pendingLabel="Starting…">
                  Apply {planned.plan.changes.length === 1 ? "this change" : `these ${planned.plan.changes.length} changes`}
                </Button>
                <p className="text-xs text-muted-foreground">If a step fails, the steps before it are undone.</p>
              </div>
            ) : null}
          </PanelBody>
        </Panel>
      ) : null}

      <ReauthDialog
        open={askPassword}
        action="apply these changes"
        onCancel={() => setAskPassword(false)}
        onConfirmed={() => {
          setAskPassword(false);
          void apply();
        }}
      />
    </>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
