import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  jobListSchema,
  jobOutputSchema,
  jobResultSchema,
  recipeListSchema,
  recipePlanSchema,
  recipeResultSchema,
  type Job,
  type JobOutput,
  type RecipeWithLastInputs,
  type RecipeInputs,
  type RecipePlan,
  type RecipeSummary,
} from "./setup-contracts";

export async function listRecipes(signal?: AbortSignal): Promise<RecipeSummary[]> {
  return (await requestData(api.get<unknown>("/recipes", { signal }), recipeListSchema)).recipes;
}

export function getRecipe(id: string, signal?: AbortSignal): Promise<RecipeWithLastInputs> {
  return requestData(api.get<unknown>(`/recipes/${encodeURIComponent(id)}`, { signal }), recipeResultSchema);
}

/**
 * A plan checks the server several ways (apt, sshd's journal, files), each
 * capped at 15 s by the helper, so it gets longer than the usual request.
 */
const PLAN_TIMEOUT_MS = 60_000;

/** Read-only on the server: works out what applying would change. */
export function planRecipe(id: string, inputs: RecipeInputs): Promise<RecipePlan> {
  return requestData(api.post<unknown>(`/recipes/${encodeURIComponent(id)}/plan`, { inputs }, { timeout: PLAN_TIMEOUT_MS }), recipePlanSchema);
}

/** Starts the job; fails with 1006 until the password was confirmed in the last 5 minutes. */
export async function applyRecipe(id: string, inputs: RecipeInputs, planHash: string): Promise<Job> {
  return (await requestData(api.post<unknown>(`/recipes/${encodeURIComponent(id)}/apply`, { inputs, planHash }), jobResultSchema)).job;
}

export async function listJobs(signal?: AbortSignal): Promise<Job[]> {
  return (await requestData(api.get<unknown>("/jobs", { signal }), jobListSchema)).jobs;
}

/** Starts a job that reverses a finished one; 1006 until the password was confirmed. */
export async function undoJob(id: string): Promise<Job> {
  return (await requestData(api.post<unknown>(`/jobs/${encodeURIComponent(id)}/undo`, {}), jobResultSchema)).job;
}

/** The job, plus output lines after `after`. */
export function getJobOutput(id: string, after: number, signal?: AbortSignal): Promise<JobOutput> {
  return requestData(api.get<unknown>(`/jobs/${encodeURIComponent(id)}`, { params: { after }, signal }), jobOutputSchema);
}
