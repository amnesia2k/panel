import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { saveAllowlist } from "../security-api";
import { parseAllowlist } from "../security-format";
import { useAllowlist, useRefreshSecurity } from "../security-hooks";
import { AllowlistGuide } from "./security-guides";

/** Settings › Access (admins): the IP allowlist. */
export function AllowlistPanel() {
  const allowlist = useAllowlist(true);
  const refresh = useRefreshSecurity();
  const id = useId();
  const [text, setText] = useState<string>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [saving, setSaving] = useState(false);
  const password = useWithPassword(setError);

  // Until the first edit the editor shows the saved list.
  const value = text ?? allowlist.data?.entries.join("\n") ?? "";
  const yourIp = allowlist.data?.yourIp ?? "";
  const entries = parseAllowlist(value);

  const save = async () => {
    setError(undefined);
    setDone(undefined);
    setSaving(true);
    await password.run(async () => {
      const saved = await saveAllowlist(entries);
      setText(saved.entries.join("\n"));
      setDone(saved.entries.length === 0 ? "Saved. Every address may reach the panel." : `Saved. Only ${saved.entries.length} address${saved.entries.length === 1 ? "" : "es or ranges"} may reach the panel.`);
      void refresh();
    });
    setSaving(false);
  };

  return (
    <Panel>
      <PanelHeader title="Access" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {allowlist.isPending ? <LoadingState /> : null}
        {allowlist.isError ? <InlineError>{allowlist.error.message}</InlineError> : null}
        {allowlist.data ? (
          <>
            <p className="text-muted-foreground">
              You're connecting from <span className="font-mono text-foreground">{yourIp}</span>.{" "}
              {allowlist.data.entries.length === 0 ? "Every address may reach the panel now." : null}
            </p>
            <label htmlFor={id} className="font-medium">
              Addresses allowed, one per line (empty: everyone)
            </label>
            <textarea
              id={id}
              rows={5}
              spellCheck={false}
              className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-sm"
              placeholder={"203.0.113.7\n10.0.0.0/8"}
              value={value}
              onChange={(e) => setText(e.target.value)}
            />
            {error ? <InlineError>{error}</InlineError> : null}
            {done ? (
              <p role="status" className="text-signal-strong">
                {done}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void save()} isPending={saving} pendingLabel="Saving…">
                Save
              </Button>
              <Button
                variant="outline"
                disabled={yourIp === "" || entries.includes(yourIp)}
                onClick={() => setText(entries.concat(yourIp).join("\n"))}
              >
                Add my address
              </Button>
            </div>
          </>
        ) : null}
        <AllowlistGuide />
      </PanelBody>
      <ReauthDialog open={password.asking} action="change who can reach the panel" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
