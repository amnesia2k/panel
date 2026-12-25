import type * as Monaco from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import type { EditorSettings } from "../editorconfig";
import type { LspServer } from "../lsp/lsp-api";
import type { LspState } from "../lsp/lsp-client";
import { languageFor } from "../languages";
import type { OpenFile } from "../open-files";

type MonacoModule = typeof import("../monaco-setup");

/** What the page can ask of the editor. */
export interface EditorHandle {
  /** Replaces the shown file's text as one undoable edit (Format uses it). */
  replaceActive: (text: string) => void;
  focus: () => void;
}

interface CodeEditorProps {
  dir: string;
  files: OpenFile[];
  active?: string;
  settingsFor: (path: string) => EditorSettings;
  compilerOptions: Record<string, unknown>;
  onChange: (path: string, draft: string) => void;
  onSave: () => void;
  onReady: (handle: EditorHandle) => void;
  /** Bumped to start the language servers again (after one stopped). */
  lspGeneration: number;
  onLspState: (server: LspServer, state: LspState) => void;
  /** Go to definition in another file of the folder opens it. */
  onOpenFile: (path: string) => void;
}

/**
 * Monaco, one editor with one model per open tab, so each tab keeps its
 * own undo history, cursor and scroll. Models are named file:///<folder>/<path>
 * so the TypeScript checker resolves imports between open files.
 */
export function CodeEditor({ dir, files, active, settingsFor, compilerOptions, onChange, onSave, onReady, lspGeneration, onLspState, onOpenFile }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<MonacoModule>();
  const [failed, setFailed] = useState<string>();
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor>(undefined);
  const models = useRef(new Map<string, Monaco.editor.ITextModel>());
  const viewStates = useRef(new Map<string, Monaco.editor.ICodeEditorViewState | null>());
  const shown = useRef<string>(undefined);
  // Latest callbacks, read from Monaco's listeners without re-creating them.
  const latest = useRef({ onChange, onSave, onLspState, onOpenFile });
  useEffect(() => {
    latest.current = { onChange, onSave, onLspState, onOpenFile };
  });

  useEffect(() => {
    let cancelled = false;
    import("../monaco-setup")
      .then((m) => {
        if (!cancelled) setLoaded(m);
      })
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : "The editor didn't load."));
    return () => {
      cancelled = true;
    };
  }, []);

  // Create the editor once Monaco is here.
  useEffect(() => {
    if (!loaded || !host.current) return;
    const { monaco, themeName } = loaded;
    const instance = monaco.editor.create(host.current, {
      model: null,
      theme: themeName(),
      automaticLayout: true,
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      renderWhitespace: "selection",
      // The panel's CSP has no 'unsafe-eval'; nothing here needs it.
      fixedOverflowWidgets: true,
    });
    editor.current = instance;
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => latest.current.onSave());
    // Follow the panel's light/dark switch.
    const observer = new MutationObserver(() => monaco.editor.setTheme(themeName()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    onReady({
      replaceActive: (text) => {
        const model = instance.getModel();
        if (!model) return;
        instance.pushUndoStop();
        instance.executeEdits("format", [{ range: model.getFullModelRange(), text }]);
        instance.pushUndoStop();
      },
      focus: () => instance.focus(),
    });
    const owned = models.current;
    return () => {
      observer.disconnect();
      instance.dispose();
      for (const model of owned.values()) model.dispose();
      owned.clear();
      editor.current = undefined;
    };
    // onReady is called once per editor; the page keeps the handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // One model per open file; closed files' models are dropped.
  useEffect(() => {
    if (!loaded) return;
    const { monaco } = loaded;
    const open = new Set(files.map((f) => f.path));
    for (const [path, model] of models.current) {
      if (!open.has(path)) {
        model.dispose();
        models.current.delete(path);
        viewStates.current.delete(path);
        if (shown.current === path) shown.current = undefined;
      }
    }
    for (const file of files) {
      if (models.current.has(file.path)) continue;
      const uri = monaco.Uri.file(`${dir}/${file.path}`);
      // A model can outlive its tab in Monaco's registry (a failed dispose,
      // a diff view); reuse it rather than fail on a duplicate URI.
      const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(file.draft, languageFor(file.path), uri);
      if (model.getValue() !== file.draft) model.setValue(file.draft);
      model.onDidChangeContent(() => latest.current.onChange(file.path, model.getValue()));
      models.current.set(file.path, model);
    }
  }, [loaded, files, dir]);

  // Show the active tab, with its settings and where it was scrolled to.
  useEffect(() => {
    const instance = editor.current;
    if (!loaded || !instance) return;
    if (shown.current && shown.current !== active) viewStates.current.set(shown.current, instance.saveViewState());
    const model = active ? models.current.get(active) : undefined;
    if (!model || !active) {
      instance.setModel(null);
      shown.current = undefined;
      return;
    }
    if (shown.current === active) return;
    instance.setModel(model);
    const settings = settingsFor(active);
    model.updateOptions({
      ...(settings.tabSize ? { tabSize: settings.tabSize, indentSize: settings.tabSize } : {}),
      ...(settings.insertSpaces !== undefined ? { insertSpaces: settings.insertSpaces } : {}),
    });
    if (settings.endOfLine) {
      model.pushEOL(settings.endOfLine === "crlf" ? loaded.monaco.editor.EndOfLineSequence.CRLF : loaded.monaco.editor.EndOfLineSequence.LF);
    }
    const state = viewStates.current.get(active);
    if (state) instance.restoreViewState(state);
    shown.current = active;
    instance.focus();
  }, [loaded, active, files, settingsFor]);

  useEffect(() => {
    loaded?.setCompilerOptions(compilerOptions);
  }, [loaded, compilerOptions]);

  // The project's own TypeScript and ESLint, run by the helper as the
  // folder's owner. Loaded on its own, after Monaco, so the editor never
  // waits for it; off with a reason when the folder can't have one.
  useEffect(() => {
    if (!loaded) return;
    let servers: { dispose: () => void } | undefined;
    let cancelled = false;
    import("../lsp/lsp-monaco")
      .then((m) => {
        if (cancelled) return;
        servers = m.startLanguageServers(
          loaded.monaco,
          dir,
          (server, state) => latest.current.onLspState(server, state),
          (path) => latest.current.onOpenFile(path),
        );
      })
      .catch(() => {
        latest.current.onLspState("typescript", { status: "off", reason: "The language server code didn't load. Reload the page to try again." });
        latest.current.onLspState("eslint", { status: "off", reason: "The language server code didn't load. Reload the page to try again." });
      });
    return () => {
      cancelled = true;
      servers?.dispose();
    };
  }, [loaded, dir, lspGeneration]);

  if (failed) return <ErrorState message={`The editor didn't load: ${failed}`} />;
  return (
    <div className="relative h-full min-h-0">
      {loaded ? null : (
        <div className="absolute inset-0">
          <LoadingState label="Loading the editor…" />
        </div>
      )}
      <div ref={host} className="h-full w-full" />
      {loaded && !active ? (
        <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-muted-foreground">
          Open a file from the folder tree.
        </p>
      ) : null}
    </div>
  );
}
