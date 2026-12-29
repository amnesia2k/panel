import { Injectable } from '@nestjs/common';
import type { Redis, RedisOptions } from 'ioredis';
import {
  CONNECT_TIMEOUT_MS,
  KEYS_PAGE,
  MAX_DISPLAY_VALUE_CHARS,
  MAX_SCAN_CALLS,
  SCAN_COUNT,
  VALUE_ITEMS_PAGE,
} from '../databases.constants';
import { DatabaseError } from '../domain/database-error';
import {
  flavourLabel,
  redisFlavour,
  type EngineFlavour,
} from '../domain/flavour';
import { buildKeyCommand, keysChanged } from '../domain/key-change';
import {
  commandName,
  gateCommand,
  parseCommandInfo,
  type RedisCommandInfo,
} from '../domain/redis-command-gate';
import type { BuiltPreview, ChangeResult, KeyChange } from './data-change';
import type { CallContext, ConnectionTarget } from './database-engine';
import type { EndQueryMode, EngineActivity, EngineOverview } from './health';
import {
  bytesToText,
  keyFromBytes,
  keyFromRef,
  type KeyValueEngine,
  type KvCommandRequest,
  type KvDatabase,
  type KvEntry,
  type KvKey,
  type KvReply,
  type KvScanRequest,
  type KvScanResult,
  type KvValue,
  type KvValueRequest,
} from './key-value-engine';
import { FlavourCache } from './flavour-cache';
import { pgSsl as tlsOptions } from './postgresql.engine';
import { redisActivity, redisEndClient, redisOverview } from './redis.health';

type IoRedisModule = typeof import('ioredis');

/** Redis numbers its databases 0–15 unless the server is configured otherwise. */
const DEFAULT_DATABASES = 16;
/** Tries before a dropped connection counts as unreachable. */
const RECONNECT_TRIES = 3;

/**
 * One client per database (the page picks the database, and SELECT would
 * change it under other requests). The client is made again if it ended,
 * so a restarted Redis doesn't leave the pool broken until it idles out.
 */
export interface RedisPool {
  options: RedisOptions;
  client: Redis | null;
  /** COMMAND INFO answers, per command name: the server's own description of each command. */
  commands: Map<string, RedisCommandInfo | null>;
  database: number;
}

function text(value: unknown): string {
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  return value === null || value === undefined ? '' : JSON.stringify(value);
}

function display(value: unknown): { text: string; binary: boolean } {
  return Buffer.isBuffer(value)
    ? bytesToText(value)
    : { text: text(value), binary: false };
}

