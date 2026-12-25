import { PageHeader } from "@/components/layout/page-header";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/features/auth/auth-hooks";
import { formatDateTime, formatDuration } from "../setup-format";
import { useJobOutput, useRecipe } from "../setup-hooks";
import { backForGroup } from "../setup-order";
import { JOB_STATE_LABELS } from "../setup-labels";
import { JobOutput } from "./job-output";
import { JobSteps } from "./job-steps";
import { JobGuide } from "../guides/page-guides";
import { UndoJob } from "./undo-job";

/** An undo stops at its first failure; nothing is rolled back. */
const UNDO_FAILED =
  "An undo step failed, so the steps after it didn't run. The steps below show what was put back and what wasn't.";

/** A job as it runs: what it is doing, each step's state, and the live output. */
export function JobPage({ jobId }: { jobId: string }) {
  const { job, lines, error } = useJobOutput(jobId);
  const session = useSession();
  // Back to where the job's recipe lives: a tool's job goes back to Tools.
  const recipe = useRecipe(job?.recipeId ?? "", job !== undefined);
  const back = backForGroup(job ? recipe.data?.recipe.group : undefined);
  // Only a finished, successful job that isn't itself an undo; the helper
  // checks the rest (newest for its recipe, nothing changed since).
  const canUndo =
    job?.state === "succeeded" &&
    job.undoOf === undefined &&
    job.steps.some((step) => step.undo !== undefined) &&
    session.data?.role === "admin" &&
    !session.data.setupOnly;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <Link to={back.to} className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="h-4 w-4" />
        {back.label}
      </Link>
      {!job && !error ? <LoadingState label="Loading the job…" /> : null}
      {error ? <ErrorState message={error.message} /> : null}
      {job ? (
        <>
          <PageHeader
            title={job.title}
            description={
              <>
                Started {formatDateTime(job.startedAt)} by <span className="font-mono">{job.user}</span>
                {job.finishedAt ? <>, took {formatDuration(job.startedAt, job.finishedAt)}</> : null}
              </>
            }
            actions={<StatusBadge tone={JOB_STATE_LABELS[job.state].tone}>{JOB_STATE_LABELS[job.state].label}</StatusBadge>}
          />

          <p role="status" className="text-sm">
            {job.undoOf && job.state === "failed" ? UNDO_FAILED : JOB_STATE_LABELS[job.state].explain}
          </p>
          {job.undoOf ? (
            <p className="text-sm text-muted-foreground">
              This job undid{" "}
              <Link to="/setup/jobs/$jobId" params={{ jobId: job.undoOf }} className="font-mono underline">
                {job.undoOf}
              </Link>
              .
            </p>
          ) : null}
          {job.error ? <p className="rounded-md bg-danger-soft px-3 py-2 font-mono text-xs text-danger">{job.error}</p> : null}
          {canUndo ? <UndoJob job={job} /> : null}
          {job.state !== "running" ? <JobGuide /> : null}

          <Panel>
            <PanelHeader title="Steps" />
            <PanelBody>
              <JobSteps steps={job.steps} />
            </PanelBody>
          </Panel>

          <Panel>
            <PanelHeader title="Output" />
            <PanelBody>
              <JobOutput lines={lines} running={job.state === "running"} jobId={job.id} />
            </PanelBody>
          </Panel>
        </>
      ) : null}
    </div>
  );
}
