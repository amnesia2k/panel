import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiRequestError } from "@/lib/api/request";
import { useLiveStream } from "@/lib/live/use-live-stream";
import { useNavigationLock } from "@/lib/navigation-lock";
import { applyRecipe, getJobOutput, getRecipe, listJobs, listRecipes, planRecipe, undoJob } from "./setup-api";
import { jobOutputSchema, type Job, type JobLine, type JobOutput, type RecipeInputs } from "./setup-contracts";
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
 * Follows a job until it ends. The live socket pushes new output as it
 * comes; while the socket is down it is asked for every second instead.
 * Each read carries the last line seen, so only new lines travel.
 */
export function useJobOutput(id: string): JobOutputState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<JobOutputState>({ job: undefined, lines: [], error: undefined });
  const after = useRef(0);
  const streaming = useRef(false);
  const [running, setRunning] = useState(false);

  // One handler for both paths, so a pushed answer and a polled one land the same way.
  const take = useRef<(out: JobOutput) => void>(() => undefined);
  take.current = (out) => {
    if (out.next < after.current) return;
    after.current = out.next;
    setState((prev) => ({ job: out.job, lines: [...prev.lines, ...out.lines].slice(-MAX_JOB_LINES), error: undefined }));
    const stillRunning = out.job.state === "running";
    setRunning(stillRunning);
    if (stillRunning) return;
    // The recipe states and the history changed with this job.
    void queryClient.invalidateQueries({ queryKey: setupKeys.all });
    // Site jobs change what the Sites page lists.
    void queryClient.invalidateQueries({ queryKey: sitesKeys.all });
  };

  const stream = useLiveStream({
    kind: "job",
    enabled: running,
    resetKey: id,
    params: () => ({ id, after: after.current }),
    schema: jobOutputSchema,
    onData: (out) => take.current(out),
  });
  useEffect(() => {
    streaming.current = stream.live;
  }, [stream.live]);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    after.current = 0;
    setState({ job: undefined, lines: [], error: undefined });
    setRunning(false);

    const poll = async () => {
      // The stream is carrying the output: just check again later, in case the socket drops.
      if (streaming.current) {
        timer = window.setTimeout(() => void poll(), JOB_POLL_MS);
        return;
      }
      try {
        const out = await getJobOutput(id, after.current, controller.signal);
        take.current(out);
        if (out.job.state === "running") timer = window.setTimeout(() => void poll(), JOB_POLL_MS);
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
  }, [id]);

  // This page is the only place the job's progress shows: stay until it ends.
  useNavigationLock(running, `"${state.job?.title ?? "This job"}" is still running on the server.`);

  return state;
}
