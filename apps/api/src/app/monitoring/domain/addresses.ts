import { BlockList, isIP } from 'node:net';
import { serverInterfaceNames } from './network';

/** One IP address on the server. */
export interface ServerAddress {
  address: string;
  family: 4 | 6;
  /** Reachable from the internet (not private, loopback or link-local). */
  isPublic: boolean;
}

/** What os.networkInterfaces() lists per interface (the fields used here). */
export interface InterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

/**
 * Ranges that are never reachable from the internet: RFC 1918 private,
 * carrier-grade NAT, loopback, link-local, IPv6 unique-local and docs.
 */
const NON_PUBLIC = new BlockList();
NON_PUBLIC.addSubnet('10.0.0.0', 8, 'ipv4');
NON_PUBLIC.addSubnet('172.16.0.0', 12, 'ipv4');
NON_PUBLIC.addSubnet('192.168.0.0', 16, 'ipv4');
NON_PUBLIC.addSubnet('100.64.0.0', 10, 'ipv4');
NON_PUBLIC.addSubnet('127.0.0.0', 8, 'ipv4');
NON_PUBLIC.addSubnet('169.254.0.0', 16, 'ipv4');
NON_PUBLIC.addSubnet('192.0.2.0', 24, 'ipv4');
NON_PUBLIC.addSubnet('fc00::', 7, 'ipv6');
NON_PUBLIC.addSubnet('fe80::', 10, 'ipv6');
NON_PUBLIC.addSubnet('::1', 128, 'ipv6');
NON_PUBLIC.addSubnet('2001:db8::', 32, 'ipv6');

/** Whether an address can be reached from the internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  return !NON_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * The server's addresses, public ones first. Only interfaces that carry the
 * server's own traffic are listed (see serverInterfaceNames): a Docker
 * bridge's address is internal to the server. On clouds
 * that NAT (AWS, GCP) the public address is not on any interface, so only
 * private ones may be listed.
 */
export function serverAddresses(
  interfaces: Readonly<Record<string, readonly InterfaceAddress[] | undefined>>,
  virtualNames: ReadonlySet<string>,
): ServerAddress[] {
  const counted = serverInterfaceNames(Object.keys(interfaces), virtualNames);
  const seen = new Set<string>();
  const addresses: ServerAddress[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!counted.has(name)) continue;
    for (const entry of entries ?? []) {
      if (entry.internal || seen.has(entry.address)) continue;
      seen.add(entry.address);
      const family = isIP(entry.address);
      if (family !== 4 && family !== 6) continue;
      addresses.push({
        address: entry.address,
        family,
        isPublic: isPublicAddress(entry.address),
      });
    }
  }
  return addresses.sort(
    (a, b) => Number(b.isPublic) - Number(a.isPublic) || a.family - b.family,
  );
}
