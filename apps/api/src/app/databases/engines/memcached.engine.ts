import { Injectable } from '@nestjs/common';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type ConnectionOptions } from 'node:tls';
import { KEYS_PAGE, MAX_DISPLAY_VALUE_CHARS } from '../databases.constants';
import { DatabaseError } from '../domain/database-error';
import { keyBytes, MAX_KEYS_PER_CHANGE, quoteArg } from '../domain/key-change';
import {
  checkKey,
  getComplete,
  globMatch,
  MemcachedReplyError,
  parseGet,
  parseMetadump,
  parseStats,
  replyComplete,
} from '../domain/memcached-protocol';
import {
  ChangeRefusedError,
  type BuiltPreview,
  type ChangeResult,
  type KeyChange,
} from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
import type { EngineOverview } from './health';
import {
  bytesToText,
  keyFromBytes,
  keyFromRef,
  type KeyValueEngine,
  type KvCommandRequest,
  type KvDatabase,
  type KvReply,
  type KvScanRequest,
  type KvScanResult,
  type KvValue,
  type KvValueRequest,
} from './key-value-engine';
import { memcachedOverviewFrom } from './memcached.health';
import { pgSsl as tlsOptions } from './postgresql.engine';

/** A reply larger than this is cut off: a metadump of a huge cache, or a giant value. */
const MAX_REPLY_BYTES = 32 * 1024 * 1024;
/** A metadump is read up to this much; enough for tens of thousands of keys. */
const MAX_METADUMP_BYTES = 8 * 1024 * 1024;
/** Simple reads (version, stats, get) get this long. */
const READ_TIMEOUT_MS = 10_000;
/** Memcached reads an expiry past 30 days as a Unix date, so a change stays under it. */
const MAX_MEMCACHED_TTL = 30 * 24 * 60 * 60;

export interface MemcachedPool {
  socket: string;
  host: string;
  port: number;
  tls: false | ConnectionOptions;
}

type Completion = 'multi' | 'line' | 'get';

/** Commands the console runs, and whether each changes data. */
const CONSOLE: Record<string, 'read' | 'write'> = {
  get: 'read',
  gets: 'read',
  stats: 'read',
  version: 'read',
  set: 'write',
  add: 'write',
  replace: 'write',
  append: 'write',
  prepend: 'write',
  delete: 'write',
  incr: 'write',
  decr: 'write',
  touch: 'write',
};

/**
 * Memcached over its text protocol, with a small client written here
 * (domain/memcached-protocol.ts) rather than a dependency. One short
 * connection per request: Memcached connections are cheap, and nothing
 * is left open between page loads. Keys can only be listed where the
 * server has `lru_crawler metadump` (1.4.31 and later, on by default).
 */
@Injectable()
export class MemcachedEngine implements KeyValueEngine<MemcachedPool> {
  readonly id = 'memcached' as const;
  readonly label = 'Memcached';
  readonly model = 'key-value' as const;
  readonly defaultPort = 11211;
  readonly capabilities = {
    schemas: false,
    poolPerDatabase: false,
    cancel: false,
    explain: false,
    listDatabases: false,
  };

  open(target: ConnectionTarget): Promise<MemcachedPool> {
    return Promise.resolve({
      socket: target.socket,
      host: target.host,
      port: target.port || this.defaultPort,
      tls: tlsOptions(target),
    });
  }

  async close(): Promise<void> {
    // Nothing is held open between requests.
  }

