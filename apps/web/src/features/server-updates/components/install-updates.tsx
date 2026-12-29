import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { StatusBadge } from "@/components/ui/status-badge";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { JobOutput } from "@/features/setup/components/job-output";
import { JobSteps } from "@/features/setup/components/job-steps";
import { PlanPreview } from "@/features/setup/components/plan-preview";
import type { RecipePlan } from "@/features/setup/setup-contracts";
import { useApplyRecipe, useJobOutput, useJobs, usePlanRecipe } from "@/features/setup/setup-hooks";
import { JOB_STATE_LABELS } from "@/features/setup/setup-labels";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { serverUpdatesKeys } from "../server-updates-keys";

/** The recipe that installs updates; it has no inputs. */
const UPGRADE_RECIPE = "system-upgrade";

/**
 * Installing updates without leaving Settings: check what apt would do,
 * show it, apply it, and follow the job here. Sending people to the setup
 * screen for something they do every week or two felt like getting lost.
 */
export function InstallUpdates() {
  const planMutation = usePlanRecipe(UPGRADE_RECIPE);
  const applyMutation = useApplyRecipe(UPGRADE_RECIPE);
  const [plan, setPlan] = useState<RecipePlan>();
  const [jobId, setJobId] = useState<string>();
  const [error, setError] = useState<string>();
  const [askPassword, setAskPassword] = useState(false);
  const jobs = useJobs(true);

  // An install started earlier (before leaving the page, or in another tab)
  // is still going: follow it instead of offering to start another.
  const runningJob = jobs.data?.find((job) => job.recipeId === UPGRADE_RECIPE && job.state === "running");
  // "Done" on a job the list still calls running (not refetched yet) must not bring it back.
  const [dismissed, setDismissed] = useState<string>();
  const followed = jobId ?? (runningJob && runningJob.id !== dismissed ? runningJob.id : undefined);

  const check = async () => {
    setError(undefined);
    try {
      setPlan(await planMutation.mutateAsync({}));
    } catch (caught: unknown) {
      setError(messageOf(caught));
    }
  };

  const apply = async () => {
    if (!plan) return;
    setError(undefined);
    try {
      const job = await applyMutation.mutateAsync({ inputs: {}, planHash: plan.planHash });
      setJobId(job.id);
      setPlan(undefined);
    } catch (caught: unknown) {
      if (caught instanceof ApiRequestError && caught.code === API_ERROR_CODES.reauthRequired) {
        setAskPassword(true);
        return;
      }
      if (caught instanceof ApiRequestError && caught.code === API_ERROR_CODES.conflict) {
        // The server moved on since the check: say so and check again.
        setError(caught.message);
        await check();
        return;
      }
      setError(messageOf(caught));
    }
  };

  if (followed) {
    const close = () => {
      setDismissed(followed);
      setJobId(undefined);
    };
    return <InstallProgress jobId={followed} onClose={close} />;
  }

  const changes = plan?.changes.length ?? 0;
  return (
    <div className="flex flex-col gap-4">
      {!plan ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void check()} isPending={planMutation.isPending} pendingLabel="Checking the server…">
            Install updates
          </Button>
          <p className="text-xs text-muted-foreground">You see exactly what will change before anything runs.</p>
        </div>
      ) : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {plan ? (
        <section aria-label="What will change" className="flex flex-col gap-4 rounded-md border border-border p-4">
          {plan.blocked ? (
            <p role="alert" className="rounded-md bg-amber-soft px-3 py-2">
              <span className="font-medium">Can't run yet. </span>
              {plan.blocked}
            </p>
          ) : (
            <PlanPreview plan={plan} />
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            {changes > 0 && !plan.blocked ? (
              <Button onClick={() => void apply()} isPending={applyMutation.isPending} pendingLabel="Starting…">
                Install now
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setPlan(undefined)} disabled={applyMutation.isPending}>
              Cancel
            </Button>
            {changes > 0 && !plan.blocked ? (
              <p className="text-xs text-muted-foreground">Services keep running; a few may restart to load the new version.</p>
            ) : null}
          </div>
        </section>
      ) : null}
      <ReauthDialog
        open={askPassword}
        action="install updates"
        onCancel={() => setAskPassword(false)}
        onConfirmed={() => {
          setAskPassword(false);
          void apply();
        }}
      />
    </div>
  );
}

/** The install as it runs: its state, each step, and apt's output. */
function InstallProgress({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { job, lines, error } = useJobOutput(jobId);
  const finished = job !== undefined && job.state !== "running";

  // The waiting count (and the top bar's badge) changed with the install.
  useEffect(() => {
    if (finished) void queryClient.invalidateQueries({ queryKey: serverUpdatesKeys.all });
  }, [finished, queryClient]);

  return (
    <section aria-label="Installing updates" className="flex flex-col gap-4 rounded-md border border-border p-4">
      {error ? <InlineError>{error.message}</InlineError> : null}
      {job ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge tone={JOB_STATE_LABELS[job.state].tone}>{JOB_STATE_LABELS[job.state].label}</StatusBadge>
            <p role="status">{JOB_STATE_LABELS[job.state].explain}</p>
          </div>
          {job.error ? <p className="rounded-md bg-danger-soft px-3 py-2 font-mono text-xs text-danger">{job.error}</p> : null}
          <JobSteps steps={job.steps} />
          <JobOutput lines={lines} running={job.state === "running"} jobId={job.id} />
          {finished ? (
            <div>
              <Button variant="outline" onClick={onClose}>
                Done
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground">Starting…</p>
      )}
    </section>
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
