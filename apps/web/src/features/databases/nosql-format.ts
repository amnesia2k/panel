import type { DocItem, KvReply } from "./databases-contracts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Highest logical database the API accepts (Redis defaults to 16, servers may set more). */
const MAX_KV_DATABASE = 1023;

/** "never expires", "45 s", "12 min", "3 h 4 min", "2 d 3 h": a key's time to live. */
export function formatTtl(ms: number | null): string {
  if (ms === null) return "never expires";
  if (ms < MINUTE) return `${Math.max(0, Math.ceil(ms / SECOND))} s`;
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`;
  if (ms < DAY) {
    const minutes = Math.floor((ms % HOUR) / MINUTE);
    return `${Math.floor(ms / HOUR)} h${minutes ? ` ${minutes} min` : ""}`;
  }
  const hours = Math.floor((ms % DAY) / HOUR);
  return `${Math.floor(ms / DAY)} d${hours ? ` ${hours} h` : ""}`;
}

/** "512 B", "1.2 KB", "3.4 MB": memory a key takes ('' when the server won't say). */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The ?database= of a key-value connection as its number (0 when missing or not one). */
export function kvDatabaseNumber(value: string | undefined): number {
  if (value === undefined || !/^\d{1,4}$/.test(value)) return 0;
  const n = Number(value);
  return n <= MAX_KV_DATABASE ? n : 0;
}

/** The console's text as commands: one per line; blank lines and # comments skipped. */
export function consoleLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/** A reply the way redis-cli prints it: "(nil)", "(integer) 3", numbered lines for arrays. */
export function replyText(reply: KvReply, indent = ""): string {
  if (reply === null) return "(nil)";
  if (typeof reply === "number") return `(integer) ${reply}`;
  if (typeof reply === "string") return JSON.stringify(reply);
  if (!Array.isArray(reply)) return `(error) ${reply.error}`;
  if (reply.length === 0) return "(empty array)";
  const width = String(reply.length).length;
  return reply
    .map((item, i) => {
      const label = `${String(i + 1).padStart(width)}) `;
      const body = replyText(item, `${indent}${" ".repeat(label.length)}`);
      return `${i === 0 ? "" : indent}${label}${body}`;
    })
    .join("\n");
}

export function isReplyError(reply: KvReply): reply is { error: string } {
  return reply !== null && typeof reply === "object" && !Array.isArray(reply);
}

export type JsonShape = "object" | "array";

/**
 * Checks a filter, sort, projection or pipeline before it is sent: JSON
 * (Extended JSON is JSON), of the right shape. Returns why not, or
 * undefined. Empty means "none" where `optional`.
 */
export function jsonProblem(text: string, shape: JsonShape, optional = true): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return optional ? undefined : `Type a JSON ${shape === "array" ? "array (a pipeline)" : "object"}.`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // The usual slip is shell syntax copied from mongosh: { age: { $gt: 30 } }.
    return /^[[{]\s*[$\w]+\s*:/.test(trimmed) || /[,{]\s*[$\w]+\s*:/.test(trimmed)
      ? 'This is not JSON: put keys in double quotes, like { "age": { "$gt": 30 } }.'
      : "This is not valid JSON.";
  }
  if (shape === "array" && !Array.isArray(parsed)) return "A pipeline is a JSON array of stages, like [ { \"$match\": {} } ].";
  if (shape === "object" && (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) return "This must be a JSON object, like { }.";
  return undefined;
}

/** Shown in place of a value too long for a table cell. */
const CELL_LIMIT = 120;

/** Top-level fields of a page of documents for the table view: _id first, then by first appearance. */
export function documentColumns(documents: readonly DocItem[]): string[] {
  const seen = new Set<string>(["_id"]);
  for (const doc of documents) {
    const parsed = parseDocument(doc);
    if (parsed) for (const key of Object.keys(parsed)) seen.add(key);
  }
  return [...seen];
}

/** A document's Extended JSON as an object, or undefined when it was cut short or isn't one. */
export function parseDocument(doc: DocItem): Record<string, unknown> | undefined {
  if (doc.truncated) return undefined;
  try {
    const parsed: unknown = JSON.parse(doc.json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** One field as a table cell: "" when absent, Extended JSON wrappers shown by their value. */
export function documentCell(doc: Record<string, unknown> | undefined, field: string): string {
  if (!doc || !(field in doc)) return "";
  const value = unwrapExtended(doc[field]);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > CELL_LIMIT ? `${text.slice(0, CELL_LIMIT)}…` : text;
}

/** {"$oid": "…"}, {"$date": "…"}, {"$numberLong": "…"}… read as the value inside. */
function unwrapExtended(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const keys = Object.keys(value);
  if (keys.length !== 1 || !keys[0]?.startsWith("$")) return value;
  const inner = (value as Record<string, unknown>)[keys[0]];
  if (keys[0] === "$date" && inner !== null && typeof inner === "object") return unwrapExtended(inner);
  return typeof inner === "string" || typeof inner === "number" ? inner : value;
}

/** A document's JSON, indented for reading. */
export function prettyDocument(doc: DocItem): string {
  if (doc.truncated) return doc.json;
  try {
    return JSON.stringify(JSON.parse(doc.json), null, 2);
  } catch {
    return doc.json;
  }
}

/**
 * How many top-level fields a document shows before "Show more", as Atlas
 * does: a user record runs to 40 fields, and 100 of them printed whole made
 * the list unreadable.
 */
export const PREVIEW_FIELDS = 7;

/** A nested object or long string is cut to one line in the short view. */
const PREVIEW_VALUE_CHARS = 90;

export interface PreviewLine {
  key: string;
  value: string;
}

/**
 * A document's first fields, one line each, for the short view. Undefined
 * when it can't be read as an object (cut short): then it is shown whole.
 */
export function documentPreview(doc: DocItem, limit = PREVIEW_FIELDS): { lines: PreviewLine[]; hidden: number } | undefined {
  const parsed = parseDocument(doc);
  if (!parsed) return undefined;
  const entries = Object.entries(parsed);
  return {
    lines: entries.slice(0, limit).map(([key, value]) => ({ key, value: previewValue(value) })),
    hidden: Math.max(0, entries.length - limit),
  };
}

/** One value on one line: ObjectId('…') and Date('…') as Atlas writes them, the rest as compact JSON. */
function previewValue(value: unknown): string {
  const wrapped = extendedWrapper(value);
  const text =
    wrapped?.key === "$oid" ? `ObjectId('${wrapped.text}')` : wrapped?.key === "$date" ? `Date('${wrapped.text}')` : wrapped ? wrapped.text : JSON.stringify(value);
  return text.length > PREVIEW_VALUE_CHARS ? `${text.slice(0, PREVIEW_VALUE_CHARS)}…` : text;
}

/** {"$oid": "…"}, {"$date": "…"}, {"$numberLong": "…"}: the wrapper's name and the text inside. */
function extendedWrapper(value: unknown): { key: string; text: string } | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  const key = keys[0];
  if (keys.length !== 1 || !key?.startsWith("$")) return undefined;
  const inner = unwrapExtended(value);
  return typeof inner === "string" || typeof inner === "number" ? { key, text: String(inner) } : undefined;
}

/** A key typed as text, as the ref the API takes: its UTF-8 bytes in base64. */
export function refFromName(name: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(name)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The longest expiry the API takes: ten years, in seconds. */
const MAX_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;

/** Seconds typed for an expiry: a whole number from 1 to ten years, else undefined. */
export function ttlSeconds(text: string): number | undefined {
  if (!/^\d+$/.test(text.trim())) return undefined;
  const n = Number(text.trim());
  return n >= 1 && n <= MAX_TTL_SECONDS ? n : undefined;
}

/** An expiry field's draft ("keep", "none" or seconds as text) as the API takes it; undefined while the seconds aren't valid. */
export function ttlFromDraft(draft: string): "keep" | "none" | number | undefined {
  if (draft === "keep" || draft === "none") return draft;
  return ttlSeconds(draft);
}

/** "1 key changed", "3 documents changed". */
export function changedText(count: number, noun: "key" | "document"): string {
  return `${count} ${noun}${count === 1 ? "" : "s"} changed`;
}

/** Types whose items the Browse tab can change, and how. */
export const EDITABLE_KV_TYPES = ["string", "hash", "list", "set", "zset"] as const;

/**
 * A value that can be edited in place: text, shown whole. A value cut for
 * display or not UTF-8 would be saved as what is on screen, not as it is.
 */
export function canEditText(value: { type: string; binary: boolean; truncated: boolean }): boolean {
  return value.type === "string" && !value.binary && !value.truncated;
}
