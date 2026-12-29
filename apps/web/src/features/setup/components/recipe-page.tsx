import { InlineError } from "@/components/ui/inline-error";
import { BackLinkView } from "./back-link";
import { useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { rememberSetupUser } from "@/features/auth/setup-mode";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { accountStart, initialValues, toInputs, type FieldValue, type FormValues } from "../recipe-form";
import type { RecipeDetail, RecipeInputs, RecipePlan } from "../setup-contracts";
import { useApplyRecipe, usePlanRecipe, useRecipe } from "../setup-hooks";
import { ADMIN_USER_RECIPE } from "../setup-labels";
import { RecipeGuide } from "../guides/recipe-guides";
import { PlanPreview } from "./plan-preview";
import { TextEditor } from "@/features/editor/components/text-editor";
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
  /** Shown in an empty text field: what the server uses when it stays empty (a site's file name). */
  placeholderFor?: (name: string, values: FormValues) => string | undefined;
  /** A last step after the preview: edit the file the plan ends with (a site's Nginx configuration). */
  finalEdit?: FinalEditOptions;
}

/**
 * The form's last step: the file the plan would write, in an editor. What
 * the person changes goes back as one input and is planned again, so the
 * preview and its fingerprint always cover exactly what is applied.
 */
export interface FinalEditOptions {
  /** The hidden input that carries the edited text. */
  input: string;
  title: string;
  description: ReactNode;
  /** A Monaco language id. */
  language: string;
  /** The text to edit, out of the plan; undefined when the plan writes none. */
  draft: (plan: RecipePlan) => string | undefined;
  /** What to edit when the plan writes nothing (the site already matches). */
  current?: string;
}

interface FinalDraft {
  /** What the plan would write. */
  base: string;
  /** The editor's text. */
  text: string;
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
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <BackLinkView back={back} />
      {recipe.isPending ? <LoadingState /> : null}
      {recipe.isError ? <ErrorState message={recipe.error.message} /> : null}
      {/* Keyed so a different recipe starts with a fresh form. */}
      {recipe.data ? (
        <RecipeWorkspace
          key={recipe.data.recipe.id}
          recipe={recipe.data.recipe}
          lastInputs={options.start ? undefined : recipe.data.lastInputs}
          setUp={recipe.data.setUp}
          doneFor={recipe.data.doneFor}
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
  /** Per-account recipes: the accounts it is already done for. */
  doneFor: string[] | undefined;
  options: RecipeFormOptions;
}

function RecipeWorkspace({ recipe, lastInputs, setUp, doneFor, options }: RecipeWorkspaceProps) {
  const navigate = useNavigate();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  // Root in setup mode may preview anything but only apply the admin account.
  const setupLocked = session.data?.setupOnly === true && recipe.id !== ADMIN_USER_RECIPE;
  const planMutation = usePlanRecipe(recipe.id);
  const applyMutation = useApplyRecipe(recipe.id);
  const [values, setValues] = useState<FormValues>(() =>
    initialValues(recipe, options.start ?? lastInputs ?? accountStart(recipe, session.data?.user, doneFor)),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [planned, setPlanned] = useState<PlannedChanges>();
  const [formError, setFormError] = useState<string>();
  const [askPassword, setAskPassword] = useState(false);
  const [draft, setDraft] = useState<FinalDraft>();
  const finalEdit = options.finalEdit;

  const change = (name: string, value: FieldValue) => {
    setValues((prev) => ({ ...prev, [name]: value }));
    // The preview no longer matches the form.
    setPlanned(undefined);
    setDraft(undefined);
    setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([field]) => field !== name)));
  };

  // next: the form as just changed by the last step, before React has it.
  const plan = async (event?: FormEvent, next: FormValues = values) => {
    event?.preventDefault();
    setFormError(undefined);
    const { inputs, errors } = toInputs(recipe, next);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    try {
      const result = await planMutation.mutateAsync(inputs);
      if (result.inputErrors.length > 0) {
        setFieldErrors(Object.fromEntries(result.inputErrors.map((e) => [e.field, e.message])));
        // The edited text has no field of its own to show its error under.
        const editError = finalEdit ? result.inputErrors.find((e) => e.field === finalEdit.input) : undefined;
        if (editError) setFormError(`${finalEdit?.title}: ${editError.message}`);
        setPlanned(undefined);
        setDraft(undefined);
        return;
      }
      setPlanned({ plan: result, inputs });
      const base = finalEdit ? (finalEdit.draft(result) ?? finalEdit.current) : undefined;
      setDraft(base === undefined ? undefined : { base, text: base });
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
  const edited = draft !== undefined && draft.text.trim() !== draft.base.trim();
  const customised = finalEdit !== undefined && typeof values[finalEdit.input] === "string" && values[finalEdit.input] !== "";
  // The edited text becomes the input, and the preview is made again from it.
  const replanWith = (text: string) => {
    if (!finalEdit) return;
    const next = { ...values, [finalEdit.input]: text };
    setValues(next);
    void plan(undefined, next);
  };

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
      {doneFor && doneFor.length > 0 ? (
        <p className="rounded-md bg-signal-soft px-3 py-2 text-sm">
          <span className="font-medium">{setUp} </span>
          This is set up for one account at a time, in that account's home folder. Nothing needs doing for{" "}
          {doneFor.join(", ")}; to set it up for another account too, enter that account below.
        </p>
      ) : null}
      {setUp && !doneFor?.length ? (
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
                placeholder={options.placeholderFor?.(input.name, values)}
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
            {finalEdit && draft && isAdmin && !planned.plan.blocked ? (
              <section aria-label={finalEdit.title} className="flex flex-col gap-3 border-t border-border pt-4">
                <div>
                  <h3 className="text-sm font-medium">{finalEdit.title}</h3>
                  <div className="text-sm text-muted-foreground">{finalEdit.description}</div>
                </div>
                <TextEditor label={finalEdit.title} value={draft.text} language={finalEdit.language} onChange={(text) => setDraft({ ...draft, text })} />
                <div className="flex flex-wrap items-center gap-3">
                  {edited ? (
                    <>
                      <Button onClick={() => replanWith(draft.text)} isPending={planMutation.isPending} pendingLabel="Checking…">
                        Continue with my changes
                      </Button>
                      <Button variant="outline" onClick={() => setDraft({ ...draft, text: draft.base })}>
                        Discard my changes
                      </Button>
                    </>
                  ) : null}
                  {customised && !edited ? (
                    <Button variant="outline" onClick={() => replanWith("")} isPending={planMutation.isPending} pendingLabel="Checking…">
                      Rebuild from the form
                    </Button>
                  ) : null}
                </div>
              </section>
            ) : null}
            {setupLocked && planned.plan.changes.length > 0 ? (
              <p className="border-t border-border pt-4 text-sm text-muted-foreground">
                Create your admin account first, then log in as it to apply this.
              </p>
            ) : null}
            {!setupLocked && planned.plan.changes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
                <Button onClick={() => void apply()} disabled={edited} isPending={applyMutation.isPending} pendingLabel="Starting…">
                  Apply {planned.plan.changes.length === 1 ? "this change" : `these ${planned.plan.changes.length} changes`}
                </Button>
                <p className="text-xs text-muted-foreground">
                  {edited ? "Continue with your changes first, so the preview shows them." : "If a step fails, the steps before it are undone."}
                </p>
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
