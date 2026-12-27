import {
  ChangeRefusedError,
  type BuiltPreview,
  type KeyChange,
} from '../engines/data-change';
import { keyFromRef } from '../engines/key-value-engine';
import { classifyRedisCommand } from './destructive';
import { redactCommand } from './redis-command-gate';

/** Keys one delete may name, and fields or members one change may name. */
export const MAX_KEYS_PER_CHANGE = 500;
/** Ten years: longer than any cache entry is meant to live, so a typo (seconds for ms) is caught. */
export const MAX_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;
/** A preview shows this much of each value, then says how much more there is. */
const DISPLAY_ARG_CHARS = 2000;

/** How a Redis reply becomes the number of keys the change touched. */
export type KeyReplyCount = 'one' | 'reply' | 'nonzero' | 'renamenx';

export interface BuiltKeyCommand extends BuiltPreview {
  argv: Array<string | Buffer>;
  count: KeyReplyCount;
}

/** One argument the way redis-cli would print it, cut for display. */
export function quoteArg(value: string | Buffer): string {
  let text: string;
  let raw = false;
  if (Buffer.isBuffer(value)) {
    text = value.toString('utf8');
    // Bytes that aren't UTF-8 are shown escaped, so the preview shows
    // the key that will really be changed.
    raw = !Buffer.from(text, 'utf8').equals(value);
  } else {
    text = value;
  }
  if (raw && Buffer.isBuffer(value)) {
    let out = '';
    for (const byte of value.subarray(0, DISPLAY_ARG_CHARS)) {
      out +=
        byte >= 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c
          ? String.fromCharCode(byte)
          : `\\x${byte.toString(16).padStart(2, '0')}`;
    }
    return `"${out}"${more(value.length)}`;
  }
  const shown = text.slice(0, DISPLAY_ARG_CHARS);
  if (/^[\x21-\x7e]+$/.test(shown) && !/["'\\]/.test(shown) && shown === text)
    return shown;
  // Control characters are what this escapes, so the pattern names them.
  // eslint-disable-next-line no-control-regex
  const escaped = shown.replace(/[\\"\x00-\x1f\x7f]/g, (ch) => {
    if (ch === '\\') return '\\\\';
    if (ch === '"') return '\\"';
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    return `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
  return `"${escaped}"${more(text.length)}`;
}

function more(length: number): string {
  return length > DISPLAY_ARG_CHARS
    ? ` …(${length - DISPLAY_ARG_CHARS} more characters)`
    : '';
}

/** A key from its base64 ref, refused when empty or not base64. */
export function keyBytes(ref: string): Buffer {
  const bytes = keyFromRef(ref);
  if (bytes.length === 0 || bytes.toString('base64') !== ref) {
    throw new ChangeRefusedError('That key reference is not valid.');
  }
  return bytes;
}

function list<T>(items: readonly T[], what: string): readonly T[] {
  if (items.length === 0)
    throw new ChangeRefusedError(`Name at least one ${what}.`);
  if (items.length > MAX_KEYS_PER_CHANGE) {
    throw new ChangeRefusedError(
      `At most ${MAX_KEYS_PER_CHANGE} ${what}s at a time.`,
    );
  }
  return items;
}

function ttlSeconds(ttl: number): string {
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) {
    throw new ChangeRefusedError(
      'The expiry is a whole number of seconds, at least 1 and at most ten years.',
    );
  }
  return String(ttl);
}

function commandFor(change: KeyChange): {
  argv: Array<string | Buffer>;
  count: KeyReplyCount;
} {
  switch (change.kind) {
    case 'key.set': {
      const argv: Array<string | Buffer> = [
        'SET',
        keyBytes(change.ref),
        change.value,
      ];
      // SET clears an expiry unless told to keep it (KEEPTTL, Redis 6.0+).
      if (change.ttl === 'keep') argv.push('KEEPTTL');
      else if (change.ttl !== 'none') argv.push('EX', ttlSeconds(change.ttl));
      return { argv, count: 'one' };
    }
    case 'key.expire':
      return change.ttl === 'none'
        ? { argv: ['PERSIST', keyBytes(change.ref)], count: 'reply' }
        : {
            argv: ['EXPIRE', keyBytes(change.ref), ttlSeconds(change.ttl)],
            count: 'reply',
          };
    case 'key.rename': {
      const from = keyBytes(change.ref);
      const to = keyBytes(change.newRef);
      if (from.equals(to))
        throw new ChangeRefusedError('That is the same name.');
      // RENAMENX: never overwrite a key that already has the new name.
      return { argv: ['RENAMENX', from, to], count: 'renamenx' };
    }
    case 'key.delete': {
      const unique = [...new Set(list(change.refs, 'key'))];
      return { argv: ['DEL', ...unique.map(keyBytes)], count: 'reply' };
    }
    case 'key.hashSet':
      return {
        argv: ['HSET', keyBytes(change.ref), change.field, change.value],
        count: 'one',
      };
    case 'key.hashDelete':
      return {
        argv: ['HDEL', keyBytes(change.ref), ...list(change.fields, 'field')],
        count: 'nonzero',
      };
    case 'key.listPush':
      return {
        argv: [
          change.end === 'head' ? 'LPUSH' : 'RPUSH',
          keyBytes(change.ref),
          change.value,
        ],
        count: 'one',
      };
    case 'key.listSet':
      if (!Number.isSafeInteger(change.index)) {
        throw new ChangeRefusedError('The list position is a whole number.');
      }
      return {
        argv: [
          'LSET',
          keyBytes(change.ref),
          String(change.index),
          change.value,
        ],
        count: 'one',
      };
    case 'key.setAdd':
    case 'key.setRemove':
      return {
        argv: [
          change.kind === 'key.setAdd' ? 'SADD' : 'SREM',
          keyBytes(change.ref),
          ...list(change.members, 'member'),
        ],
        count: 'nonzero',
      };
    case 'key.zsetAdd':
      if (!Number.isFinite(change.score)) {
        throw new ChangeRefusedError('The score is a number.');
      }
      // CH: the reply counts a member whose score changed, not only new ones.
      return {
        argv: [
          'ZADD',
          keyBytes(change.ref),
          'CH',
          String(change.score),
          change.member,
        ],
        count: 'nonzero',
      };
    case 'key.zsetRemove':
      return {
        argv: ['ZREM', keyBytes(change.ref), ...list(change.members, 'member')],
        count: 'nonzero',
      };
  }
}

/**
 * The Redis command for a change, as argv (keys as bytes), the text the
 * preview shows, and what the audit log keeps (the command's name with
 * every argument as ?).
 */
export function buildKeyCommand(change: KeyChange): BuiltKeyCommand {
  const { argv, count } = commandFor(change);
  const name = String(argv[0]);
  const classification = classifyRedisCommand([name]);
  return {
    argv,
    count,
    statement: argv.map(quoteArg).join(' '),
    destructive: classification.destructive,
    ...(classification.reason ? { reason: classification.reason } : {}),
    audited: redactCommand([name, ...argv.slice(1).map(() => '?')]),
  };
}

/** The number of keys a change touched, from Redis's reply. */
export function keysChanged(count: KeyReplyCount, reply: unknown): number {
  const n = typeof reply === 'number' ? reply : Number(reply);
  switch (count) {
    case 'one':
      return 1;
    case 'reply':
      return Number.isFinite(n) ? n : 0;
    case 'nonzero':
      return n > 0 ? 1 : 0;
    case 'renamenx':
      if (n !== 1) {
        throw new ChangeRefusedError(
          'A key with the new name already exists, so nothing was renamed.',
        );
      }
      return 1;
  }
}
