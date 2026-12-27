/**
 * Which console commands may run on a Redis or Valkey connection. The
 * server describes every command (COMMAND INFO: its flags and ACL
 * categories), so the decision follows the server's own description,
 * not a list of names that goes stale with each release. A short list of
 * names is still refused outright: they hold or change the connection the
 * panel shares between requests, or block it.
 */

export interface RedisCommandInfo {
  flags: string[];
  /** ACL categories such as @read, @dangerous (Redis 6 and later). */
  categories: string[];
}

export type GateVerdict = { ok: true } | { ok: false; reason: string };

/** Commands that are really a family (CONFIG GET, CLIENT LIST): their name is "config|get". */
const CONTAINERS = new Set([
  'acl',
  'client',
  'cluster',
  'command',
  'config',
  'debug',
  'function',
  'latency',
  'memory',
  'module',
  'object',
  'pubsub',
  'script',
  'slowlog',
  'xgroup',
  'xinfo',
]);

/** Refused whatever the mode, with why. */
const NEVER: Record<string, string> = {
  keys: 'KEYS walks every key at once and can freeze a busy server. Use the key browser, which uses SCAN.',
  monitor:
    "MONITOR streams every command for ever; it would hold the panel's connection.",
  subscribe:
    "Subscribing holds the panel's connection; use redis-cli over SSH for that.",
  psubscribe:
    "Subscribing holds the panel's connection; use redis-cli over SSH for that.",
  ssubscribe:
    "Subscribing holds the panel's connection; use redis-cli over SSH for that.",
  select:
    'Pick the database with the selector above the console instead of SELECT.',
  swapdb: "SWAPDB swaps whole databases; it isn't offered from the panel.",
  multi:
    'Transactions span several requests; the console runs one command at a time.',
  exec: 'Transactions span several requests; the console runs one command at a time.',
  discard:
    'Transactions span several requests; the console runs one command at a time.',
  watch:
    'Transactions span several requests; the console runs one command at a time.',
  unwatch:
    'Transactions span several requests; the console runs one command at a time.',
  auth: 'The connection logs in with its saved login; change it in the connection settings.',
  hello:
    'The connection logs in with its saved login; change it in the connection settings.',
  quit: 'The panel manages its own connections.',
  reset: 'The panel manages its own connections.',
  'client|reply': 'The panel manages its own connections.',
  'client|pause': 'Pausing clients would stop your apps too.',
  'client|kill':
    'Ending other clients comes with the Activity tab, previewed and audited.',
  shutdown: "Stopping the server isn't done from the console; use Services.",
  readonly: "Cluster read modes aren't used by the panel.",
  readwrite: "Cluster read modes aren't used by the panel.",
  wait: 'WAIT blocks the connection.',
  waitaof: 'WAITAOF blocks the connection.',
};

/** Server-level reads, allowed even though Redis files them under @admin or @dangerous. */
const ADMIN_READS = new Set([
  'info',
  'dbsize',
  'time',
  'lastsave',
  'role',
  'command',
  'command|info',
  'command|count',
  'command|docs',
  'command|list',
  'config|get',
  'slowlog|get',
  'slowlog|len',
  'client|list',
  'client|info',
  'client|id',
  'client|getname',
  'memory|usage',
  'memory|stats',
  'memory|doctor',
  'latency|latest',
  'latency|doctor',
  'object|encoding',
  'object|freq',
  'object|idletime',
  'object|refcount',
  'module|list',
  'acl|whoami',
  'acl|cat',
]);

/** The name COMMAND INFO and the rules know a command by: "get", or "config|get". */
export function commandName(args: readonly string[]): string {
  const main = (args[0] ?? '').toLowerCase();
  const sub = args[1];
  if (CONTAINERS.has(main) && sub !== undefined)
    return `${main}|${sub.toLowerCase()}`;
  return main;
}

/** Reads one entry of a COMMAND INFO reply (an array, or null for an unknown command). */
export function parseCommandInfo(entry: unknown): RedisCommandInfo | null {
  if (!Array.isArray(entry)) return null;
  const text = (value: unknown): string =>
    Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
  const flags = Array.isArray(entry[2]) ? entry[2].map(text) : [];
  const categories = Array.isArray(entry[6]) ? entry[6].map(text) : [];
  return {
    flags: flags.map((f) => f.toLowerCase()),
    categories: categories.map((c) => c.toLowerCase()),
  };
}

/**
 * Decides whether a command may run. Read-only connections run only
 * commands the server flags readonly; read-write ones also run writes,
 * but never anything in @admin or @dangerous (FLUSHALL, CONFIG SET,
 * DEBUG...): those need the typed confirmation that comes with 7.3.
 */
export function gateCommand(
  name: string,
  info: RedisCommandInfo | null,
  readOnly: boolean,
): GateVerdict {
  const never = NEVER[name] ?? NEVER[name.split('|')[0] ?? ''];
  if (never) return { ok: false, reason: never };
  if (!info) {
    return {
      ok: false,
      reason: `The server doesn't know the command "${name.toUpperCase().replaceAll('|', ' ')}".`,
    };
  }
  if (info.flags.includes('blocking')) {
    return {
      ok: false,
      reason:
        "Blocking commands would hold the panel's connection. Use the non-blocking form (LPOP rather than BLPOP).",
    };
  }
  if (ADMIN_READS.has(name)) return { ok: true };
  if (
    info.categories.includes('@admin') ||
    info.categories.includes('@dangerous')
  ) {
    return {
      ok: false,
      reason:
        "Redis marks this command as dangerous or admin-only, so the console doesn't run it. Use redis-cli over SSH if you really need it.",
    };
  }
  if (
    readOnly &&
    (!info.flags.includes('readonly') || info.flags.includes('write'))
  ) {
    return {
      ok: false,
      reason:
        'This connection runs read-only commands only. An admin can switch the connection to read-write, then run it after confirming their password.',
    };
  }
  return { ok: true };
}

/** A command for the history: its name and key, with the values left out. */
export function redactCommand(args: readonly string[]): string {
  const name = commandName(args);
  const words = name.split('|').map((w) => w.toUpperCase());
  const rest = args.length - words.length;
  return rest > 0
    ? `${words.join(' ')} ${Array(rest).fill('?').join(' ')}`
    : words.join(' ');
}
