import { BlockList, isIP } from 'node:net';

/**
 * What kind of address a database host resolves to. A connection form
 * that reaches any address is a way to probe the server's own network
 * and its cloud's metadata service (PLAN.md 5.9.5), so only public
 * addresses and this server itself pass without the admin allowing it.
 */
export type AddressKind =
  | 'loopback'
  | 'public'
  | 'private'
  | 'link-local'
  | 'metadata'
  | 'unspecified'
  | 'multicast';

function list(entries: ReadonlyArray<[string, number, 'ipv4' | 'ipv6']>) {
  const blocks = new BlockList();
  for (const [net, prefix, family] of entries)
    blocks.addSubnet(net, prefix, family);
  return blocks;
}

// Checked in this order: the metadata addresses sit inside link-local.
const METADATA = list([
  ['169.254.169.254', 32, 'ipv4'],
  ['169.254.170.2', 32, 'ipv4'], // AWS ECS task metadata
  ['fd00:ec2::254', 128, 'ipv6'],
]);
const LOOPBACK = list([
  ['127.0.0.0', 8, 'ipv4'],
  ['::1', 128, 'ipv6'],
]);
const UNSPECIFIED = list([
  ['0.0.0.0', 8, 'ipv4'],
  ['::', 128, 'ipv6'],
]);
const LINK_LOCAL = list([
  ['169.254.0.0', 16, 'ipv4'],
  ['fe80::', 10, 'ipv6'],
]);
const PRIVATE = list([
  ['10.0.0.0', 8, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'], // carrier-grade NAT, also Tailscale
  ['192.0.0.0', 24, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'], // benchmarking
  ['fc00::', 7, 'ipv6'],
]);
const MULTICAST = list([
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'], // reserved, incl. broadcast
  ['ff00::', 8, 'ipv6'],
]);

/** ::ffff:10.0.0.1 is 10.0.0.1: the IPv4 rules must apply to it. */
export function unmapIpv4(address: string): string {
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped?.[1]) return mapped[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return address;
}

export function classifyAddress(raw: string): AddressKind {
  const address = unmapIpv4(raw);
  const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (isIP(address) === 0) throw new Error('not an IP address');
  if (METADATA.check(address, family)) return 'metadata';
  if (LOOPBACK.check(address, family)) return 'loopback';
  if (UNSPECIFIED.check(address, family)) return 'unspecified';
  if (LINK_LOCAL.check(address, family)) return 'link-local';
  if (PRIVATE.check(address, family)) return 'private';
  if (MULTICAST.check(address, family)) return 'multicast';
  return 'public';
}

export interface ResolvedHost {
  /** The checked address: connect to this, never to the name again. */
  address: string;
  /** The name, for TLS certificate checks (servername); undefined for an IP. */
  servername?: string;
  /** This server (loopback): the panel's own databases. */
  local: boolean;
}

export class NetworkRefusedError extends Error {
  override readonly name = 'NetworkRefusedError';
}

export type Lookup = (
  host: string,
) => Promise<ReadonlyArray<{ address: string }>>;

const REFUSAL: Record<Exclude<AddressKind, 'public' | 'loopback'>, string> = {
  private:
    'is a private network address. Allow private addresses for this connection if the database is on your own network.',
  'link-local':
    'is a link-local address. Allow private addresses for this connection if you really mean it.',
  metadata:
    "is the cloud provider's metadata service, which holds the server's credentials. The panel never connects to it.",
  unspecified: 'is not an address the panel can connect to.',
  multicast: 'is not an address the panel can connect to.',
};

/**
 * Resolves the host once and checks every address it resolves to (a name
 * with one public and one private address is refused). The caller then
 * connects to `address`, so the name can't point somewhere else between
 * this check and the connection (DNS rebinding).
 */
export async function resolveDatabaseHost(
  host: string,
  allowPrivate: boolean,
  lookup: Lookup,
): Promise<ResolvedHost> {
  const name = host.trim().replace(/^\[|\]$/g, '');
  if (name === '') throw new NetworkRefusedError('Enter a host.');
  const isLiteral = isIP(name) !== 0;
  let addresses: string[];
  if (isLiteral) {
    addresses = [name];
  } else {
    let found: ReadonlyArray<{ address: string }>;
    try {
      found = await lookup(name);
    } catch {
      throw new NetworkRefusedError(`${name} couldn't be found (DNS).`);
    }
    addresses = found.map((entry) => entry.address);
    if (addresses.length === 0)
      throw new NetworkRefusedError(`${name} couldn't be found (DNS).`);
  }

  let local = true;
  for (const address of addresses) {
    const kind = classifyAddress(address);
    if (kind === 'loopback') continue;
    local = false;
    if (kind === 'public') continue;
    // Metadata is never allowed, even with private addresses on.
    if (kind === 'private' || kind === 'link-local') {
      if (allowPrivate) continue;
    }
    throw new NetworkRefusedError(`${unmapIpv4(address)} ${REFUSAL[kind]}`);
  }
  return {
    address: unmapIpv4(addresses[0] ?? ''),
    servername: isLiteral ? undefined : name,
    local,
  };
}
