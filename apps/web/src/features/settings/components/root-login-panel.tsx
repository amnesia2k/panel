import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { cn } from "@/lib/cn";
import { rootLoginSavedMessage, rootOffWarning } from "../root-login";
import { saveRootLogin } from "../security-api";
import { useRefreshSecurity, useRootLogin } from "../security-hooks";
import { RootLoginGuide } from "./security-guides";

/** Settings › Access (admins): "Allow root to log in to the panel". */
export function RootLoginPanel() {
  const rootLogin = useRootLogin(true);
  const session = useSession();
  const refresh = useRefreshSecurity();
  const [asking, setAsking] = useState<boolean>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [saving, setSaving] = useState(false);
  const password = useWithPassword(setError);
  const youAreRoot = session.data?.user === "root";

  const save = async (allow: boolean) => {
    setAsking(undefined);
    setError(undefined);
    setDone(undefined);
    setSaving(true);
    await password.run(async () => {
      const result = await saveRootLogin(allow);
      setDone(rootLoginSavedMessage(result.allowRoot, result.endedSessions));
      // Root just logged itself out: its next request finds no session.
      void refresh();
    });
    setSaving(false);
  };

  const allowed = rootLogin.data?.allowRoot === true;
  return (
    <Panel>
      <PanelHeader title="Root login to the panel" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {rootLogin.isPending ? <LoadingState /> : null}
        {rootLogin.isError ? <InlineError>{rootLogin.error.message}</InlineError> : null}
        {rootLogin.data ? (
          <>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium" id="root-login-label">
                  Allow root to log in to the panel
                </p>
                <p className="text-muted-foreground">
                  {allowed
                    ? "Root may log in here, behind the login limits and two-step login if root sets it up."
                    : "Root can't log in here. Admin accounts (in the sudo group) still can."}{" "}
                  This doesn't change SSH.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={allowed}
                aria-labelledby="root-login-label"
                disabled={saving}
                onClick={() => setAsking(!allowed)}
                className={cn(
                  "relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50",
                  allowed ? "bg-signal-strong" : "bg-muted",
                )}
              >
                <span
                  aria-hidden
                  className={cn("absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-surface shadow transition-transform", allowed ? "translate-x-5" : "")}
                />
              </button>
            </div>
            {error ? <InlineError>{error}</InlineError> : null}
            {done ? (
              <p role="status" className="text-signal-strong">
                {done}
              </p>
            ) : null}
          </>
        ) : null}
        <RootLoginGuide />
      </PanelBody>
      {asking === false ? (
        <ConfirmDialog title="Stop root logging in to the panel?" confirmLabel="Turn root login off" destructive onConfirm={() => void save(false)} onCancel={() => setAsking(undefined)}>
          <p>
            Only admin accounts in the sudo group can log in after this. It's refused unless one of them has a password the panel can check.{" "}
            {rootOffWarning(rootLogin.data?.rootSessions ?? 0, youAreRoot)}
          </p>
          <p className="mt-2">To undo it over SSH: sudo panelctl allow-root on</p>
        </ConfirmDialog>
      ) : null}
      {asking === true ? (
        <ConfirmDialog title="Let root log in to the panel?" confirmLabel="Allow root" onConfirm={() => void save(true)} onCancel={() => setAsking(undefined)}>
          Root's password then opens the panel too. Bots try root on every login page they find, so keep that password long, or turn on two-step login as root.
        </ConfirmDialog>
      ) : null}
      <ReauthDialog open={password.asking} action="change whether root may log in" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
