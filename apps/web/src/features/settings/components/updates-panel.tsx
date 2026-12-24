import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/apps/components/use-with-password";
import { startUpdate } from "../updates-api";
import { useCheckForUpdates, useUpdateOverview, useUpdateStatus } from "../updates-hooks";
import { UpdateProgress } from "./update-progress";
import { UpdatesGuide } from "./updates-guide";

/** Settings → Updates: the running version, the newest release, and updating to it. */
export function UpdatesPanel() {
  const isAdmin = useSession().data?.role === "admin";
  const overview = useUpdateOverview();
  const check = useCheckForUpdates();
  const [startedId, setStartedId] = useState<string>();
  const [error, setError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const password = useWithPassword(setError);
  const status = useUpdateStatus(isAdmin, startedId !== undefined);
  const last = status.data?.last;
  // Stop following once the started update has a result.
  const following = startedId !== undefined && !(last?.id === startedId && !last.running);

  const update = async (version: string) => {
    setError(undefined);
    setStarting(true);
    await password.run(async () => {
      setStartedId(await startUpdate(version));
      void status.refetch();
    });
    setStarting(false);
  };

  return (
    <Panel>
      <PanelHeader title="Updates" />
      <PanelBody className="flex flex-col gap-4 text-sm">
        {overview.isPending ? <LoadingState /> : null}
        {overview.isError ? <ErrorState message={overview.error.message} /> : null}
        {overview.data ? (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
              <dt className="text-muted-foreground">Running</dt>
              <dd className="font-mono">{overview.data.current}</dd>
              <dt className="text-muted-foreground">Newest release</dt>
              <dd>
                {overview.data.latest ? (
                  <>
                    <span className="font-mono">{overview.data.latest.version}</span>{" "}
                    <a href={overview.data.latest.url} target="_blank" rel="noreferrer" className="text-signal-strong hover:underline">
                      release page
                    </a>
                  </>
                ) : (
                  <span className="text-muted-foreground">not known yet</span>
                )}
              </dd>
              <dt className="text-muted-foreground">Last checked</dt>
              <dd>
                {overview.data.checkedAt
                  ? new Date(overview.data.checkedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
                  : overview.data.checkEnabled
                    ? "not yet (the first check runs a minute after the panel starts)"
                    : "never: daily checks are off"}
              </dd>
            </dl>
            {overview.data.error ? (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger">
                The last check failed, so the panel doesn't know whether an update exists. {overview.data.error}
              </p>
            ) : null}
            {!overview.data.error && overview.data.latest && !overview.data.available ? (
              <p className="text-signal-strong">You're running the newest release.</p>
            ) : null}
            {isAdmin ? (
              <div className="flex flex-wrap gap-2">
                {overview.data.available && overview.data.latest ? (
                  <Button
                    onClick={() => void update(overview.data.latest?.version ?? "")}
                    isPending={starting}
                    pendingLabel="Starting…"
                    disabled={following}
                  >
                    Update to {overview.data.latest.version}
                  </Button>
                ) : null}
                <Button variant="outline" onClick={() => check.mutate()} isPending={check.isPending} pendingLabel="Checking…">
                  <RefreshCw aria-hidden className="h-4 w-4" />
                  Check now
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">An admin can update the panel.</p>
            )}
            {check.isError ? <p className="text-danger">{check.error.message}</p> : null}
            {overview.data.available && overview.data.latest?.notes ? (
              <details>
                <summary className="cursor-pointer text-muted-foreground">What's new in {overview.data.latest.version}</summary>
                <p className="mt-2 whitespace-pre-wrap rounded-md border border-border bg-surface p-3">{overview.data.latest.notes}</p>
              </details>
            ) : null}
          </>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger">
            {error}
          </p>
        ) : null}
        {following && !last?.running ? (
          <p role="status" className="text-muted-foreground">Starting the update and waiting for the panel to restart…</p>
        ) : null}
        {last && status.data ? <UpdateProgress run={last} version={status.data.version} /> : null}
        <UpdatesGuide />
      </PanelBody>
      <ReauthDialog open={password.asking} action="update the panel" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
