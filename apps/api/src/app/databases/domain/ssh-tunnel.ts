import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import {
  classifyAddress,
  NetworkRefusedError,
  unmapIpv4,
} from './network-guard';

/**
 * SSH tunnel connections (PLAN.md 5.9.5): the panel logs in to a jump host
 * with a key and forwards the database connection through it, like
 * `ssh -L` does by hand. These are the parts with no I/O: host key
 * fingerprints, the network guard for the target as the jump host sees
 * it, and reading `getent hosts` from the jump host.
 */

/** The usual SSH port. */
export const DEFAULT_SSH_PORT = 22;

/** OpenSSH's own form: "SHA256:" and the unpadded base64 of the key's SHA-256. */
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

/** The fingerprint `ssh-keygen -lf` prints for the same key. */
export function fingerprintOf(publicKey: Buffer): string {
  return `SHA256:${createHash('sha256').update(publicKey).digest('base64').replace(/=+$/, '')}`;
}

export function isFingerprint(value: string): boolean {
  return FINGERPRINT.test(value);
}

/** Compares in constant time; a different length is simply different. */
export function sameFingerprint(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The fingerprint of a public key line ("ssh-ed25519 AAAA… comment"), as
 * in /etc/ssh/ssh_host_ed25519_key.pub; null when it isn't one.
 */
export function fingerprintOfPublicKeyLine(line: string): string | null {
  const blob = line.trim().split(/\s+/)[1];
  if (!blob || !/^[A-Za-z0-9+/]+={0,2}$/.test(blob)) return null;
  return fingerprintOf(Buffer.from(blob, 'base64'));
}

/** Names cloud providers give their metadata service, refused like its address. */
const METADATA_NAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
  'instance-data.ec2.internal',
]);

/**
 * A name safe to hand to `getent hosts` on the jump host: letters,
 * digits, dots and dashes, never starting with a dash (an option).
 */
export function isPlainHostname(name: string): boolean {
  return (
    name.length <= 253 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(name)
  );
}

/**
 * The network guard for the database behind a jump host. Its private and
 * loopback addresses are what a tunnel is for (localhost there is the
 * jump host's own database), and they sit on the jump host's network,
 * not this server's. Its cloud metadata service is still refused: it
 * holds the jump host's credentials. Link-local, unspecified and
 * multicast addresses are no database.
 */
export function checkTunnelTargetAddress(raw: string): string {
  const address = unmapIpv4(raw);
  const kind = classifyAddress(address);
  if (kind === 'metadata')
    throw new NetworkRefusedError(
      `${address} is the cloud provider's metadata service, which holds the jump host's credentials. The panel never connects to it.`,
    );
  if (kind === 'link-local' || kind === 'unspecified' || kind === 'multicast')
    throw new NetworkRefusedError(
      `${address} is not an address a database listens on.`,
    );
  return address;
}

/** Checks a target name before it is resolved, or when it can't be. */
export function checkTunnelTargetName(host: string): void {
  const name = host
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  if (name === '') throw new NetworkRefusedError('Enter the database host.');
  if (isIP(name) !== 0) {
    checkTunnelTargetAddress(name);
    return;
  }
  if (METADATA_NAMES.has(name.replace(/\.$/, '')))
    throw new NetworkRefusedError(
      `${name} is the cloud provider's metadata service. The panel never connects to it.`,
    );
  if (!isPlainHostname(name))
    throw new NetworkRefusedError(`${name.slice(0, 50)} is not a host name.`);
}

/**
 * `getent hosts <name>` prints "ADDRESS  name aliases…" per line. Lines
 * that don't start with an address (a forced command's banner) are
 * ignored, so a jump host that can't run it simply yields none.
 */
export function parseGetentHosts(output: string): string[] {
  const addresses: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const first = line.trim().split(/\s+/)[0] ?? '';
    if (isIP(first) !== 0 && !addresses.includes(first)) addresses.push(first);
  }
  return addresses;
}

/** What failed on the way through the jump host, for the page to say. */
export type TunnelFailure =
  | 'host_key_changed'
  | 'auth_failed'
  | 'unreachable'
  | 'forward_refused'
  | 'bad_key';

export class SshTunnelError extends Error {
  override readonly name = 'SshTunnelError';

  constructor(
    readonly failure: TunnelFailure,
    message: string,
    /** The jump host's fingerprint, when it was seen (a changed key). */
    readonly seenHostKey = '',
  ) {
    super(message);
  }
}

/** The private key, as pasted: an OpenSSH or PEM private key, never the .pub line. */
export function checkPrivateKeyText(text: string): void {
  const trimmed = text.trim();
  if (/^(ssh-|ecdsa-|sk-)/.test(trimmed))
    throw new SshTunnelError(
      'bad_key',
      'That is a public key (the .pub file). The panel needs the private key, the file without .pub; the public one goes in authorized_keys on the jump host.',
    );
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(trimmed))
    throw new SshTunnelError(
      'bad_key',
      'Paste the whole private key, from -----BEGIN … PRIVATE KEY----- to its END line.',
    );
}
