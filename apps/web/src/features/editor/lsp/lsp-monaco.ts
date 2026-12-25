import type * as Monaco from "monaco-editor";
import type { LspServer } from "./lsp-api";
import { LspClient, type LspState } from "./lsp-client";
import {
  completionKind,
  completionRange,
  documentationOf,
  hoverParts,
  insertTextOf,
  labelOf,
  languageIdFor,
  locationsOf,
  MAX_LSP_DOCUMENT_CHARS,
  pathInFolder,
  serversFor,
  SNIPPET_FORMAT,
  toLspPosition,
  toMarker,
  type HoverContents,
  type LspCompletionItem,
  type LspDiagnostic,
  type LspLocation,
} from "./lsp-convert";

type MonacoApi = typeof Monaco;

/** Typing pauses this long before the server hears about it; a request flushes it first. */
const CHANGE_DEBOUNCE_MS = 150;
const LANGUAGES = ["typescript", "javascript"];

export interface LanguageServers {
  dispose: () => void;
}

interface Doc {
  version: number;
  timer?: ReturnType<typeof setTimeout>;
  listener: Monaco.IDisposable;
}

/**
 * Runs the folder's own TypeScript and ESLint servers for the open models:
 * open, change and close notifications, their diagnostics as markers, and
 * TypeScript's completion, hover and go-to-definition. While the
 * TypeScript server runs, Monaco's own in-browser TypeScript features are
 * switched off so nothing shows twice (and its "packages not loaded"
 * guesses give way to the real answers).
 */
