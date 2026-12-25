import { InlineError } from "@/components/ui/inline-error";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { getEnv } from "../apps-api";
import type { AppRuntime } from "../apps-contracts";
import { useSaveEnv } from "../apps-hooks";
import { EnvGuide } from "./app-guides";
import { useWithPassword } from "@/features/auth/use-with-password";

/** The helper's limit for a .env file. */
const MAX_ENV_BYTES = 65_536;

/**
 * The app's .env: secrets, so it is only fetched when asked for, after the
 * password, and never kept in the query cache.
 */
export function AppEnvEditor({ name, runtime }: { name: string; runtime: AppRuntime }) {
  const save = useSaveEnv(name);
  const [content, setContent] = useState<string>();
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const password = useWithPassword(setError);
  const [opening, setOpening] = useState(false);

  const open = async () => {
    setError(undefined);
    setOpening(true);
    await password.run(async () => {
      const env = await getEnv(name);
      setContent(env.content);
      setNote(env.fromExample ? "There is no .env yet: this is the repository's .env.example to start from." : env.exists ? undefined : "There is no .env yet.");
    });
    setOpening(false);
  };

  const store = async () => {
    if (content === undefined) return;
    setError(undefined);
    await password.run(async () => {
      await save.mutateAsync(content);
      setNote("Saved. Deploy (or restart) the app so it reads the new values.");
    });
  };

  const tooBig = content !== undefined && new TextEncoder().encode(content).length > MAX_ENV_BYTES;

  return (
    <Panel>
      <PanelHeader title="Environment (.env)" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {content === undefined ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-muted-foreground">Passwords and keys the app reads. Shown after you confirm your password.</p>
            <Button variant="outline" size="sm" onClick={() => void open()} isPending={opening} pendingLabel="Opening…">
              Show and edit
            </Button>
          </div>
        ) : (
          <>
            {note ? <p className="text-muted-foreground">{note}</p> : null}
            <textarea
              aria-label=".env file"
              rows={14}
              spellCheck={false}
              autoCapitalize="none"
              autoComplete="off"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setNote(undefined);
              }}
              className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs"
            />
            {tooBig ? <p className="text-danger">The file is over 64 KB; the panel won't save it.</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void store()} isPending={save.isPending} pendingLabel="Saving…" disabled={tooBig}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setContent(undefined)}>
                Close
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              The previous version is kept as a backup on the server (the last 10).{" "}
              {runtime === "compose" ? "Docker Compose reads it on the next deploy." : "The app reads it on its next deploy or restart."}
            </p>
          </>
        )}
        {error ? (
          <InlineError>
            {error}
          </InlineError>
        ) : null}
        <EnvGuide />
      </PanelBody>
      <ReauthDialog open={password.asking} action="see or change the app's secrets" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
