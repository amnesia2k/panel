/**
 * Memcached's text protocol, the parts the panel uses: the replies to
 * stats, get, version, lru_crawler metadump and the storage commands. Kept
 * pure so it is tested without a server, and so the panel needs no client
 * library for it.
 */

export class MemcachedReplyError extends Error {
  override readonly name = 'MemcachedReplyError';
}

/** The reply is complete when it ends with one of these lines. */
export function replyComplete(buffer: Buffer, kind: 'multi' | 'line'): boolean {
  const text = buffer.toString('latin1');
  if (
    /(^|\r\n)(ERROR|CLIENT_ERROR [^\r\n]*|SERVER_ERROR [^\r\n]*)\r\n$/.test(
      text,
    )
  )
    return true;
  if (kind === 'line') return text.endsWith('\r\n');
  // metadump ends its lines with a bare \n, other replies with \r\n.
  return text === 'END\r\n' || /\nEND\r\n$/.test(text);
}

function failIfError(text: string): void {
  const match =
    /(?:^|\r\n)(ERROR|CLIENT_ERROR [^\r\n]*|SERVER_ERROR [^\r\n]*)\r\n$/.exec(
      text,
    );
  if (match) throw new MemcachedReplyError(match[1] ?? 'ERROR');
}

/** STAT name value lines, until END. */
export function parseStats(reply: Buffer): Record<string, string> {
  const text = reply.toString('utf8');
  failIfError(text);
  const stats: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trimEnd();
    const match = /^STAT (\S+) (.*)$/.exec(line);
    if (match?.[1]) stats[match[1]] = match[2] ?? '';
  }
  return stats;
}

export interface MemcachedItem {
  key: string;
  flags: number;
  value: Buffer;
}

/** VALUE key flags bytes [cas], the data, then END. Data is read by length, so it may hold anything. */
export function parseGet(reply: Buffer): MemcachedItem[] {
  failIfError(reply.toString('latin1'));
  const items: MemcachedItem[] = [];
  let offset = 0;
  while (offset < reply.length) {
    const lineEnd = reply.indexOf('\r\n', offset, 'latin1');
    if (lineEnd === -1) break;
    const line = reply.toString('utf8', offset, lineEnd);
    if (line === 'END') break;
    const match = /^VALUE (\S+) (\d+) (\d+)(?: \d+)?$/.exec(line);
    if (!match)
      throw new MemcachedReplyError(`Unexpected reply: ${line.slice(0, 100)}`);
    const bytes = Number(match[3]);
    const start = lineEnd + 2;
    items.push({
      key: match[1] ?? '',
      flags: Number(match[2]),
      value: reply.subarray(start, start + bytes),
    });
    offset = start + bytes + 2;
  }
  return items;
}

export interface MetadumpEntry {
  key: string;
  /** Unix time it expires, or -1 for never. */
  exp: number;
  size: number;
}

/** key=… exp=… la=… … lines (keys URL-encoded), until END. */
export function parseMetadump(reply: Buffer): MetadumpEntry[] {
  const text = reply.toString('utf8');
  failIfError(text);
  const entries: MetadumpEntry[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trimEnd();
    if (!line.startsWith('key=')) continue;
    const fields = new Map<string, string>();
    for (const part of line.split(' ')) {
      const eq = part.indexOf('=');
      if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1));
    }
    let key = fields.get('key') ?? '';
    try {
      key = decodeURIComponent(key);
    } catch {
      // Keep it as the server wrote it.
    }
    entries.push({
      key,
      exp: Number(fields.get('exp') ?? -1),
      size: Number(fields.get('size') ?? 0),
    });
  }
  return entries;
}

/** Memcached keys are at most 250 bytes, with no spaces or control characters. */
export function checkKey(key: string): void {
  if (key === '' || Buffer.byteLength(key) > 250 || /[\s\p{Cc}]/u.test(key)) {
    throw new MemcachedReplyError(
      'A Memcached key is 1 to 250 characters with no spaces or control characters.',
    );
  }
}

/** Glob match for the key browser's pattern (* and ?), the way Redis's MATCH works. */
export function globMatch(pattern: string, key: string): boolean {
  if (pattern === '' || pattern === '*') return true;
  const regex = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
    's',
  );
  return regex.test(key);
}

/** A get reply is complete once every VALUE's data (read by its length) is followed by END. */
export function getComplete(buffer: Buffer): boolean {
  const text = buffer.toString('latin1');
  if (/^(ERROR|CLIENT_ERROR [^\r\n]*|SERVER_ERROR [^\r\n]*)\r\n$/.test(text))
    return true;
  let offset = 0;
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset, 'latin1');
    if (lineEnd === -1) return false;
    const line = buffer.toString('latin1', offset, lineEnd);
    if (line === 'END') return lineEnd + 2 === buffer.length;
    const match = /^VALUE \S+ \d+ (\d+)/.exec(line);
    if (!match) return true; // malformed: let the parser say so
    offset = lineEnd + 2 + Number(match[1]) + 2;
  }
  return false;
}
