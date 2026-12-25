/**
 * LSP shapes to Monaco shapes. Pure: Monaco's enums are passed in, so these
 * are tested without loading Monaco. LSP counts lines and characters from
 * 0, Monaco from 1; both count UTF-16 code units, so it is a plain +1.
 */

export interface LspPosition {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface MonacoRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export function toMonacoRange(r: LspRange): MonacoRange {
  return { startLineNumber: r.start.line + 1, startColumn: r.start.character + 1, endLineNumber: r.end.line + 1, endColumn: r.end.character + 1 };
}

export function toLspPosition(p: { lineNumber: number; column: number }): LspPosition {
  return { line: p.lineNumber - 1, character: p.column - 1 };
}

/** Monaco's MarkerSeverity values, by name. */
export interface MarkerSeverities {
  Error: number;
  Warning: number;
  Info: number;
  Hint: number;
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: string | number | { value: string | number };
  source?: string;
  message: string;
}

export function toMarker(d: LspDiagnostic, severities: MarkerSeverities, fallbackSource: string) {
  const severity = [severities.Error, severities.Error, severities.Warning, severities.Info, severities.Hint][d.severity ?? 1] ?? severities.Error;
  const code = typeof d.code === "object" && d.code !== null ? String(d.code.value) : d.code === undefined ? undefined : String(d.code);
  return { ...toMonacoRange(d.range), severity, message: d.message, source: d.source ?? fallbackSource, code };
}

/** LSP CompletionItemKind (1-25) to the name of Monaco's matching kind. */
const KIND_NAMES = [
  "Text",
  "Text",
  "Method",
  "Function",
  "Constructor",
  "Field",
  "Variable",
  "Class",
  "Interface",
  "Module",
  "Property",
  "Unit",
  "Value",
  "Enum",
  "Keyword",
  "Snippet",
  "Color",
  "File",
  "Reference",
  "Folder",
  "EnumMember",
  "Constant",
  "Struct",
  "Event",
  "Operator",
  "TypeParameter",
] as const;

export type CompletionKinds = Record<(typeof KIND_NAMES)[number], number>;

export interface LspTextEdit {
  range?: LspRange;
  insert?: LspRange;
  replace?: LspRange;
  newText: string;
}

export interface LspCompletionItem {
  label: string | { label: string };
  kind?: number;
  detail?: string;
  documentation?: string | { kind: string; value: string };
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: LspTextEdit;
  commitCharacters?: string[];
}

export function completionKind(kind: number | undefined, kinds: CompletionKinds): number {
  return kinds[KIND_NAMES[kind ?? 1] ?? "Text"];
}

export function labelOf(item: LspCompletionItem): string {
  return typeof item.label === "string" ? item.label : item.label.label;
}

export function documentationOf(doc: LspCompletionItem["documentation"]): string | { value: string } | undefined {
  if (doc === undefined) return undefined;
  if (typeof doc === "string") return doc;
  return doc.kind === "markdown" ? { value: doc.value } : doc.value;
}

/** Where a completion goes: its textEdit's range, or the word being typed. */
export function completionRange(item: LspCompletionItem, word: MonacoRange): MonacoRange {
  const edit = item.textEdit;
  const range = edit?.range ?? edit?.replace ?? edit?.insert;
  return range ? toMonacoRange(range) : word;
}

/** LSP's InsertTextFormat.Snippet. */
export const SNIPPET_FORMAT = 2;

export function insertTextOf(item: LspCompletionItem): string {
  return item.textEdit?.newText ?? item.insertText ?? labelOf(item);
}

type MarkedString = string | { language: string; value: string };
export type HoverContents = MarkedString | MarkedString[] | { kind: string; value: string };

/** Hover text as Monaco's markdown parts. */
export function hoverParts(contents: HoverContents): { value: string }[] {
  const list = Array.isArray(contents) ? contents : [contents];
  return list
    .map((part) => {
      if (typeof part === "string") return { value: part };
      if ("language" in part) return { value: "```" + part.language + "\n" + part.value + "\n```" };
      return { value: part.value };
    })
    .filter((part) => part.value.trim() !== "");
}

export interface LspLocation {
  uri?: string;
  range?: LspRange;
  targetUri?: string;
  targetSelectionRange?: LspRange;
  targetRange?: LspRange;
}

/** Definition answers (Location, Location[] or LocationLink[]) as uri + range pairs. */
export function locationsOf(result: LspLocation | LspLocation[] | null | undefined): { uri: string; range: MonacoRange }[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  return list.flatMap((l) => {
    const uri = l.targetUri ?? l.uri;
    const range = l.targetSelectionRange ?? l.targetRange ?? l.range;
    return uri && range ? [{ uri, range: toMonacoRange(range) }] : [];
  });
}

/** The file:// URI the server knows a folder's file by. Each segment is encoded, slashes kept. */
export function fileUri(dir: string, path?: string): string {
  const full = path ? `${dir}/${path}` : dir;
  return "file://" + full.split("/").map(encodeURIComponent).join("/");
}

/** The path inside dir a file:// URI names, or undefined when it is elsewhere. */
export function pathInFolder(uri: string, dir: string): string | undefined {
  if (!uri.startsWith("file://")) return undefined;
  let full: string;
  try {
    full = decodeURIComponent(uri.slice("file://".length));
  } catch {
    return undefined;
  }
  if (!full.startsWith(dir + "/")) return undefined;
  const path = full.slice(dir.length + 1);
  // "/srv/app/../etc" starts with the folder but isn't in it.
  return path.split("/").some((segment) => segment === ".." || segment === "") ? undefined : path;
}

/** Files the editor gives a server: bigger ones would pass the helper's message limit once escaped. */
export const MAX_LSP_DOCUMENT_CHARS = 256 * 1024;

/** Which servers look at a file. */
export function serversFor(path: string): ("typescript" | "eslint")[] {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const ts = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].includes(ext);
  const lint = ts || ext === "vue" || ext === "svelte";
  return [...(ts ? (["typescript"] as const) : []), ...(lint ? (["eslint"] as const) : [])];
}

/** The languageId LSP expects for a file. */
export function languageIdFor(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "tsx") return "typescriptreact";
  if (ext === "jsx") return "javascriptreact";
  if (["ts", "mts", "cts"].includes(ext)) return "typescript";
  if (["js", "mjs", "cjs"].includes(ext)) return "javascript";
  return ext;
}