  /** Sends one command and reads until its reply is complete. */
  request(
    pool: MemcachedPool,
    payload: Buffer,
    completion: Completion,
    timeoutMs = READ_TIMEOUT_MS,
    maxBytes = MAX_REPLY_BYTES,
  ): Promise<{ reply: Buffer; cut: boolean }> {
    return new Promise((resolve, reject) => {
      let socket: Socket;
      if (pool.socket !== '') socket = netConnect({ path: pool.socket });
      else if (pool.tls)
        socket = tlsConnect({ ...pool.tls, host: pool.host, port: pool.port });
      else socket = netConnect({ host: pool.host, port: pool.port });
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (error: Error | null, cut = false) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve({ reply: Buffer.concat(chunks), cut });
      };
      const timer = setTimeout(
        () =>
          finish(
            size === 0
              ? Object.assign(new Error('connect ETIMEDOUT'), {
                  code: 'ETIMEDOUT',
                })
              : new DatabaseError(
                  'timeout',
                  'Memcached took too long to answer.',
                ),
          ),
        timeoutMs,
      );
      socket.once(
        pool.tls && pool.socket === '' ? 'secureConnect' : 'connect',
        () => socket.write(payload),
      );
      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > maxBytes) {
          finish(null, true);
          return;
        }
        const all = Buffer.concat(chunks);
        const complete =
          completion === 'get'
            ? getComplete(all)
            : replyComplete(all, completion);
        if (complete) finish(null);
      });
      socket.on('error', (error) => finish(error));
      socket.on('end', () => finish(null));
    });
  }

  private async text(
    pool: MemcachedPool,
    line: string,
    completion: Completion,
  ): Promise<Buffer> {
    return (await this.request(pool, Buffer.from(`${line}\r\n`), completion))
      .reply;
  }

  async version(pool: MemcachedPool): Promise<string> {
    const reply = (await this.text(pool, 'version', 'line'))
      .toString('utf8')
      .trim();
    const match = /^VERSION (.+)$/.exec(reply);
    if (!match)
      throw new DatabaseError(
        'query_failed',
        reply || 'Memcached gave no version.',
      );
    return `Memcached ${match[1]}`;
  }

  /** stats and stats settings: any client may read both. */
  async overview(pool: MemcachedPool): Promise<EngineOverview> {
    const stats = parseStats(await this.text(pool, 'stats', 'multi'));
    let settings: Record<string, string> = {};
    try {
      settings = parseStats(await this.text(pool, 'stats settings', 'multi'));
    } catch {
      // Very old servers lack stats settings: the limit stays unknown.
    }
    return memcachedOverviewFrom(stats, settings);
  }

  async databases(pool: MemcachedPool): Promise<KvDatabase[]> {
    const stats = parseStats(await this.text(pool, 'stats', 'multi'));
    const items = Number(stats.curr_items);
    return [{ index: 0, keys: Number.isFinite(items) ? items : null }];
  }

  async scan(
    pool: MemcachedPool,
    _ctx: CallContext,
    request: KvScanRequest,
  ): Promise<KvScanResult> {
    if (request.type !== '' && request.type !== 'string') {
      return { keys: [], cursor: '', scanned: 0, unsupported: null };
    }
    let dump: { reply: Buffer; cut: boolean };
    try {
      dump = await this.request(
        pool,
        Buffer.from('lru_crawler metadump all\r\n'),
        'multi',
        30_000,
        MAX_METADUMP_BYTES,
      );
      parseMetadump(dump.cut ? Buffer.alloc(0) : dump.reply);
    } catch (error) {
      if (error instanceof MemcachedReplyError) {
        return {
          keys: [],
          cursor: '',
          scanned: 0,
          unsupported:
            "This Memcached can't list its keys (lru_crawler metadump is off or too old). Open a key by its name instead.",
        };
      }
      throw error;
    }
    // A cut-off dump ends mid-line: parse only whole lines.
    const whole = dump.cut
      ? dump.reply.subarray(0, dump.reply.lastIndexOf('\r\n') + 2)
      : dump.reply;
    const now = Math.floor(Date.now() / 1000);
    const matching = parseMetadump(whole).filter((entry) =>
      globMatch(request.pattern, entry.key),
    );
    const start = /^\d+$/.test(request.cursor) ? Number(request.cursor) : 0;
    const page = matching.slice(start, start + KEYS_PAGE);
    const next = start + page.length;
    return {
      keys: page.map((entry) => ({
        ...keyFromBytes(Buffer.from(entry.key, 'utf8')),
        type: 'string',
        ttlMs: entry.exp > 0 ? Math.max(0, entry.exp - now) * 1000 : null,
      })),
      cursor: next < matching.length ? String(next) : '',
      scanned: matching.length,
      unsupported: dump.cut
        ? 'The cache is large: only the first part of its keys is listed. Narrow it with a pattern.'
        : null,
    };
  }

  async value(
    pool: MemcachedPool,
    _ctx: CallContext,
    request: KvValueRequest,
  ): Promise<KvValue> {
    const key = keyFromRef(request.ref).toString('utf8');
    try {
      checkKey(key);
    } catch (error) {
      throw new DatabaseError('query_failed', (error as Error).message);
    }
    const [item] = parseGet(await this.text(pool, `get ${key}`, 'get'));
    if (!item)
      throw new DatabaseError(
        'query_failed',
        "That key isn't in the cache. It may have expired or been evicted.",
      );
    const shown = item.value.subarray(0, MAX_DISPLAY_VALUE_CHARS);
    const decoded = bytesToText(shown);
    return {
      ...keyFromBytes(Buffer.from(key, 'utf8')),
      type: 'string',
      ttlMs: null,
      memoryBytes: item.value.length,
      length: item.value.length,
      text: decoded.text,
      binary: decoded.binary,
      truncated: item.value.length > shown.length,
      entries: null,
      cursor: null,
    };
  }

  /** A key from its ref: Memcached keys are text, checked like the console's. */
  private changeKey(ref: string): string {
    const bytes = keyBytes(ref);
    const key = bytes.toString('utf8');
    try {
      if (!Buffer.from(key, 'utf8').equals(bytes)) throw new Error('');
      checkKey(key);
    } catch (error) {
      throw new ChangeRefusedError(
        (error as Error).message || 'That key is not text Memcached accepts.',
      );
    }
    return key;
  }

  /** Memcached has plain values only: set (with an expiry) and delete. */
  private plan(
    change: KeyChange,
  ):
    | { kind: 'set'; key: string; value: string; ttl: number }
    | { kind: 'delete'; keys: string[] } {
    if (change.kind === 'key.set') {
      if (change.ttl === 'keep') {
        throw new ChangeRefusedError(
          "Memcached can't keep a key's expiry when it is set again: choose no expiry or a number of seconds.",
        );
      }
      const ttl = change.ttl === 'none' ? 0 : change.ttl;
      if (!Number.isInteger(ttl) || ttl < 0 || ttl > MAX_MEMCACHED_TTL) {
        throw new ChangeRefusedError(
          'A Memcached expiry is a whole number of seconds, at most 30 days.',
        );
      }
      return {
        kind: 'set',
        key: this.changeKey(change.ref),
        value: change.value,
        ttl,
      };
    }
    if (change.kind === 'key.delete') {
      const refs = [...new Set(change.refs)];
      if (refs.length === 0 || refs.length > MAX_KEYS_PER_CHANGE) {
        throw new ChangeRefusedError(
          `Delete between 1 and ${MAX_KEYS_PER_CHANGE} keys at a time.`,
        );
      }
      return { kind: 'delete', keys: refs.map((ref) => this.changeKey(ref)) };
    }
    throw new ChangeRefusedError(
      'Memcached keeps plain values: a key can only be set or deleted.',
    );
  }

  previewChange(change: KeyChange): BuiltPreview {
    const plan = this.plan(change);
    if (plan.kind === 'set') {
      return {
        statement: `set ${quoteArg(plan.key)} ${quoteArg(plan.value)} ${plan.ttl}`,
        destructive: false,
        audited: 'set ? ? ?',
      };
    }
    return {
      statement: plan.keys.map((key) => `delete ${quoteArg(key)}`).join('\n'),
      destructive: false,
      audited: `delete ? (${plan.keys.length} ${plan.keys.length === 1 ? 'key' : 'keys'})`,
    };
  }

  async applyChange(
    pool: MemcachedPool,
    _ctx: CallContext,
    change: KeyChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    const plan = this.plan(change);
    if (plan.kind === 'set') {
      const data = Buffer.from(plan.value, 'utf8');
      const { reply } = await this.request(
        pool,
        Buffer.concat([
          Buffer.from(`set ${plan.key} 0 ${plan.ttl} ${data.length}\r\n`),
          data,
          Buffer.from('\r\n'),
        ]),
        'line',
        timeoutMs,
      );
      const line = reply.toString('utf8').trim();
      if (line !== 'STORED')
        throw new DatabaseError('query_failed', `Memcached answered: ${line}`);
      return { rowsChanged: 1 };
    }
    let deleted = 0;
    for (const key of plan.keys) {
      const { reply } = await this.request(
        pool,
        Buffer.from(`delete ${key}\r\n`),
        'line',
        timeoutMs,
      );
      const line = reply.toString('utf8').trim();
      if (line === 'DELETED') deleted += 1;
      else if (line !== 'NOT_FOUND')
        throw new DatabaseError('query_failed', `Memcached answered: ${line}`);
    }
    return { rowsChanged: deleted };
  }

  /**
   * The console: get/gets/stats/version read; set/add/replace/append/
   * prepend take "<key> <value> [ttl seconds]", the rest "<key> [n]".
   * flush_all and the server commands are not offered.
   */
  async command(
    pool: MemcachedPool,
    _ctx: CallContext,
    request: KvCommandRequest,
  ): Promise<KvReply> {
    const [rawName, ...args] = request.args;
    const name = (rawName ?? '').toLowerCase();
    const kind = CONSOLE[name];
    if (!kind) {
      throw new DatabaseError(
        'query_failed',
        `The console runs ${Object.keys(CONSOLE).join(', ')}. ${name === 'flush_all' ? "flush_all empties the whole cache and isn't offered here." : ''}`.trim(),
      );
    }
    if (kind === 'write' && request.readOnly) {
      throw new DatabaseError(
        'read_only',
        'This connection runs reads only (get, stats, version).',
      );
    }
    try {
      for (const key of name === 'stats' || name === 'version'
        ? []
        : name.startsWith('get')
          ? args
          : args.slice(0, 1))
        checkKey(key);
    } catch (error) {
      throw new DatabaseError('query_failed', (error as Error).message);
    }
    if (name === 'get' || name === 'gets') {
      if (args.length === 0)
        throw new DatabaseError('query_failed', 'Name the key: get mykey');
      const items = parseGet(
        await this.text(pool, `${name} ${args.join(' ')}`, 'get'),
      );
      return items.map((item) => [
        item.key,
        bytesToText(item.value.subarray(0, MAX_DISPLAY_VALUE_CHARS)).text,
      ]);
    }
    if (name === 'stats') {
      const stats = parseStats(
        await this.text(pool, ['stats', ...args].join(' '), 'multi'),
      );
      return Object.entries(stats).map(([k, v]) => [k, v]);
    }
    if (name === 'version') return this.version(pool);
    let payload: Buffer;
    if (['set', 'add', 'replace', 'append', 'prepend'].includes(name)) {
      const [key, value, ttlArg] = args;
      if (key === undefined || value === undefined) {
        throw new DatabaseError(
          'query_failed',
          `Write it as: ${name} mykey "the value" [seconds]`,
        );
      }
      const ttl = ttlArg === undefined ? 0 : Number(ttlArg);
      if (!Number.isInteger(ttl) || ttl < 0)
        throw new DatabaseError(
          'query_failed',
          'The time to live is a whole number of seconds.',
        );
      const data = Buffer.from(value, 'utf8');
      payload = Buffer.concat([
        Buffer.from(`${name} ${key} 0 ${ttl} ${data.length}\r\n`),
        data,
        Buffer.from('\r\n'),
      ]);
    } else {
      const extra = args.slice(1).filter((a) => /^\d+$/.test(a));
      payload = Buffer.from(`${[name, args[0] ?? '', ...extra].join(' ')}\r\n`);
    }
    const { reply } = await this.request(
      pool,
      payload,
      'line',
      request.timeoutMs,
    );
    const line = reply.toString('utf8').trim();
    if (/^(ERROR|CLIENT_ERROR|SERVER_ERROR)/.test(line)) return { error: line };
    return /^\d+$/.test(line) ? Number(line) : line;
  }
}
