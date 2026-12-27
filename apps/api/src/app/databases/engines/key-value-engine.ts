import type { BuiltPreview, ChangeResult, KeyChange } from './data-change';
import type { CallContext, EngineBase } from './database-engine';

/**
 * The key-value model (Redis, Valkey, Memcached): logical databases,
 * keys found a page at a time (SCAN, never KEYS), each value read its own
 * way, and a command console. Keys travel as base64 (`ref`) because they
 * are bytes: a key that isn't valid UTF-8 must still open.
 */

export interface KvDatabase {
  index: number;
  /** Keys in it, when the server says (INFO keyspace); null when it won't. */
  keys: number | null;
}

export interface KvKey {
  /** The key as text, for display (bytes that aren't UTF-8 become �). */
  name: string;
  /** The key's bytes in base64: what the page sends back to open it. */
  ref: string;
  /** The name isn't valid UTF-8, so `name` is only an approximation. */
  binary: boolean;
  type: string;
  /** Milliseconds left; null when the key never expires (or the engine can't say). */
  ttlMs: number | null;
}

export interface KvScanRequest {
  database: number;
  /** A glob, such as user:* ('' means every key). */
  pattern: string;
  /** Only keys of this type (string, hash...), '' for all. */
  type: string;
  /** '' to start; the cursor the last page gave to go on. */
  cursor: string;
}

export interface KvScanResult {
  keys: KvKey[];
  /** Where to go on from; '' when the whole keyspace was walked. */
  cursor: string;
  /** Keys looked at on the server for this page (a sparse pattern looks at many). */
  scanned: number;
  /** Set when the engine can't list keys (Memcached without lru_crawler), with the reason. */
  unsupported: string | null;
}

export interface KvValueRequest {
  database: number;
  /** The key's bytes in base64 (KvKey.ref). */
  ref: string;
  /** '' for the first page of a hash, list, set, sorted set or stream. */
  cursor: string;
}

export interface KvEntry {
  /** A hash field, a stream entry's id, a sorted set member's position... */
  field: string | null;
  /** The field or value isn't UTF-8 (shown approximately), so it can't be changed by its text. */
  binary?: boolean;
  value: string;
  /** Sorted sets. */
  score: string | null;
  /** Stream entries: their field-value pairs. */
  fields: Record<string, string> | null;
}

export interface KvValue {
  name: string;
  ref: string;
  type: string;
  ttlMs: number | null;
  /** MEMORY USAGE, when the server allows it. */
  memoryBytes: number | null;
  /** Length of a string in bytes, or items in a hash, list, set, sorted set, stream. */
  length: number | null;
  /** Strings and JSON documents: the value as text, cut at the display cap. */
  text: string | null;
  /** The text isn't valid UTF-8 and is base64 instead. */
  binary: boolean;
  /** Text was cut for display. */
  truncated: boolean;
  /** Hashes, lists, sets, sorted sets and streams: one page of items. */
  entries: KvEntry[] | null;
  /** The next page of entries; null when there is none. */
  cursor: string | null;
}

/** A command's reply: text, a number, nothing, a list, or the server's error. */
export type KvReply = string | number | null | KvReply[] | { error: string };

export interface KvCommandRequest {
  database: number;
  args: string[];
  /** Only commands the server marks read-only may run. */
  readOnly: boolean;
  timeoutMs: number;
}

export interface KeyValueEngine<Pool = unknown> extends EngineBase<Pool> {
  readonly model: 'key-value';
  /** Logical databases (Redis 0–15); Memcached has one. */
  databases(pool: Pool, ctx: CallContext): Promise<KvDatabase[]>;
  scan(
    pool: Pool,
    ctx: CallContext,
    request: KvScanRequest,
  ): Promise<KvScanResult>;
  value(
    pool: Pool,
    ctx: CallContext,
    request: KvValueRequest,
  ): Promise<KvValue>;
  /** Runs one console command, refused before it is sent when the connection's mode forbids it. */
  command(
    pool: Pool,
    ctx: CallContext,
    request: KvCommandRequest,
  ): Promise<KvReply>;
  /**
   * Structured changes (7.3): the exact command, built without a server
   * round trip, then running it. ChangeRefusedError for a change this
   * engine can't make.
   */
  previewChange(change: KeyChange): BuiltPreview;
  applyChange(
    pool: Pool,
    ctx: CallContext,
    change: KeyChange,
    timeoutMs: number,
  ): Promise<ChangeResult>;
}

/** Decodes bytes as UTF-8 when they are, and says when they aren't. */
export function bytesToText(bytes: Buffer): { text: string; binary: boolean } {
  const text = bytes.toString('utf8');
  if (Buffer.from(text, 'utf8').equals(bytes)) return { text, binary: false };
  return { text: bytes.toString('base64'), binary: true };
}

/** A key's display name and ref. */
export function keyFromBytes(
  bytes: Buffer,
): Pick<KvKey, 'name' | 'ref' | 'binary'> {
  const text = bytes.toString('utf8');
  return {
    name: text,
    ref: bytes.toString('base64'),
    binary: !Buffer.from(text, 'utf8').equals(bytes),
  };
}

export function keyFromRef(ref: string): Buffer {
  return Buffer.from(ref, 'base64');
}

/**
 * Splits a console line into arguments the way redis-cli does: spaces
 * separate, "double" and 'single' quotes group, and \n, \t, \\, \" and
 * \xHH work inside double quotes.
 */
export function splitCommandLine(line: string): string[] {
  const args: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i] ?? '')) i += 1;
    if (i >= line.length) break;
    let arg = '';
    let quoted = false;
    while (i < line.length && !/\s/.test(line[i] ?? '')) {
      const ch = line[i] ?? '';
      if (ch === '"' || ch === "'") {
        quoted = true;
        const quote = ch;
        i += 1;
        let closed = false;
        while (i < line.length) {
          const c = line[i] ?? '';
          if (c === quote) {
            closed = true;
            i += 1;
            break;
          }
          if (c === '\\' && quote === '"' && i + 1 < line.length) {
            const next = line[i + 1] ?? '';
            const hex = /^x([0-9a-fA-F]{2})/.exec(line.slice(i + 1, i + 4));
            if (hex) {
              arg += String.fromCharCode(parseInt(hex[1] ?? '0', 16));
              i += 4;
              continue;
            }
            const escapes: Record<string, string> = {
              n: '\n',
              r: '\r',
              t: '\t',
              b: '\b',
              a: '\u0007',
            };
            arg += escapes[next] ?? next;
            i += 2;
            continue;
          }
          arg += c;
          i += 1;
        }
        if (!closed) throw new Error("A quote in the command isn't closed.");
        continue;
      }
      arg += ch;
      i += 1;
    }
    if (arg !== '' || quoted) args.push(arg);
  }
  return args;
}
