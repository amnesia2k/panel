import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiRequestError } from "@/lib/api/request";
import { applyRecipe, getJobOutput, getRecipe, listJobs, listRecipes, planRecipe, undoJob } from "./setup-api";
import type { Job, JobLine, RecipeInputs } from "./setup-contracts";
import { setupKeys } from "./setup-keys";
import { sitesKeys } from "@/features/sites/sites-keys";

/** How often a running job is asked for new output. */
const JOB_POLL_MS = 1_000;
/** After a failed poll (helper restarting), wait longer before the next. */
const JOB_POLL_RETRY_MS = 5_000;
/** Output kept on the page; the helper keeps the same number of lines. */
const MAX_JOB_LINES = 5_000;

export const recipesQueryOptions = () =>
  queryOptions({
    queryKey: setupKeys.recipes(),
    queryFn: ({ signal }) => listRecipes(signal),
  });

export const recipeQueryOptions = (id: string) =>
  queryOptions({
    queryKey: setupKeys.recipe(id),
    queryFn: ({ signal }) => getRecipe(id, signal),
    // The catalog is built into the helper; it only changes with an update.
    staleTime: 10 * 60_000,
  });

export const jobsQueryOptions = () =>
  queryOptions({
    queryKey: setupKeys.jobs(),
    queryFn: ({ signal }) => listJobs(signal),
  });

export function useRecipes() {
  return useQuery(recipesQueryOptions());
}

export function useRecipe(id: string, enabled = true) {
  return useQuery({ ...recipeQueryOptions(id), enabled: enabled && id !== "" });
}

/** Admin only; viewers get a 403 and the page hides the list. */
export function useJobs(enabled: boolean) {
  return useQuery({ ...jobsQueryOptions(), enabled });
}

export function usePlanRecipe(id: string) {
  return useMutation({
    mutationKey: [...setupKeys.recipe(id), "plan"],
    mutationFn: (inputs: RecipeInputs) => planRecipe(id, inputs),
  });
}

export function useApplyRecipe(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [...setupKeys.recipe(id), "apply"],
    mutationFn: ({ inputs, planHash }: { inputs: RecipeInputs; planHash: string }) => applyRecipe(id, inputs, planHash),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: setupKeys.jobs() }),
  });
}

export function useUndoJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => undoJob(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: setupKeys.jobs() }),
  });
}

export interface JobOutputState {
  job: Job | undefined;
  lines: JobLine[];
  /** Set while polling fails; cleared by the next good answer. */
  error: Error | undefined;
}

/**
 * Follows a job: asks for new output every second while it runs, then stops.
 * Each request carries the last line seen, so only new lines travel.
 */
export function useJobOutput(id: string): JobOutputState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<JobOutputState>({ job: undefined, lines: [], error: undefined });

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let after = 0;
    setState({ job: undefined, lines: [], error: undefined });

    const poll = async () => {
      try {
        const out = await getJobOutput(id, after, controller.signal);
        after = out.next;
        setState((prev) => ({
          job: out.job,
          lines: [...prev.lines, ...out.lines].slice(-MAX_JOB_LINES),
          error: undefined,
        }));
        if (out.job.state === "running") {
          timer = window.setTimeout(() => void poll(), JOB_POLL_MS);
          return;
        }
        // The recipe states and the history changed with this job.
        void queryClient.invalidateQueries({ queryKey: setupKeys.all });
        // Site jobs change what the Sites page lists.
        void queryClient.invalidateQueries({ queryKey: sitesKeys.all });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        setState((prev) => ({ ...prev, error: error instanceof Error ? error : new Error(String(error)) }));
        // No such job, or no permission: asking again won't change the answer.
        if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) return;
        timer = window.setTimeout(() => void poll(), JOB_POLL_RETRY_MS);
      }
    };
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, queryClient]);

  return state;
}
