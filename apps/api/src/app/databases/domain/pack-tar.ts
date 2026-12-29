import { DriverPackError } from './driver-packs';

/** Tar works in 512-byte blocks. */
const BLOCK = 512;
/** A pack holds a driver and its dependencies: a few thousand files at most. */
export const MAX_PACK_ENTRIES = 20_000;
/** Unpacked, the largest pack (tedious with Azure's identity libraries) is ~20 MB. */
export const MAX_PACK_UNPACKED_BYTES = 256 * 1024 * 1024;

export interface PackEntry {
  /** Relative to the pack's root, '/'-separated, checked. */
  path: string;
  kind: 'file' | 'dir';
  /** File bytes (empty for a directory). */
  data: Buffer;
  /** Executable bit set in the archive. */
  executable: boolean;
}

function refuse(message: string): never {
  throw new DriverPackError('refused', `The driver pack is malformed: ${message}`);
}

function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8');
}

function octal(block: Buffer, start: number, length: number): number {
  const text = field(block, start, length).trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) refuse('a header has a bad number in it.');
  return parseInt(text, 8);
}

/** pax records: "<len> key=value\n". Only the path matters here. */
function paxPath(data: Buffer): string | undefined {
  let rest = data.toString('utf8');
  let path: string | undefined;
  while (rest.length > 0) {
    const space = rest.indexOf(' ');
    const length = Number(rest.slice(0, space));
    if (space <= 0 || !Number.isInteger(length) || length <= space) break;
    const record = rest.slice(space + 1, length - 1);
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') path = record.slice(eq + 1);
    rest = rest.slice(length);
  }
  return path;
}

/**
 * A path inside the pack: relative, no `..`, no empty parts, and only
 * pack.json or something under node_modules/. Nothing else belongs in a
 * pack, and anything else could land outside its folder.
 */
export function checkPackPath(raw: string): string {
  const path = raw.replace(/^\.\//, '').replace(/\/+$/, '');
  if (path === '' || path === '.') return '';
  const parts = path.split('/');
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0') ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  ) {
    refuse(`${raw} is outside the pack's folder.`);
  }
  if (path !== 'pack.json' && parts[0] !== 'node_modules') {
    refuse(`${raw} doesn't belong in a driver pack.`);
  }
  const name = parts[parts.length - 1] ?? '';
  // Same rule as the release itself (installer/release/Dockerfile): no
  // compiled native module ever runs on a user's server.
  if (name.endsWith('.node') || name === 'binding.gyp') {
    refuse(`${raw} is a native module, which the panel never runs.`);
  }
  return path;
}

/**
 * Reads an (uncompressed) tar archive into checked entries. Regular files
 * and directories only: links, devices and FIFOs are refused, so nothing
 * in a pack can point outside it. Long names come as pax or GNU headers.
 */
export function readPackTar(tar: Buffer): PackEntry[] {
  const entries: PackEntry[] = [];
  let offset = 0;
  let longName: string | undefined;
  let total = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const stored = octal(header, 148, 8);
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1)
      sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
    if (sum !== stored) refuse('a header checksum is wrong.');

    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = offset + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) refuse('it ends part way through a file.');
    const data = tar.subarray(dataStart, dataEnd);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {
      longName = paxPath(data) ?? longName;
      continue;
    }
    if (type === 'L') {
      longName = field(data, 0, data.length);
      continue;
    }
    if (type === 'g') continue;

    const prefix = field(header, 345, 155);
    const name = field(header, 0, 100);
    const rawPath = longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = undefined;

    if (type !== '0' && type !== '\0' && type !== '5') {
      refuse(`${rawPath} is a link or a special file; packs hold plain files only.`);
    }
    const path = checkPackPath(rawPath);
    if (path === '') continue;
    total += size;
    if (total > MAX_PACK_UNPACKED_BYTES) refuse('it is far larger than any driver.');
    if (entries.length >= MAX_PACK_ENTRIES) refuse('it has too many files.');
    entries.push({
      path,
      kind: type === '5' ? 'dir' : 'file',
      data: type === '5' ? Buffer.alloc(0) : Buffer.from(data),
      executable: (octal(header, 100, 8) & 0o111) !== 0,
    });
  }
  if (!entries.some((entry) => entry.path === 'pack.json')) {
    refuse('it has no pack.json.');
  }
  return entries;
}
