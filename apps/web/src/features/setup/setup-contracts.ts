import { z } from "zod";

/** Mirrors packages/protocol (rpc.schema.json); checked at the edge like every API answer. */
export const RECIPE_STATES = ["done", "partial", "todo", "needs-input", "blocked"] as const;
export type RecipeState = (typeof RECIPE_STATES)[number];

export const RECIPE_INPUT_TYPES = [
  "hostname",
  "username",
  "timezone",
  "choice",
  "choices",
  "port",
  "integer",
  "bool",
  "password",
  "sshkey",
  "identifier",
  "address",
  "slug",
  "repo",
  "branch",
  "command",
  "secret",
  "hostnames",
  "login",
  "person",
  "email",
  "aliases",
  "envvars",
  "paths",
  "filename",
  "nginxconf",
  "fingerprint",
  "confirm",
] as const;
export type RecipeInputType = (typeof RECIPE_INPUT_TYPES)[number];

export const JOB_STATES = ["running", "succeeded", "failed", "rolled-back", "interrupted"] as const;
export type JobState = (typeof JOB_STATES)[number];

export const JOB_STEP_STATES = ["pending", "running", "done", "failed", "undone", "undo-failed"] as const;
export type JobStepState = (typeof JOB_STEP_STATES)[number];

export const recipeInputValueSchema = z.union([z.string(), z.array(z.string()), z.number(), z.boolean()]);
export type RecipeInputValue = z.infer<typeof recipeInputValueSchema>;
export type RecipeInputs = Record<string, RecipeInputValue>;

export const recipeSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  group: z.string(),
  state: z.enum(RECIPE_STATES),
  /** Why the recipe can't run here yet, when state is blocked. */
  blocked: z.string().optional(),
  /** How the software got here without the panel; state is done then. */
  setUp: z.string().optional(),
  /** Per-account recipes: the accounts it is already done for. */
  doneFor: z.array(z.string()).optional(),
});
export type RecipeSummary = z.infer<typeof recipeSummarySchema>;

export const recipeInputSchema = z.object({
  name: z.string(),
  label: z.string(),
  help: z.string(),
  type: z.enum(RECIPE_INPUT_TYPES),
  default: recipeInputValueSchema.optional(),
  options: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});
export type RecipeInput = z.infer<typeof recipeInputSchema>;

export const recipeDetailSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  group: z.string(),
  inputs: z.array(recipeInputSchema),
  /** Per-account recipes: the input that names the account. */
  accountInput: z.string().optional(),
});
export type RecipeDetail = z.infer<typeof recipeDetailSchema>;

export const recipeChangeSchema = z.object({
  kind: z.string(),
  summary: z.string(),
  packages: z.array(z.string()).optional(),
  path: z.string().optional(),
  content: z.string().optional(),
  previous: z.string().optional(),
  mode: z.string().optional(),
  timezone: z.string().optional(),
  unit: z.string().optional(),
});
export type RecipeChange = z.infer<typeof recipeChangeSchema>;

export const recipePlanSchema = z.object({
  id: z.string(),
  state: z.enum(RECIPE_STATES),
  changes: z.array(recipeChangeSchema),
  unchanged: z.array(z.string()),
  warnings: z.array(z.string()).optional(),
  inputErrors: z.array(z.object({ field: z.string(), message: z.string() })),
  planHash: z.string(),
  /** Why it can't run on this server as it is; changes is empty then. */
  blocked: z.string().optional(),
});
export type RecipePlan = z.infer<typeof recipePlanSchema>;

export const jobStepSchema = z.object({
  summary: z.string(),
  kind: z.string(),
  state: z.enum(JOB_STEP_STATES),
  error: z.string().optional(),
  undo: z.string().optional(),
  /** Plain-English advice for a known failure. */
  hint: z.string().optional(),
});
export type JobStep = z.infer<typeof jobStepSchema>;

export const jobSchema = z.object({
  id: z.string(),
  recipeId: z.string(),
  title: z.string(),
  user: z.string(),
  inputs: z.record(z.string(), z.unknown()),
  state: z.enum(JOB_STATES),
  steps: z.array(jobStepSchema),
  error: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  /** For an undo job, the job it reversed. */
  undoOf: z.string().optional(),
});
export type Job = z.infer<typeof jobSchema>;

export const jobLineSchema = z.object({ seq: z.number(), text: z.string() });
export type JobLine = z.infer<typeof jobLineSchema>;

export const recipeListSchema = z.object({ recipes: z.array(recipeSummarySchema) });
export const recipeResultSchema = z.object({
  recipe: recipeDetailSchema,
  /** What the last successful job used; the form starts from it. */
  lastInputs: z.record(z.string(), z.unknown()).optional(),
  /** How the software got here without the panel, if it did. */
  setUp: z.string().optional(),
  /** Per-account recipes: the accounts it is already done for. */
  doneFor: z.array(z.string()).optional(),
});
export type RecipeWithLastInputs = z.infer<typeof recipeResultSchema>;
export const jobResultSchema = z.object({ job: jobSchema });
export const jobListSchema = z.object({ jobs: z.array(jobSchema) });
export const jobOutputSchema = z.object({ job: jobSchema, lines: z.array(jobLineSchema), next: z.number() });
export type JobOutput = z.infer<typeof jobOutputSchema>;
