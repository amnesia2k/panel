import { Link } from "@tanstack/react-router";
import { ArrowLeft, FolderTree, GitCompare, Save, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineError } from "@/components/ui/inline-error";
import { ErrorState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { readFile } from "@/features/files/files-api";
import type { FileEntry } from "@/features/files/files-contracts";
import { useFolder } from "@/features/files/files-hooks";
import { cn } from "@/lib/cn";
import { gitHead } from "../editor-api";
import { useCreateEntry, useDeleteEntry, useGitStatus, useRenameEntry, useSaveFile } from "../editor-hooks";
import { editorConfigFolders, settingsFor as resolveSettings, type EditorConfigFile, type EditorSettings } from "../editorconfig";
import { changeIndex, parentOf } from "../git-marks";
import { languageFor } from "../languages";
import { isDirty, tabsReducer } from "../open-files";
import { prefersPlainEditor, savePlainEditor } from "../phone";
import { canFormat } from "../prettier-format";
import { editorConfigAt, formatWithPrettier, prettierSetup, projectCompilerOptions, type PrettierSetup } from "../project-settings";
import { CodeEditor, type EditorHandle } from "./code-editor";
import { DiffDialog } from "./diff-dialog";
import { EditorGuide } from "./editor-guide";
import { FileTree } from "./file-tree";
import { GitBanner } from "./git-banner";
import { LspStatus, type LspStates } from "./lsp-status";
import { NameDialog } from "./name-dialog";
import { PlainEditor } from "./plain-editor";

/** The largest file the editor saves (the helper's limit). */
const MAX_FILE_BYTES = 1024 * 1024;
const FORMAT_ON_SAVE_KEY = "panel.editor.formatOnSave";

type Pending =
  | { kind: "create"; folder: string; type: "file" | "dir" }
  | { kind: "rename"; path: string }
  | { kind: "delete"; path: string; type: FileEntry["kind"] }
  | { kind: "close"; path: string };

interface Diff {
  path: string;
  against: "head" | "server";
  original: string;
}

function readFormatOnSave(): boolean {
  try {
    return localStorage.getItem(FORMAT_ON_SAVE_KEY) === "1";
  } catch {
    return false;
  }
}

/** Applies .editorconfig's save-time rules: trailing spaces and the last newline. */
function applySaveRules(text: string, settings: EditorSettings): string {
  let out = text;
  if (settings.trimTrailingWhitespace) out = out.replace(/[ \t]+$/gm, "");
  if (settings.insertFinalNewline && out !== "" && !out.endsWith("\n")) out += settings.endOfLine === "crlf" ? "\r\n" : "\n";
  return out;
}

/**
 * The code editor: a folder tree beside tabs of open files. Every change
 * goes through the helper as the folder's owner; a save over a file that
 * changed since it was opened is refused, and the previous version is
 * kept as a root-only backup.
 */
export function EditorPage({ dir, file }: { dir: string; file?: string }) {
  const name = dir.split("/").filter(Boolean).pop() ?? dir;
  const back = (
    <Link to="/files" search={{ dir, path: file ? parentOf(file) : "" }} className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
      <ArrowLeft aria-hidden className="h-4 w-4" />
      Files
    </Link>
  );
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        eyebrow={back}
        title={`Editing ${name}`}
        description={<span className="font-mono">{dir}</span>}
        help={<EditorGuide />}
      />
      {dir === "" ? <ErrorState message="Pick an app's folder from Files first." /> : <Workspace dir={dir} initial={file} />}
    </div>
  );
}

