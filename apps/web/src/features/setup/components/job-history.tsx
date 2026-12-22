import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatDateTime } from "../setup-format";
import { useJobs } from "../setup-hooks";
import { JOB_STATE_LABELS } from "../setup-labels";

/** Every change made through recipes, newest first, from the helper's change journal. */
export function JobHistory() {
  const jobs = useJobs(true);
  return (
    <Panel aria-label="Change history">
      <PanelHeader title="Change history" icon={<History className="h-4 w-4" aria-hidden />} />
      <PanelBody>
        {jobs.isPending ? <LoadingState /> : null}
        {jobs.isError ? <ErrorState message={jobs.error.message} /> : null}
        {jobs.data?.length === 0 ? <p className="text-sm text-muted-foreground">Nothing applied yet.</p> : null}
        {jobs.data && jobs.data.length > 0 ? (
          <ul className="divide-y divide-border">
            {jobs.data.map((job) => (
              <li key={job.id}>
                <Link
                  to="/setup/jobs/$jobId"
                  params={{ jobId: job.id }}
                  className="-mx-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-2 py-2.5 hover:bg-muted"
                >
                  <span className="min-w-0 flex-1 text-sm font-medium">{job.title}</span>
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