/** A reply as the page shows it: bytes decoded, errors kept as errors. */
export function toReply(value: unknown): KvReply {
  if (value === null || value === undefined) return null;
  if (value instanceof Error) return { error: value.message };
  if (Buffer.isBuffer(value)) {
    const decoded = bytesToText(value);
    return decoded.binary ? `base64:${decoded.text}` : decoded.text;
  }
  if (typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map(toReply);
  return text(value);
}

function ttl(ms: number): number | null {
  return ms >= 0 ? ms : null;
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new DatabaseError(
            'timeout',
            'The command ran longer than the time limit. Redis may still finish it.',
          ),
        ),
      timeoutMs,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/**
 * Redis through `ioredis` (pure JavaScript). Keys are listed with SCAN
 * and a pattern, never KEYS; each type is read its own way, a page at a
 * time; console commands are checked against the server's own COMMAND
 * INFO before they are sent (domain/redis-command-gate.ts).
 */
@Injectable()
export class RedisEngine implements KeyValueEngine<RedisPool> {
  readonly id: 'redis' | 'valkey' = 'redis';
  readonly label: string = 'Redis';
  readonly model = 'key-value' as const;
  readonly defaultPort = 6379;
  readonly capabilities = {
    schemas: false,
    // A pool per database: the page names the database, and SELECT on a
    // shared client would switch it under another request.
    poolPerDatabase: true,
    cancel: false,
    explain: false,
    listDatabases: true,
  };

  private ioredis?: IoRedisModule;
  private readonly flavours = new FlavourCache<RedisPool>();

  /** Loaded on first use: an idle panel pays no memory for the driver. */
  private async driver(): Promise<IoRedisModule> {
    this.ioredis ??= await import('ioredis');
    return this.ioredis;
  }

  async open(target: ConnectionTarget): Promise<RedisPool> {
    await this.driver();
    const database = /^\d{1,2}$/.test(target.database)
      ? Number(target.database)
      : 0;
    const tls = tlsOptions(target);
    const options: RedisOptions = {
      ...(target.socket !== ''
        ? { path: target.socket }
        : { host: target.host, port: target.port || this.defaultPort }),
      username: target.username || undefined,
      password: target.password || undefined,
      db: database,
      tls: tls === false ? undefined : tls,
      lazyConnect: true,
      connectTimeout: CONNECT_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      // ioredis checks INFO for "loading" before every connection; a login
      // limited to @read may not run INFO, and the panel doesn't need it.
      enableReadyCheck: false,
      retryStrategy: (times) => (times > RECONNECT_TRIES ? null : 200 * times),
    };
    return { options, client: null, commands: new Map(), database };
  }

  private async client(pool: RedisPool): Promise<Redis> {
    if (!pool.client || pool.client.status === 'end') {
      const { default: IoRedis } = await this.driver();
      const client = new IoRedis(pool.options);
      // A dropped connection is reported on the next command; the event
      // mustn't crash the API.
      client.on('error', () => undefined);
      pool.client = client;
    }
    const client = pool.client;
    if (client.status === 'wait') await client.connect();
    return client;
  }

  async close(pool: RedisPool): Promise<void> {
    if (!pool.client) return;
    const client = pool.client;
    pool.client = null;
    try {
      await client.quit();
    } catch {
      client.disconnect();
    }
  }

  async version(pool: RedisPool): Promise<string> {
    const flavour = await this.flavour(pool);
    if (flavour.version !== '') return flavourLabel(flavour);
    // Nothing named the server: say what the connection was saved as.
    return flavour.compatible ? flavour.name : this.label;
  }

  /**
   * HELLO with no version answers with the server's name and version to
   * any logged-in client, unlike INFO, which a read-only login may lack.
   * INFO server is still asked for: Dragonfly and KeyDB name themselves
   * only there (dragonfly_version, the keydb-server executable).
   */
  flavour(pool: RedisPool): Promise<EngineFlavour> {
    return this.flavours.get(pool, async () => {
      const client = await this.client(pool);
      const hello = new Map<string, string>();
      try {
        const reply = (await client.call('HELLO')) as unknown[];
        for (let i = 0; i + 1 < reply.length; i += 2) {
          hello.set(text(reply[i]), text(reply[i + 1]));
        }
      } catch {
        // Redis before 6 has no HELLO; a narrow login may have neither.
      }
      let info = '';
      try {
        info = await client.info('server');
      } catch {
        // A login without INFO: HELLO's answer is all there is.
      }
      // Neither answered: prove the login works, then name the adapter.
      if (hello.size === 0 && info === '') await client.ping();
      return redisFlavour(hello, info);
    });
  }

  async databases(pool: RedisPool): Promise<KvDatabase[]> {
    const client = await this.client(pool);
    let count = DEFAULT_DATABASES;
    const keys = new Map<number, number>();
    try {
      const config = (await client.call(
        'CONFIG',
        'GET',
        'databases',
      )) as unknown[];
      let value = Number(text(config[1]));
      // Dragonfly names the setting dbnum and answers "databases" with nothing.
      if (config.length === 0) {
        const dbnum = (await client.call(
          'CONFIG',
          'GET',
          'dbnum',
        )) as unknown[];
        value = Number(text(dbnum[1]));
      }
      if (Number.isInteger(value) && value > 0 && value <= 1024) count = value;
    } catch {
      // A login without CONFIG: assume the usual 16.
    }
    try {
      const info = await client.info('keyspace');
      for (const match of info.matchAll(/^db(\d+):keys=(\d+)/gm)) {
        keys.set(Number(match[1]), Number(match[2]));
      }
    } catch {
      // A login without INFO: counts stay unknown, except the current one.
      try {
        keys.set(pool.database, await client.dbsize());
      } catch {
        // Unknown it is.
      }
    }
    return Array.from({ length: count }, (_, index) => ({
      index,
      keys: keys.get(index) ?? (keys.size > 0 ? 0 : null),
    }));
  }

  async scan(
    pool: RedisPool,
    _ctx: CallContext,
    request: KvScanRequest,
  ): Promise<KvScanResult> {
    const client = await this.client(pool);
    const found: Buffer[] = [];
    let cursor = request.cursor === '' ? '0' : request.cursor;
    if (!/^\d+$/.test(cursor))
      throw new DatabaseError('query_failed', 'That page cursor is not valid.');
    let scanned = 0;
    for (let call = 0; call < MAX_SCAN_CALLS; call += 1) {
      const args: Array<string | number> = [cursor];
      if (request.pattern !== '') args.push('MATCH', request.pattern);
      args.push('COUNT', SCAN_COUNT);
      if (request.type !== '') args.push('TYPE', request.type);
      const [next, keys] = (await client.callBuffer('SCAN', ...args)) as [
        Buffer,
        Buffer[],
      ];
      cursor = text(next);
      scanned += SCAN_COUNT;
      found.push(...keys);
      if (cursor === '0' || found.length >= KEYS_PAGE) break;
    }
    const details = client.pipeline();
    for (const key of found) {
      details.type(key);
      details.pttl(key);
    }
    const answers = found.length > 0 ? ((await details.exec()) ?? []) : [];
    const keys: KvKey[] = found.map((key, i) => {
      const type = answers[i * 2]?.[1];
      const pttl = answers[i * 2 + 1]?.[1];
      return {
        ...keyFromBytes(key),
        type: text(type) || 'none',
        ttlMs: typeof pttl === 'number' ? ttl(pttl) : null,
      };
    });
    return {
      keys,
      cursor: cursor === '0' ? '' : cursor,
      scanned,
      unsupported: null,
    };
  }

  async value(
    pool: RedisPool,
    _ctx: CallContext,
    request: KvValueRequest,
  ): Promise<KvValue> {
    const client = await this.client(pool);
    const key = keyFromRef(request.ref);
    const type = text(await client.type(key));
    const pttl = await client.pttl(key);
    let memoryBytes: number | null = null;
    try {
      const usage = await client.call('MEMORY', 'USAGE', key);
      memoryBytes = typeof usage === 'number' ? usage : null;
    } catch {
      // MEMORY may not be allowed for this login.
    }
    const base: KvValue = {
      ...keyFromBytes(key),
      type,
      ttlMs: ttl(pttl),
      memoryBytes,
      length: null,
      text: null,
      binary: false,
      truncated: false,
      entries: null,
      cursor: null,
    };
    const start = /^\d+$/.test(request.cursor) ? Number(request.cursor) : 0;
    switch (type) {
      case 'none':
        throw new DatabaseError(
          'query_failed',
          'That key is gone. It may have expired or been deleted.',
        );
      case 'string': {
        const length = await client.strlen(key);
        const bytes = await client.getrangeBuffer(
          key,
          0,
          MAX_DISPLAY_VALUE_CHARS - 1,
        );
        const decoded = bytesToText(bytes);
        return {
          ...base,
          length,
          text: decoded.text,
          binary: decoded.binary,
          truncated: length > bytes.length,
        };
      }
      case 'ReJSON-RL': {
        const json = await client.call('JSON.GET', key);
        const value = text(json);
        return {
          ...base,
          type: 'json',
          length: value.length,
          text: value.slice(0, MAX_DISPLAY_VALUE_CHARS),
          truncated: value.length > MAX_DISPLAY_VALUE_CHARS,
        };
      }
      case 'hash': {
        const length = await client.hlen(key);
        const [next, flat] = (await client.callBuffer(
          'HSCAN',
          key,
          request.cursor || '0',
          'COUNT',
          VALUE_ITEMS_PAGE,
        )) as [Buffer, Buffer[]];
        const entries: KvEntry[] = [];
        for (let i = 0; i + 1 < flat.length; i += 2) {
          const field = display(flat[i]);
          const value = display(flat[i + 1]);
          entries.push({
            field: field.text,
            value: value.text,
            binary: field.binary || value.binary,
            score: null,
            fields: null,
          });
        }
        const nextCursor = text(next);
        return {
          ...base,
          length,
          entries,
          cursor: nextCursor === '0' ? null : nextCursor,
        };
      }
      case 'set': {
        const length = await client.scard(key);
        const [next, members] = (await client.callBuffer(
          'SSCAN',
          key,
          request.cursor || '0',
          'COUNT',
          VALUE_ITEMS_PAGE,
        )) as [Buffer, Buffer[]];
        const nextCursor = text(next);
        return {
          ...base,
          length,
          entries: members.map((m) => {
            const member = display(m);
            return {
              field: null,
              value: member.text,
              binary: member.binary,
              score: null,
              fields: null,
            };
          }),
          cursor: nextCursor === '0' ? null : nextCursor,
        };
      }
      case 'list': {
        const length = await client.llen(key);
        const items = await client.lrangeBuffer(
          key,
          start,
          start + VALUE_ITEMS_PAGE - 1,
        );
        const end = start + items.length;
        return {
          ...base,
          length,
          entries: items.map((item, i) => {
            const value = display(item);
            return {
              field: String(start + i),
              value: value.text,
              binary: value.binary,
              score: null,
              fields: null,
            };
          }),
          cursor: end < length ? String(end) : null,
        };
      }
      case 'zset': {
        const length = await client.zcard(key);
        const flat = await client.zrangeBuffer(
          key,
          start,
          start + VALUE_ITEMS_PAGE - 1,
          'WITHSCORES',
        );
        const entries: KvEntry[] = [];
        for (let i = 0; i + 1 < flat.length; i += 2) {
          const member = display(flat[i]);
          entries.push({
            field: String(start + i / 2),
            value: member.text,
            binary: member.binary,
            score: text(flat[i + 1]),
            fields: null,
          });
        }
        const end = start + entries.length;
        return {
          ...base,
          length,
          entries,
          cursor: end < length ? String(end) : null,
        };
      }
      case 'stream': {
        const length = await client.xlen(key);
        // "(" makes the start exclusive (Redis 6.2+), so the next page
        // begins after the last entry shown.
        const from = request.cursor === '' ? '-' : `(${request.cursor}`;
        const rows = (await client.xrangeBuffer(
          key,
          from,
          '+',
          'COUNT',
          VALUE_ITEMS_PAGE,
        )) as Array<[Buffer, Buffer[]]>;
        const entries: KvEntry[] = rows.map(([id, flat]) => {
          const fields: Record<string, string> = {};
          for (let i = 0; i + 1 < flat.length; i += 2)
            fields[display(flat[i]).text] = display(flat[i + 1]).text;
          return { field: text(id), value: '', score: null, fields };
        });
        const last = entries[entries.length - 1]?.field ?? null;
        return {
          ...base,
          length,
          entries,
          cursor: entries.length === VALUE_ITEMS_PAGE && last ? last : null,
        };
      }
      default:
        return base;
    }
  }

  private async describe(
    client: Redis,
    pool: RedisPool,
    name: string,
  ): Promise<RedisCommandInfo | null> {
    if (pool.commands.has(name)) return pool.commands.get(name) ?? null;
    let info: RedisCommandInfo | null;
    try {
      const reply = (await client.call('COMMAND', 'INFO', name)) as unknown[];
      info = parseCommandInfo(reply[0]);
    } catch (error) {
      // Only a server that refuses the question (an ERR reply, as some
      // flavours give for a subcommand) means "not known". A busy server
      // (a script still running) or a dropped connection says nothing
      // about the command, and caching that answer reported PING as
      // unknown for as long as the connection lived.
      const message = error instanceof Error ? error.message : String(error);
      if (/^BUSY/.test(message))
        throw new DatabaseError(
          'query_failed',
          'The server is busy running a script. Try again when it finishes, or stop it with SCRIPT KILL from redis-cli.',
        );
      if (!/^ERR /.test(message)) throw error;
      info = null;
    }
    // Redis 6 describes container commands (CONFIG GET) only as a whole.
    if (!info && name.includes('|')) {
      return this.describe(client, pool, name.split('|')[0] ?? '');
    }
    pool.commands.set(name, info);
    return info;
  }

  async command(
    pool: RedisPool,
    _ctx: CallContext,
    request: KvCommandRequest,
  ): Promise<KvReply> {
    if (request.args.length === 0)
      throw new DatabaseError(
        'query_failed',
        'Type a command, such as GET mykey.',
      );
    const client = await this.client(pool);
    const name = commandName(request.args);
    const verdict = gateCommand(
      name,
      await this.describe(client, pool, name),
      request.readOnly,
    );
    if (!verdict.ok) {
      throw new DatabaseError(
        request.readOnly && /read-only/.test(verdict.reason)
          ? 'read_only'
          : 'query_failed',
        verdict.reason,
      );
    }
    const [command, ...args] = request.args;
    try {
      return toReply(
        await withTimeout(
          client.callBuffer(command ?? '', ...args),
          request.timeoutMs,
        ),
      );
    } catch (error) {
      if (error instanceof DatabaseError) throw error;
      // An error the server answered (a wrong type, a syntax error) is the
      // reply the user asked for, not a failure of the page.
      const message = error instanceof Error ? error.message : String(error);
      if (/^[A-Z]+ /.test(message) && !/^(WRONGPASS|NOAUTH)/.test(message))
        return { error: message };
      throw error;
    }
  }

  // ─── Health (7.4, redis.health.ts) ───────────────

  /** CLIENT KILL closes a client; Redis has no "stop just the command". */
  readonly endModes: readonly EndQueryMode[] = ['terminate'];

  async overview(pool: RedisPool): Promise<EngineOverview> {
    const version = await this.version(pool);
    return redisOverview(await this.client(pool), version);
  }

  async activity(pool: RedisPool): Promise<EngineActivity> {
    return redisActivity(await this.client(pool));
  }

  async endQuery(
    pool: RedisPool,
    _ctx: CallContext,
    id: string,
    mode: EndQueryMode,
  ): Promise<boolean> {
    if (mode !== 'terminate')
      throw new DatabaseError(
        'query_failed',
        'Redis runs one command at a time: end the client instead.',
      );
    return redisEndClient(await this.client(pool), id);
  }

  previewChange(change: KeyChange): BuiltPreview {
    const { statement, destructive, reason, audited } = buildKeyCommand(change);
    return { statement, destructive, audited, ...(reason ? { reason } : {}) };
  }

  /**
   * One command per change, so Redis applies it atomically; nothing else
   * runs between the preview's command and this one.
   */
  async applyChange(
    pool: RedisPool,
    _ctx: CallContext,
    change: KeyChange,
    timeoutMs: number,
  ): Promise<ChangeResult> {
    const built = buildKeyCommand(change);
    const client = await this.client(pool);
    const [command, ...args] = built.argv;
    const reply: unknown = await withTimeout(
      client.callBuffer(String(command), ...args),
      timeoutMs,
    );
    return {
      rowsChanged: keysChanged(
        built.count,
        Buffer.isBuffer(reply) ? reply.toString('utf8') : reply,
      ),
    };
  }
}

/** Valkey speaks Redis's protocol: the same adapter under its own name. */
@Injectable()
export class ValkeyEngine extends RedisEngine {
  override readonly id = 'valkey' as const;
  override readonly label = 'Valkey';
}
