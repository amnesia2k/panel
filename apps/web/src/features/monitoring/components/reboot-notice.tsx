import { InlineError } from "@/components/ui/inline-error";
import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Command, HelpGuide, Note } from "@/components/help/help-guide";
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
      {!reboot.isSuccess ? <RestartGuide /> : null}
      {error ? (
        <InlineError>
          {error}
        </InlineError>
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

/** What a restart does to what runs here, so the decision is an informed one. */
function RestartGuide() {
  return (
    <HelpGuide title="What happens during a restart, and is it urgent?">
      <p>
        Updates are already installed, but the running system still uses the old files until it restarts. For a kernel
        security fix that means the server stays exposed until then, so restart within a few days, at a quiet time.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>The server is unreachable for one to two minutes. Websites and APIs on it are down for that time.</li>
        <li>Open SSH sessions are cut off; this page reconnects when the panel is back.</li>
        <li>
          Everything set to start at boot comes back by itself: Nginx, databases, Docker containers with a restart policy
          (<code>restart: unless-stopped</code> or <code>always</code>), and PM2 apps you saved with <code>pm2 save</code>.
        </li>
        <li>Things you started by hand (a script in a terminal, a container without a restart policy) don't come back.</li>
      </ul>
      <Note>Not sure what would come back? Before restarting, check from an SSH session:</Note>
      <Command label="Containers and their restart policy:" text={"docker ps --format '{{.Names}}: {{.Status}}' && docker inspect -f '{{.Name}} {{.HostConfig.RestartPolicy.Name}}' $(docker ps -q)"} />
      <Command label="PM2 apps (run pm2 save if the list is what you want back):" text="pm2 ls" />
    </HelpGuide>
  );
}