export function startLanguageServers(
  monaco: MonacoApi,
  dir: string,
  onState: (server: LspServer, state: LspState) => void,
  openFile: (path: string) => void,
): LanguageServers {
  const clients = new Map<LspServer, LspClient>();
  const docs = new Map<LspServer, Map<string, Doc>>();
  const disposables: Monaco.IDisposable[] = [];
  let disposed = false;

  const builtIn = [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults];
  const savedModes = builtIn.map((d) => d.modeConfiguration);
  const builtInOff = () => {
    for (const d of builtIn) d.setModeConfiguration({ ...d.modeConfiguration, completionItems: false, hovers: false, definitions: false, diagnostics: false, signatureHelp: false });
  };
  const builtInBack = () => builtIn.forEach((d, i) => d.setModeConfiguration(savedModes[i]!));

  const docPath = (model: Monaco.editor.ITextModel) => pathInFolder(model.uri.toString(), dir);

  const open = (server: LspServer, model: Monaco.editor.ITextModel) => {
    const client = clients.get(server);
    const path = docPath(model);
    if (!client || client.state.status !== "running" || !path || !serversFor(path).includes(server)) return;
    if (model.getValueLength() > MAX_LSP_DOCUMENT_CHARS) return;
    const uri = model.uri.toString();
    const open = docs.get(server)!;
    if (open.has(uri)) return;
    const doc: Doc = {
      version: 1,
      listener: model.onDidChangeContent(() => {
        clearTimeout(doc.timer);
        doc.timer = setTimeout(() => sendChange(server, model, doc), CHANGE_DEBOUNCE_MS);
      }),
    };
    open.set(uri, doc);
    client.notify("textDocument/didOpen", { textDocument: { uri, languageId: languageIdFor(path), version: doc.version, text: model.getValue() } });
  };

  const sendChange = (server: LspServer, model: Monaco.editor.ITextModel, doc: Doc) => {
    clearTimeout(doc.timer);
    doc.timer = undefined;
    if (model.isDisposed()) return;
    doc.version++;
    // The whole text each time: valid for any server, and simple to keep right.
    clients.get(server)?.notify("textDocument/didChange", { textDocument: { uri: model.uri.toString(), version: doc.version }, contentChanges: [{ text: model.getValue() }] });
  };

  const close = (server: LspServer, uri: string) => {
    const doc = docs.get(server)?.get(uri);
    if (!doc) return;
    clearTimeout(doc.timer);
    doc.listener.dispose();
    docs.get(server)!.delete(uri);
    clients.get(server)?.notify("textDocument/didClose", { textDocument: { uri } });
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (model) monaco.editor.setModelMarkers(model, `lsp-${server}`, []);
  };

  /** Sends any typing not yet sent for a model, so a request sees the current text. */
  const sync = async (server: LspServer, model: Monaco.editor.ITextModel) => {
    const doc = docs.get(server)?.get(model.uri.toString());
    if (doc?.timer) sendChange(server, model, doc);
    await clients.get(server)?.flush();
  };

  const typescriptReady = (model: Monaco.editor.ITextModel) => {
    const client = clients.get("typescript");
    return client?.state.status === "running" && docs.get("typescript")?.has(model.uri.toString()) ? client : undefined;
  };

  const registerProviders = () => {
    disposables.push(
      monaco.languages.registerCompletionItemProvider(LANGUAGES, {
        triggerCharacters: [".", '"', "'", "/", "@", "<", "#"],
        provideCompletionItems: async (model, position) => {
          const client = typescriptReady(model);
          if (!client) return { suggestions: [] };
          await sync("typescript", model);
          const result = (await client.request("textDocument/completion", { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) }).catch(() => null)) as
            | LspCompletionItem[]
            | { items: LspCompletionItem[]; isIncomplete?: boolean }
            | null;
          const items = Array.isArray(result) ? result : (result?.items ?? []);
          const word = model.getWordUntilPosition(position);
          const wordRange = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
          return {
            incomplete: !Array.isArray(result) && result?.isIncomplete === true,
            suggestions: items.map((item) => ({
              label: labelOf(item),
              kind: completionKind(item.kind, monaco.languages.CompletionItemKind),
              detail: item.detail,
              documentation: documentationOf(item.documentation),
              sortText: item.sortText,
              filterText: item.filterText,
              insertText: insertTextOf(item),
              insertTextRules: item.insertTextFormat === SNIPPET_FORMAT ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range: completionRange(item, wordRange),
              commitCharacters: item.commitCharacters,
              lspItem: item,
            })),
          };
        },
        resolveCompletionItem: async (suggestion) => {
          const client = clients.get("typescript");
          const original = (suggestion as { lspItem?: LspCompletionItem }).lspItem;
          if (!client || client.state.status !== "running" || !original || !client.capabilities.completionProvider) return suggestion;
          const resolved = (await client.request("completionItem/resolve", original).catch(() => null)) as LspCompletionItem | null;
          if (!resolved) return suggestion;
          return { ...suggestion, detail: resolved.detail ?? suggestion.detail, documentation: documentationOf(resolved.documentation) ?? suggestion.documentation };
        },
      }),
      monaco.languages.registerHoverProvider(LANGUAGES, {
        provideHover: async (model, position) => {
          const client = typescriptReady(model);
          if (!client) return null;
          await sync("typescript", model);
          const result = (await client.request("textDocument/hover", { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) }).catch(() => null)) as {
            contents: HoverContents;
          } | null;
          if (!result) return null;
          const contents = hoverParts(result.contents);
          return contents.length > 0 ? { contents } : null;
        },
      }),
      monaco.languages.registerDefinitionProvider(LANGUAGES, {
        provideDefinition: async (model, position) => {
          const client = typescriptReady(model);
          if (!client) return null;
          await sync("typescript", model);
          const result = (await client.request("textDocument/definition", { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) }).catch(() => null)) as
            | LspLocation
            | LspLocation[]
            | null;
          // Only files inside the folder: the editor can't open the rest
          // (node_modules' own .d.ts files included, which aren't app code).
          return locationsOf(result)
            .filter((l) => pathInFolder(l.uri, dir) !== undefined)
            .map((l) => ({ uri: monaco.Uri.parse(l.uri), range: l.range }));
        },
      }),
      // Go to definition in another file opens it in a tab.
      monaco.editor.registerEditorOpener({
        openCodeEditor: (_source, resource) => {
          const path = pathInFolder(resource.toString(), dir);
          if (!path) return false;
          openFile(path);
          return true;
        },
      }),
    );
  };

  const start = (server: LspServer) => {
    const client = new LspClient(dir, server, (state) => {
      if (disposed) return;
      onState(server, state);
      if (state.status === "off") {
        for (const uri of [...(docs.get(server)?.keys() ?? [])]) close(server, uri);
        if (server === "typescript") builtInBack();
      }
    });
    clients.set(server, client);
    docs.set(server, new Map());
    client.on("textDocument/publishDiagnostics", (params) => {
      const { uri, diagnostics } = params as { uri: string; diagnostics: LspDiagnostic[] };
      const model = monaco.editor.getModel(monaco.Uri.parse(uri));
      if (!model || !docs.get(server)?.has(model.uri.toString())) return;
      monaco.editor.setModelMarkers(model, `lsp-${server}`, diagnostics.map((d) => toMarker(d, monaco.MarkerSeverity, server === "eslint" ? "eslint" : "ts")));
    });
    onState(server, { status: "starting" });
    void client.start();
    void client.ready.then((ok) => {
      if (!ok || disposed) return;
      if (server === "typescript") builtInOff();
      for (const model of monaco.editor.getModels()) open(server, model);
    });
  };

  disposables.push(
    monaco.editor.onDidCreateModel((model) => {
      for (const server of clients.keys()) open(server, model);
    }),
    monaco.editor.onWillDisposeModel((model) => {
      for (const server of clients.keys()) close(server, model.uri.toString());
    }),
  );
  registerProviders();
  start("typescript");
  start("eslint");

  return {
    dispose: () => {
      disposed = true;
      for (const [server, client] of clients) {
        for (const uri of [...(docs.get(server)?.keys() ?? [])]) close(server, uri);
        client.dispose();
      }
      builtInBack();
      for (const d of disposables) d.dispose();
    },
  };
}
