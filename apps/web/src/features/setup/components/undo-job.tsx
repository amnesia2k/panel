import { useNavigate } from "@tanstack/react-router";
import { Undo2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import type { Job } from "../setup-contracts";
import { useUndoJob } from "../setup-hooks";

/**
 * Undo for a finished job: asks first, then confirms the password like
 * apply does. The helper refuses (shown here) when a later job changed the
 * same recipe, or someone changed the files by hand since.
 */
export function UndoJob({ job }: { job: Job }) {
  const navigate = useNavigate();
  const undo = useUndoJob();
  const [confirming, setConfirming] = useState(false);
  const [askPassword, setAskPassword] = useState(false);
  const [error, setError] = useState<string>();
  const undoable = job.steps.filter((step) => step.undo !== undefined && step.state === "done");

  const run = async () => {
    setError(undefined);
    try {
      const started = await undo.mutateAsync(job.id);
      setConfirming(false);
      await navigate({ to: "/setup/jobs/$jobId", params: { jobId: started.id } });
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.code === API_ERROR_CODES.reauthRequired) {
        setAskPassword(true);
        return;
      }
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-4">
      {confirming ? (
        <>
          <p className="text-sm font-medium">Undo this job? These run, newest first:</p>
          <ul className="list-disc pl-5 text-sm text-muted-foreground">
            {undoable
              .slice()
              .reverse()
              .map((step, index) => (
                <li key={index}>{step.undo}</li>
              ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void run()} isPending={undo.isPending} pendingLabel="Starting…">
              Yes, undo it
            </Button>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={undo.isPending}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" onClick={() => setConfirming(true)}>
            <Undo2 aria-hidden className="h-4 w-4" />
            Undo this job
          </Button>
          <p className="text-xs text-muted-foreground">Puts back what this job changed, if nothing changed it since.</p>
        </div>
      )}
      {error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <ReauthDialog
        open={askPassword}
        action="undo this job"
        onCancel={() => setAskPassword(false)}
        onConfirmed={() => {
          setAskPassword(false);
          void run();
        }}
      />
    </div>
  );
}
