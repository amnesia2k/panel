import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { resetTotp, setPassword } from "../security-api";
import { newPasswordProblem } from "../security-format";
import { useRefreshSecurity } from "../security-hooks";
import { OtherAccountsGuide } from "./security-guides";

/** The Linux account name shape the API accepts. */
const ACCOUNT_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;

/** Settings › Other accounts (admins): a new password, or two-step login off, for someone locked out. */
export function OtherAccountsPanel() {
  const refresh = useRefreshSecurity();
  const [user, setUser] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState<"password" | "totp">();
  const password = useWithPassword(setError);

  const run = async (kind: "password" | "totp", action: () => Promise<string>) => {
    setError(undefined);
    setDone(undefined);
    if (!ACCOUNT_PATTERN.test(user.trim())) {
      setError("Type the account's Linux username, for example deploy.");
      return;
    }
    setBusy(kind);
    await password.run(async () => {
      setDone(await action());
      void refresh();
    });
    setBusy(undefined);
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    const problem = newPasswordProblem(next, confirm);
    if (problem) {
      setError(problem);
      return;
    }
    const name = user.trim();
    void run("password", async () => {
      const result = await setPassword(name, next);
      setNext("");
      setConfirm("");
      return `New password set for ${name}. ${result.loggedOut} panel session${result.loggedOut === 1 ? "" : "s"} logged out.`;
    });
  };

  const turnOffTotp = () => {
    const name = user.trim();
    void run("totp", async () =>
      (await resetTotp(name)) ? `Two-step login is off for ${name}; they were logged out.` : `${name} didn't have two-step login on.`,
    );
  };

  return (
    <Panel>
      <PanelHeader title="Other accounts" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        <form noValidate onSubmit={submitPassword} className="flex flex-col gap-3">
          <TextField
            label="Account"
            autoCapitalize="none"
            spellCheck={false}
            className="font-mono sm:w-60"
            value={user}
            onChange={(e) => setUser(e.target.value)}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="New password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            <TextField label="New password again" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          {error ? <InlineError>{error}</InlineError> : null}
          {done ? (
            <p role="status" className="text-signal-strong">
              {done}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" isPending={busy === "password"} pendingLabel="Setting…">
              Set password
            </Button>
            <Button type="button" variant="outline" isPending={busy === "totp"} pendingLabel="Turning off…" onClick={turnOffTotp}>
              Turn off their two-step login
            </Button>
          </div>
        </form>
        <OtherAccountsGuide />
      </PanelBody>
      <ReauthDialog open={password.asking} action="change another account" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
