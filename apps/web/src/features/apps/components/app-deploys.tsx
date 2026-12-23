import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateTime } from "@/features/setup/setup-format";
import { useJobs } from "@/features/setup/setup-hooks";
import { JOB_STATE_LABELS } from "@/features/setup/setup-labels";
import { deploysOf } from "../app-form";

/** The app's deploys from the change history: who, when, how it ended, and its output. */
export function AppDeploys({ name }: { name: string }) {
  const jobs = useJobs(true);
  const deploys = jobs.data ? deploysOf(jobs.data, name) : [];
  return (
    <Panel aria-label="Deploys">
      <PanelHeader title="Deploys" icon={<History className="h-4 w-4" aria-hidden />} />
      <PanelBody>
        {jobs.isPending ? <LoadingState /> : null}
        {jobs.isError ? <ErrorState message={jobs.error.message} /> : null}
        {jobs.data && deploys.length === 0 ? <p className="text-sm text-muted-foreground">No deploys in the history.</p> : null}
        {deploys.length > 0 ? (
          <ul className="divide-y divide-border">
            {deploys.map((job) => (
              <li key={job.id}>
                <Link
                  to="/setup/jobs/$jobId"
                  params={{ jobId: job.id }}
                  className="-mx-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-2 py-2.5 hover:bg-muted"
                >
                  <span className="min-w-0 flex-1 text-sm font-medium">{job.undoOf ? "Rollback" : job.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatDateTime(job.startedAt)} · <span className="font-mono">{job.user}</span>
                  </span>
                  <StatusBadge tone={JOB_STATE_LABELS[job.state].tone}>{JOB_STATE_LABELS[job.state].label}</StatusBadge>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </PanelBody>
    </Panel>
  );
}
