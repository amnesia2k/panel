import { Link } from "@tanstack/react-router";
import { ArrowLeft, Save } from "lucide-react";
import { useState } from "react";
import { Command, GuideHeading, HelpGuide, Note } from "@/components/help/help-guide";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { TextEditor } from "@/features/editor/components/text-editor";
import { languageFor } from "@/features/editor/languages";
import { explorerApi, type Mode } from "../explorer-api";
import type { SaveResult } from "../explorer-contracts";
import { useContent, useInfo, useRootStatus } from "../explorer-hooks";
import { baseName, parentOf } from "../paths";
import { terminal } from "../terminal";
import { DeniedNote } from "./denied-note";
import { RootBar } from "./root-bar";
import { TerminalHint } from "./terminal-hint";

/** The file explorer's editor: one file anywhere on the server, saved as the account in use. */
export function ExplorerEditorPage({ path }: { path: string }) {
  const root = useRootStatus();
  const mode: Mode = root.data?.on ? "root" : "self";
  const info = useInfo(path, mode);
  const content = useContent(path, mode);
  const [text, setText] = useState<string>();
  const [base, setBase] = useState<string>();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<SaveResult>();
  const [pending, setPending] = useState(false);
  const password = useWithPassword(setError);

  // The file as opened is what the editor starts from and saves over.
  if (content.data && text === undefined) {
    setText(content.data.content);
    setBase(content.data.sha256);
  }

  const i = info.data;
  const protectedReason = i?.protected ?? "";
  const dirty = text !== undefined && text !== content.data?.content;
  const canSave = base !== undefined && (protectedReason === "" || typed === baseName(path));

  const save = () =>
    password.run(async () => {
      if (text === undefined || base === undefined) return;
      setError(undefined);
      setPending(true);
      try {
        const result = await explorerApi.save({ path, mode, fileContent: text, baseSha256: base, confirm: typed });
        setSaved(result);
        setBase(result.sha256);
      } finally {
        setPending(false);
      }
    });

  let body;
  if (content.isPending || info.isPending) body = <LoadingState label="Opening…" />;
  else if (content.isError) body = <ErrorState message={content.error.message} />;
  else if (content.data.denied) body = <DeniedNote denied={content.data.denied} canRoot />;
  else if (content.data.binary || content.data.image) body = <ErrorState message="This isn't a text file, so it can't be edited here." />;
  else if (content.data.truncated || base === undefined) body = <ErrorState message="This file is over 1 MB (or not UTF-8 text), too big for the editor. Use nano or vim over SSH." />;
  else
    body = (
      <TextEditor label={path} value={text ?? ""} language={languageFor(path)} onChange={(v) => setText(v)} height="60vh" />
    );

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader
        eyebrow={
          <Link to="/files" search={{ path: parentOf(path) }} className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden className="h-4 w-4" />
            {parentOf(path)}
          </Link>
        }
        title={<span className="font-mono text-xl break-all">{path}</span>}
        description={i ? `Saves as ${i.writeAs || (mode === "root" ? "root" : "your account")}${i.check ? `, then runs ${i.check}: a change that breaks it is put back` : ""}. The old version is kept as a backup.` : undefined}
        help={
          <HelpGuide title="Need help? Editing a server file">
            <p>
              Edit and press <strong>Save</strong>. A file that changed since you opened it isn&apos;t overwritten: reload and apply your change again.
              Nginx and SSH settings are tested before the save is kept.
            </p>
            <GuideHeading>Getting the old version back</GuideHeading>
            <p>Every save keeps the previous version, root-only, the last 10 per file:</p>
            <Command text="sudo ls -la /var/lib/panel/file-backups/explorer/" />
            <Note>Copy the one you want over the file, then test and reload the service (for Nginx: <code>sudo nginx -t &amp;&amp; sudo systemctl reload nginx</code>).</Note>
          </HelpGuide>
        }
        actions={
          <Button onClick={() => void save()} disabled={!canSave || !dirty} isPending={pending} pendingLabel="Saving…">
            <Save aria-hidden className="h-4 w-4" />
            Save
          </Button>
        }
      />
      {root.data?.on ? <RootBar secondsLeft={root.data.secondsLeft} always={root.data.always} pending={false} onOff={() => void explorerApi.rootOff().then(() => root.refetch())} /> : null}
      {protectedReason ? (
        <div className="flex flex-col gap-2 rounded-md border border-amber bg-amber-soft p-3 text-sm">
          <p>
            <strong>Protected:</strong> {protectedReason}. The recipes in Server setup are the safe way to change it.
          </p>
          <TextField label={`Type ${baseName(path)} to allow saving`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm whitespace-pre-wrap text-danger">
          {error}
        </p>
      ) : null}
      {saved ? (
        <div role="status" className="flex flex-col gap-1 rounded-md border border-border bg-surface p-3 text-sm">
          <p>Saved.{saved.backup ? ` The old version is at ${saved.backup}.` : ""}</p>
          {saved.check ? (
            <pre className="overflow-auto font-mono text-xs whitespace-pre-wrap text-muted-foreground">
              {saved.check}: {saved.checkOutput || "ok"}
            </pre>
          ) : null}
        </div>
      ) : null}
      {body}
      <TerminalHint command={terminal.edit(path, mode === "root")} />
      <ReauthDialog open={password.asking} action="save a file that may hold secrets" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </div>
  );
}