function Workspace({ dir, initial }: { dir: string; initial?: string }) {
  const [tabs, dispatch] = useReducer(tabsReducer, { files: [] });
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [pending, setPending] = useState<Pending>();
  const [diff, setDiff] = useState<Diff>();
  const [plain, setPlain] = useState(prefersPlainEditor);
  const [treeOpen, setTreeOpen] = useState(false);
  const [formatOnSave, setFormatOnSave] = useState(readFormatOnSave);
  const [compilerOptions, setCompilerOptions] = useState<Record<string, unknown>>({});
  const [configs, setConfigs] = useState<Map<string, EditorConfigFile | null>>(new Map());
  const [lspStates, setLspStates] = useState<LspStates>({});
  const [lspGeneration, setLspGeneration] = useState(0);
  const prettier = useRef<Promise<PrettierSetup>>(undefined);
  const handle = useRef<EditorHandle>(undefined);
  const password = useWithPassword(setError);
  const git = useGitStatus(dir);
  const root = useFolder(dir, "");
  const save = useSaveFile(dir);
  const create = useCreateEntry(dir);
  const rename = useRenameEntry(dir);
  const remove = useDeleteEntry(dir);

  const activeFile = tabs.files.find((f) => f.path === tabs.active);
  const dirty = useMemo(() => new Set(tabs.files.filter(isDirty).map((f) => f.path)), [tabs.files]);
  const changes = useMemo(() => changeIndex(git.data), [git.data]);

  useEffect(() => {
    void projectCompilerOptions(dir).then(setCompilerOptions);
  }, [dir]);

  // Leaving with unsaved work: the browser asks first.
  useEffect(() => {
    if (dirty.size === 0) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty.size]);

  const loadEditorConfigs = useCallback(
    async (path: string) => {
      const folders = editorConfigFolders(path).filter((f) => !configs.has(f));
      if (folders.length === 0) return;
      const found = await Promise.all(folders.map(async (f) => [f, await editorConfigAt(dir, f)] as const));
      setConfigs((current) => new Map([...current, ...found]));
    },
    [configs, dir],
  );

  const settingsFor = useCallback(
    (path: string) =>
      resolveSettings(
        path,
        editorConfigFolders(path).flatMap((folder) => {
          const config = configs.get(folder);
          return config ? [{ folder, config }] : [];
        }),
      ),
    [configs],
  );

  const open = useCallback(
    async (path: string) => {
      setError(undefined);
      if (tabs.files.some((f) => f.path === path)) {
        dispatch({ type: "focus", path });
        setTreeOpen(false);
        return;
      }
      await password.run(async () => {
        const content = await readFile(dir, path);
        if (content.folder) return;
        if (content.binary) throw new Error(`${path} is a binary file (an image, archive or program), so it can't be edited as text.`);
        if (content.sha256 === undefined) {
          throw new Error(`${path} is over 1 MB or isn't UTF-8 text, so the editor won't open it: saving would cut it. Edit it over SSH.`);
        }
        await loadEditorConfigs(path);
        dispatch({ type: "open", file: { path, saved: content.content, draft: content.content, base: content.sha256 } });
        setTreeOpen(false);
      });
    },
    [dir, loadEditorConfigs, password, tabs.files],
  );

  // The file named in the address opens once.
  const openedInitial = useRef(false);
  useEffect(() => {
    if (initial && !openedInitial.current) {
      openedInitial.current = true;
      void open(initial);
    }
  }, [initial, open]);

  const onChange = useCallback((path: string, draft: string) => dispatch({ type: "edit", path, draft }), []);

  const formatText = async (path: string, text: string): Promise<string> => {
    prettier.current ??= prettierSetup(dir, root.data?.entries.map((e) => e.name) ?? []);
    const setup = await prettier.current;
    setNote(`Formatted with ${setup.source}.`);
    return formatWithPrettier(text, languageFor(path), path, setup.options);
  };

  const formatActive = async () => {
    if (!activeFile) return;
    setError(undefined);
    try {
      const formatted = await formatText(activeFile.path, activeFile.draft);
      if (formatted === activeFile.draft) return;
      if (handle.current && !plain) handle.current.replaceActive(formatted);
      else dispatch({ type: "edit", path: activeFile.path, draft: formatted });
    } catch (e: unknown) {
      setError(`Prettier couldn't format it: ${e instanceof Error ? e.message.split("\n")[0] : "unknown error"}`);
    }
  };

  const saveActive = async () => {
    const target = tabs.files.find((f) => f.path === tabs.active);
    if (!target) return;
    setError(undefined);
    setNote(undefined);
    let content = target.draft;
    if (formatOnSave && canFormat(languageFor(target.path))) {
      try {
        content = await formatText(target.path, content);
      } catch {
        // A file Prettier can't parse is saved as written.
      }
    }
    content = applySaveRules(content, settingsFor(target.path));
    if (new TextEncoder().encode(content).length > MAX_FILE_BYTES) {
      setError("The file is over 1 MB; the panel won't save it.");
      return;
    }
    if (content !== target.draft) {
      if (handle.current && !plain) handle.current.replaceActive(content);
      else dispatch({ type: "edit", path: target.path, draft: content });
    }
    await password.run(async () => {
      const result = await save.mutateAsync({ dir, path: target.path, fileContent: content, baseSha256: target.base });
      dispatch({ type: "saved", path: target.path, content, base: result.sha256 });
      setDiff(undefined);
      setNote(result.backup ? `Saved ${target.path}. The previous version is kept on the server in ${result.backup}.` : `Saved ${target.path}.`);
    });
  };
  // Ctrl+S anywhere on the page saves instead of opening the browser's dialog.
  const saveRef = useRef(saveActive);
  useEffect(() => {
    saveRef.current = saveActive;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const review = async () => {
    if (!activeFile) return;
    setError(undefined);
    if (!git.data?.repo) {
      setDiff({ path: activeFile.path, against: "server", original: activeFile.saved });
      return;
    }
    await password.run(async () => {
      const head = await gitHead(dir, activeFile.path);
      setDiff({ path: activeFile.path, against: "head", original: head.exists ? head.content : "" });
    });
  };

  const closeTab = (path: string) => {
    const target = tabs.files.find((f) => f.path === path);
    if (target && isDirty(target)) setPending({ kind: "close", path });
    else dispatch({ type: "close", path });
  };

  const runPending = async (value?: string) => {
    const action = pending;
    if (!action) return;
    setError(undefined);
    setNote(undefined);
    await password.run(async () => {
      if (action.kind === "create" && value) {
        const path = action.folder === "" ? value : `${action.folder}/${value}`;
        await create.mutateAsync({ dir, path, kind: action.type });
        setPending(undefined);
        if (action.type === "file") await open(path);
      } else if (action.kind === "rename" && value) {
        const to = parentOf(action.path) === "" ? value : `${parentOf(action.path)}/${value}`;
        await rename.mutateAsync({ dir, from: action.path, to });
        dispatch({ type: "renamed", from: action.path, to });
        setPending(undefined);
      } else if (action.kind === "delete") {
        const result = await remove.mutateAsync({ dir, path: action.path });
        dispatch({ type: "removed", path: action.path });
        setPending(undefined);
        setNote(result.backup ? `Deleted ${action.path}. A copy is kept on the server in ${result.backup}.` : `Deleted ${action.path}.`);
      }
    });
  };

  const switchEditor = () => {
    savePlainEditor(!plain);
    setPlain(!plain);
  };
  const toggleFormatOnSave = () => {
    const next = !formatOnSave;
    setFormatOnSave(next);
    try {
      localStorage.setItem(FORMAT_ON_SAVE_KEY, next ? "1" : "0");
    } catch {
      // The choice holds for this visit.
    }
  };

  const tree = (
    <FileTree
      dir={dir}
      active={tabs.active}
      dirty={dirty}
      changes={changes}
      actions={{
        open: (path) => void open(path),
        create: (folder, type) => setPending({ kind: "create", folder, type }),
        rename: (path) => setPending({ kind: "rename", path }),
        remove: (path, type) => setPending({ kind: "delete", path, type }),
      }}
    />
  );

  return (
    <>
      <GitBanner status={git.data} />
      <div className="flex h-[calc(100dvh-13rem)] min-h-[26rem] overflow-hidden rounded-lg border border-border bg-surface">
        <aside className="hidden w-64 shrink-0 border-r border-border md:flex md:flex-col">{tree}</aside>
        {treeOpen ? (
          <div className="fixed inset-0 z-40 flex md:hidden">
            <aside className="flex w-[80vw] max-w-xs flex-col border-r border-border bg-surface shadow-2xl">{tree}</aside>
            <button type="button" aria-label="Close the folder tree" className="flex-1 bg-black/50" onClick={() => setTreeOpen(false)} />
          </div>
        ) : null}
        <section className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-background/40" role="tablist" aria-label="Open files">
            <button type="button" className="grid h-9 w-9 shrink-0 place-items-center md:hidden" aria-label="Show the folder tree" onClick={() => setTreeOpen(true)}>
              <FolderTree className="h-4 w-4" />
            </button>
            {tabs.files.map((f) => (
              <div
                key={f.path}
                role="tab"
                aria-selected={f.path === tabs.active}
                className={cn(
                  "flex shrink-0 items-center border-r border-border text-sm",
                  f.path === tabs.active ? "bg-surface font-medium" : "text-muted-foreground hover:bg-muted",
                )}
              >
                <button type="button" className="py-2 pr-1 pl-3" title={f.path} onClick={() => dispatch({ type: "focus", path: f.path })}>
                  {f.path.split("/").pop()}
                  {isDirty(f) ? <span aria-label="not saved"> ●</span> : null}
                </button>
                <button type="button" aria-label={`Close ${f.path}`} className="mr-1 grid h-6 w-6 place-items-center rounded hover:bg-muted" onClick={() => closeTab(f.path)}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1.5">
            <Button size="sm" onClick={() => void saveActive()} disabled={!activeFile || save.isPending}>
              <Save aria-hidden className="h-4 w-4" />
              {save.isPending ? "Saving…" : "Save"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void review()} disabled={!activeFile}>
              <GitCompare aria-hidden className="h-4 w-4" />
              {git.data?.repo ? "Changes since commit" : "Review changes"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void formatActive()} disabled={!activeFile || !canFormat(languageFor(activeFile.path))}>
              <Sparkles aria-hidden className="h-4 w-4" />
              Format
            </Button>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={formatOnSave} onChange={toggleFormatOnSave} />
              Format on save
            </label>
            <span className="ml-auto truncate font-mono text-xs text-muted-foreground" title={activeFile?.path}>
              {activeFile?.path}
            </span>
            {plain ? null : <LspStatus states={lspStates} onRestart={() => setLspGeneration((g) => g + 1)} />}
            <Button size="sm" variant="ghost" onClick={switchEditor} title="Monaco is hard to use by touch; the plain editor works on any phone.">
              {plain ? "Full editor" : "Plain editor"}
            </Button>
          </div>
          {error ? <InlineError className="mx-2 mt-2">{error}</InlineError> : null}
          {note ? <p className="mx-2 mt-2 text-xs text-muted-foreground">{note}</p> : null}
          <div className="min-h-0 flex-1">
            {plain ? (
              <PlainEditor file={activeFile} onChange={onChange} />
            ) : (
              <CodeEditor
                dir={dir}
                files={tabs.files}
                active={tabs.active}
                settingsFor={settingsFor}
                compilerOptions={compilerOptions}
                onChange={onChange}
                onSave={() => void saveRef.current()}
                onReady={(h) => {
                  handle.current = h;
                }}
                lspGeneration={lspGeneration}
                onLspState={(server, state) => setLspStates((current) => ({ ...current, [server]: state }))}
                onOpenFile={(path) => void open(path)}
              />
            )}
          </div>
        </section>
      </div>

      {pending?.kind === "create" ? (
        <NameDialog
          title={pending.type === "file" ? "New file" : "New folder"}
          where={pending.folder === "" ? "in the app's folder" : `in ${pending.folder}`}
          confirmLabel="Create"
          busy={create.isPending}
          onConfirm={(value) => void runPending(value)}
          onCancel={() => setPending(undefined)}
        />
      ) : null}
      {pending?.kind === "rename" ? (
        <NameDialog
          title={`Rename ${pending.path.split("/").pop()}`}
          where={parentOf(pending.path) === "" ? "in the app's folder" : `in ${parentOf(pending.path)}`}
          initial={pending.path.split("/").pop()}
          confirmLabel="Rename"
          busy={rename.isPending}
          onConfirm={(value) => void runPending(value)}
          onCancel={() => setPending(undefined)}
        />
      ) : null}
      {pending?.kind === "delete" ? (
        <ConfirmDialog
          destructive
          title={`Delete ${pending.path}?`}
          confirmLabel="Delete"
          onConfirm={() => void runPending()}
          onCancel={() => setPending(undefined)}
        >
          {pending.type === "dir"
            ? "Only an empty folder can be deleted here. Delete what's inside it first."
            : "A copy is kept on the server (root-only, the last 10 per file), so it can be brought back over SSH. The app may stop working if it needs this file."}
        </ConfirmDialog>
      ) : null}
      {pending?.kind === "close" ? (
        <ConfirmDialog
          destructive
          title={`Close ${pending.path} without saving?`}
          confirmLabel="Close without saving"
          onConfirm={() => {
            dispatch({ type: "close", path: pending.path });
            setPending(undefined);
          }}
          onCancel={() => setPending(undefined)}
        >
          Your changes to this file haven't been saved and will be lost.
        </ConfirmDialog>
      ) : null}
      {diff && activeFile ? (
        <DiffDialog
          path={diff.path}
          against={diff.against}
          original={diff.original}
          modified={activeFile.draft}
          onClose={() => setDiff(undefined)}
          onSave={isDirty(activeFile) ? () => void saveActive() : undefined}
        />
      ) : null}
      <ReauthDialog
        open={password.asking}
        action="open or change a file that may hold secrets, or delete a file"
        onCancel={password.cancel}
        onConfirmed={() => void password.retry()}
      />
    </>
  );
}
