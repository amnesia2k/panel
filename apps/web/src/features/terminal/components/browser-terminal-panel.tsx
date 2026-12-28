import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Command, GuideHeading, HelpGuide, Warning } from "@/components/help/help-guide";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { saveTerminalSettings } from "../terminal-api";
import type { TerminalSettings } from "../terminal-contracts";
import { useRefreshTerminals, useTerminalSettings } from "../terminal-hooks";
import { MAX_IDLE_MINUTES, MIN_IDLE_MINUTES, parseAccounts, settingsProblem } from "../terminal-settings-form";

/** Settings › Access (admins): who may open a shell in the browser. Off on install. */
export function BrowserTerminalPanel() {
  const saved = useTerminalSettings(true);
  const refresh = useRefreshTerminals();
  const [draft, setDraft] = useState<TerminalSettings>();
  const [accountsText, setAccountsText] = useState<string>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [saving, setSaving] = useState(false);
  const password = useWithPassword(setError);
  const accountsId = useId();
  const idleId = useId();

  const current = draft ?? saved.data;
  const text = accountsText ?? saved.data?.accounts.join("\n") ?? "";
  const change = (next: Partial<TerminalSettings>) => {
    if (!current) return;
    setDone(undefined);
    setDraft({ ...current, ...next });
  };

  const save = async () => {
    if (!current) return;
    const settings: TerminalSettings = { ...current, accounts: parseAccounts(text) };
    const problem = settingsProblem(settings);
    setError(problem);
    setDone(undefined);
    if (problem) return;
    setSaving(true);
    await password.run(async () => {
      const result = await saveTerminalSettings(settings);
      setDraft(result);
      setAccountsText(result.accounts.join("\n"));
      setDone(result.enabled ? "Saved. The browser terminal is on for the accounts above." : "Saved. The browser terminal is off; open terminals keep running until they close.");
      void refresh();
    });
    setSaving(false);
  };

  return (
    <Panel>
      <PanelHeader title="Browser terminal" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {saved.isPending ? <LoadingState /> : null}
        {saved.isError ? <InlineError>{saved.error.message}</InlineError> : null}
        {current ? (
          <>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={current.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
              <span>
                <span className="font-medium">Allow a shell in the browser</span>
                <span className="block text-muted-foreground">
                  Off until you turn it on. Opening a terminal always asks for the password again (and the two-step code when it's set up).
                </span>
              </span>
            </label>
            <fieldset disabled={!current.enabled} className="flex flex-col gap-3 disabled:opacity-60">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={current.admins} onChange={(e) => change({ admins: e.target.checked })} />
                Admins (the sudo, admin and wheel groups) may use it
              </label>
              <div className="flex flex-col gap-1">
                <label htmlFor={accountsId} className="font-medium">
                  Other accounts allowed, one per line
                </label>
                <textarea
                  id={accountsId}
                  rows={3}
                  spellCheck={false}
                  placeholder="deploy"
                  className="max-w-sm rounded-md border border-input bg-surface px-3 py-2 font-mono text-sm"
                  value={text}
                  onChange={(e) => {
                    setDone(undefined);
                    setAccountsText(e.target.value);
                  }}
                />
                <span className="text-xs text-muted-foreground">Their shell has exactly their own Linux permissions, as SSH would give them.</span>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={idleId} className="font-medium">
                  Close a terminal after this many minutes without typing
                </label>
                <input
                  id={idleId}
                  type="number"
                  min={MIN_IDLE_MINUTES}
                  max={MAX_IDLE_MINUTES}
                  className="h-9 w-24 rounded-md border border-input bg-surface px-2"
                  value={current.idleMinutes}
                  onChange={(e) => change({ idleMinutes: Number(e.target.value) })}
                />
              </div>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={current.recording} onChange={(e) => change({ recording: e.target.checked })} />
                <span>
                  <span className="font-medium">Record every terminal</span>
                  <span className="block text-muted-foreground">
                    Output is saved in /var/lib/panel/recordings (asciinema files only root can read), kept 30 days. The terminal shows a
                    "Recorded" mark.
                  </span>
                </span>
              </label>
              {current.recording ? (
                <Warning>
                  Recordings hold whatever appears on screen, including secrets printed by commands and anything typed where it echoes. Turn it on
                  only when the server must keep a record.
                </Warning>
              ) : null}
            </fieldset>
            <p className="text-xs text-muted-foreground">
              The browser terminal isn't SSH: SSH's settings (keys only, PermitRootLogin, the SSH port, fail2ban's sshd jail) don't apply to it.
              The panel's own protections do: HTTPS, the random address, login limits and lockout, two-step login and the IP allowlist above.
            </p>
            {error ? <InlineError>{error}</InlineError> : null}
            {done ? (
              <p role="status" className="text-signal-strong">
                {done}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => void save()} isPending={saving} pendingLabel="Saving…">
                Save
              </Button>
              {saved.data?.enabled ? (
                <Link to="/terminal" className="text-signal-strong hover:underline">
                  Open the terminal
                </Link>
              ) : null}
            </div>
          </>
        ) : null}
        <BrowserTerminalGuide />
      </PanelBody>
      <ReauthDialog open={password.asking} action="change who may open a shell in the browser" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}

function BrowserTerminalGuide() {
  return (
    <HelpGuide title="Need help? What turning it on means">
      <p>
        It gives the accounts you pick their own login shell in the browser, the same thing <code>ssh you@server</code> gives them, even when the
        SSH port is closed or the key is lost.
      </p>
      <GuideHeading>What protects it</GuideHeading>
      <p>
        A stolen panel session can't quietly become a shell: opening one needs the password from the last 5 minutes, plus the two-step code if
        it's set up. Logging out, ending a session in Settings › Sessions or changing the password ends that session's terminals straight away.
        Each terminal's start and end, account, root or not, address and length go in the audit log; what's typed doesn't.
      </p>
      <GuideHeading>Turning it off again</GuideHeading>
      <p>Untick the switch and save. New terminals are refused; to end the ones still open, log those sessions out in Settings › Sessions.</p>
      <Warning>Admins can use sudo in it, and the Root shell button starts root's shell. Allow only accounts you would give SSH to.</Warning>
      <GuideHeading>See who is in a shell</GuideHeading>
      <Command text="loginctl list-sessions" />
    </HelpGuide>
  );
}
