import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { SelectField } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import type { ToolConfigRef } from "../tools-api";
import type { Tool, ToolConfig } from "../tools-contracts";
import { byteLength, homePath, MAX_CONFIG_BYTES, newConfigPath } from "../tools-format";
import { useSaveToolConfig, useToolConfig, useTools } from "../tools-hooks";
import { ToolConfigGuide } from "./tools-guide";

/**
 * A tool's config files for one account (the logged-in one unless an admin
 * types another), opened and saved as that account. Saving keeps the old
 * version as a backup and is refused if the file changed since it opened.
 */
export function ToolConfigPage({ toolId }: { toolId: string }) {
  const tools = useTools();
  const session = useSession();
  const tool = tools.data?.find((t) => t.id === toolId);
  const back = (
    <Link to="/tools/$toolId" params={{ toolId }} className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      {tool?.name ?? "Tools"}
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        eyebrow={back}
        title={`${tool?.name ?? toolId} config files`}
        description="Edit the files the tool reads from an account's home folder, exactly as you would over SSH."
        help={tool ? <ToolConfigGuide tool={tool} /> : undefined}
      />
      {tools.isPending || session.isPending ? <LoadingState /> : null}
      {tools.isError ? <ErrorState message={tools.error.message} /> : null}
      {tools.data && (!tool || !tool.config) ? <ErrorState message={`Panel has no config file to open for ${toolId}.`} /> : null}
      {tool?.config && session.data ? <ConfigWorkspace tool={tool} me={session.data.user} /> : null}
    </div>
  );
}

function ConfigWorkspace({ tool, me }: { tool: Tool; me: string }) {
  const [account, setAccount] = useState(me);
  const [ref, setRef] = useState<ToolConfigRef>({ tool: tool.id, user: me });
  const config = useToolConfig(ref);
  const openAccount = () => {
    const user = account.trim();
    if (user) setRef({ tool: tool.id, user });
  };

  return (
    <>
      <Panel>
        <PanelHeader title="Whose files" />
        <PanelBody>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              openAccount();
            }}
          >
            <div className="min-w-56 flex-1">
              <TextField
                label="Account"
                value={account}
                onChange={(event) => setAccount(event.target.value)}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                hint="Yours by default. Root and system accounts can't be opened here."
              />
            </div>
            <Button type="submit" variant="outline" disabled={account.trim() === ref.user}>
              Open
            </Button>
          </form>
        </PanelBody>
      </Panel>
      {config.isPending ? <LoadingState /> : null}
      {config.isError ? <ErrorState message={config.error.message} /> : null}
      {config.data ? (
        // Keyed by the version opened: a new file or a fresh read starts a
        // fresh draft instead of mixing it into the old one.
        <ConfigEditor
          key={`${config.data.user}:${config.data.path}:${config.data.sha256}`}
          tool={tool}
          config={config.data}
          onOpen={(path) => setRef({ tool: tool.id, user: config.data.user, path })}
          onReload={() => void config.refetch()}
        />
      ) : null}
    </>
  );
}

function ConfigEditor({
  tool,
  config,
  onOpen,
  onReload,
}: {
  tool: Tool;
  config: ToolConfig;
  onOpen: (path: string) => void;
  onReload: () => void;
}) {
  const save = useSaveToolConfig();
  const [draft, setDraft] = useState(config.content);
  const [base, setBase] = useState(config.sha256);
  const [saved, setSaved] = useState(config.content);
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const [newName, setNewName] = useState("");
  const [newError, setNewError] = useState<string>();
  const password = useWithPassword(setError);

  const dirty = draft !== saved;
  const tooBig = byteLength(draft) > MAX_CONFIG_BYTES;
  const isNew = base === "missing";
  const stale = error?.includes("changed since you opened it") ?? false;

  const choose = (path: string) => {
    if (path === config.path) return;
    if (dirty && !window.confirm("You have changes that aren't saved. Open another file and drop them?")) return;
    onOpen(path);
  };

  const store = async () => {
    setError(undefined);
    setNote(undefined);
    await password.run(async () => {
      const result = await save.mutateAsync({ tool: tool.id, user: config.user, path: config.path, configFile: draft, baseSha256: base });
      const written = draft !== "" && !draft.endsWith("\n") ? `${draft}\n` : draft;
      setDraft(written);
      setSaved(written);
      setBase(result.sha256);
      setNote(result.backup ? `Saved. The previous version is kept on the server in ${result.backup}.` : "Saved.");
    });
  };

  const addFile = () => {
    const made = newConfigPath(config.folder, newName, config.extensions);
    setNewError(made.error);
    if (made.path) {
      setNewName("");
      choose(made.path);
    }
  };

  const fileOptions = config.files.some((f) => f.path === config.path)
    ? config.files
    : [...config.files, { path: config.path, exists: false }];

  return (
    <Panel>
      <PanelHeader title="File" />
      <PanelBody className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Open"
            value={config.path}
            onChange={choose}
            mono
            options={fileOptions.map((f) => ({
              value: f.path,
              label: homePath(f.path),
              detail: f.exists ? undefined : "doesn't exist yet: saving creates it",
            }))}
          />
          {config.folder ? (
            <form
              className="flex items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                addFile();
              }}
            >
              <div className="flex-1">
                <TextField
                  label={`New file in ${homePath(config.folder)}`}
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder={`lua/plugins/example${config.extensions[0] ?? ""}`}
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  error={newError}
                />
              </div>
              <Button type="submit" variant="outline">
                Add
              </Button>
            </form>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          <span className="font-mono text-foreground">{config.home}/{config.path}</span>
          {isNew ? " doesn't exist yet. Saving creates it." : null}
          {dirty ? <span className="ml-2 text-amber-strong">Not saved</span> : null}
        </p>
        <textarea
          aria-label={homePath(config.path)}
          rows={24}
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect="off"
          wrap="off"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setNote(undefined);
          }}
          className="min-h-80 w-full resize-y rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs leading-5"
        />
        {tooBig ? <p className="text-sm text-danger">The file is over 256 KB; the panel won&apos;t save it.</p> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => void store()} isPending={save.isPending} pendingLabel="Saving…" disabled={!dirty || tooBig}>
            Save
          </Button>
          <Button variant="ghost" onClick={() => setDraft(saved)} disabled={!dirty}>
            Discard changes
          </Button>
          {note ? <p className="text-sm text-signal-strong">{note}</p> : null}
        </div>
        {error ? (
          <InlineError>
            {error}
            {stale ? (
              <>
                {" "}
                <button type="button" className="underline" onClick={onReload}>
                  Open the current version
                </button>{" "}
                (your changes here are dropped; copy them first if you need them).
              </>
            ) : null}
          </InlineError>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Saved as {config.user}, so the file stays theirs. The last 10 versions are kept as backups on the server.
        </p>
      </PanelBody>
      <ReauthDialog open={password.asking} action="save this file" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </Panel>
  );
}
