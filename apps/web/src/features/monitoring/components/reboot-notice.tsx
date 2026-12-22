import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { useRebootServer, useSystemInfo } from "../monitoring-hooks";

/** Packages named in the notice before "and N more". */
const SHOWN_PACKAGES = 3;

/**
 * After an upgrade that needs it (a new kernel, a new libc), offers the
 * restart: admins only, asked twice, then a fresh password. The panel
 * itself never restarts the server on its own.
 */
export function RebootNotice() {
  const session = useSession();
  const info = useSystemInfo();
  const reboot = useRebootServer();
  const [confirming, setConfirming] = useState(false);
  const [askPassword, setAskPassword] = useState(false);
  const [error, setError] = useState<string>();

  if (!info.data?.rebootRequired || session.data?.role !== "admin" || session.data.setupOnly) return null;

  const packages = info.data.rebootPackages;
  const named =
    packages.length > SHOWN_PACKAGES
      ? `${packages.slice(0, SHOWN_PACKAGES).join(", ")} and ${packages.length - SHOWN_PACKAGES} more`
      : packages.join(", ");

  const run = async () => {
    setError(undefined);
    try {
      await reboot.mutateAsync();
      setConfirming(false);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.code === API_ERROR_CODES.reauthRequired) {
        setAskPassword(true);
        return;
      }
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
  };

  return (
    <div role="status" className="flex flex-col gap-3 rounded-md border border-amber bg-amber-soft px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <RotateCw aria-hidden className="h-4 w-4 shrink-0" />
        <p className="min-w-0 flex-1">
          {reboot.isSuccess
            ? "The server is restarting. The panel comes back in a minute or two; reload this page then."
            : `The server needs a restart to finish installing updates${named ? ` (${named})` : ""}.`}
        </p>
        {!reboot.isSuccess && !confirming ? (
          <Button variant="outline" onClick={() => setConfirming(true)}>
            Restart the server
          </Button>
        ) : null}
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1">Everything running on it stops for a minute or two, and SSH sessions are cut off.</p>
          <Button onClick={() => void run()} isPending={reboot.isPending} pendingLabel="Restarting…">
            Restart now
          </Button>
          <Button variant="outline" onClick={() => setConfirming(false)} disabled={reboot.isPending}>
            Cancel
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-danger">
          {error}
        </p>
      ) : null}
      <ReauthDialog
        open={askPassword}
        action="restart the server"
        onCancel={() => setAskPassword(false)}
        onConfirmed={() => {
          setAskPassword(false);
          void run();
        }}
      />
    </div>
  );
}
