import { BlockList, isIP } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ErrorCodes } from '../common/exceptions/error-codes.enum';

/**
 * Parses access.ip_allowlist entries ("203.0.113.7", "10.0.0.0/8",
 * "2001:db8::/32"). Throws on the first invalid entry, so a typo stops the
 * config from loading instead of silently allowing everyone.
 */
export function buildAllowlist(entries: readonly string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [address, prefixText, extra] = entry.split('/');
    const family = isIP(address ?? '');
    if (!family || extra !== undefined)
      throw new Error(`not an IP or CIDR: ${entry}`);
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (prefixText === undefined) {
      list.addAddress(address!, type);
      continue;
    }
    const prefix = Number(prefixText);
    const max = family === 4 ? 32 : 128;
    if (!/^\d+$/.test(prefixText) || prefix > max)
      throw new Error(`bad prefix length: ${entry}`);
    list.addSubnet(address!, prefix, type);
  }
  return list;
}

/** Whether ip (as Fastify reports it) is allowed. IPv4-mapped IPv6 counts as IPv4. */
export function isAllowed(list: BlockList, ip: string): boolean {
  const mapped = ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
  const family = isIP(mapped);
  if (!family) return false;
  return list.check(mapped, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * The allowlist in force. Settings › Access changes it while the panel
 * runs (the helper rewrites the config file, then this swaps), so the
 * request hook reads it on every request instead of capturing it once.
 */
export class LiveAllowlist {
  private list: BlockList;
  private current: readonly string[];

  constructor(entries: readonly string[]) {
    this.list = buildAllowlist(entries);
    this.current = [...entries];
  }

  get entries(): readonly string[] {
    return this.current;
  }

  /** Throws on an invalid entry, leaving the old list in force. */
  set(entries: readonly string[]): void {
    this.list = buildAllowlist(entries);
    this.current = [...entries];
  }

  /** Empty list: everyone. */
  allows(ip: string): boolean {
    return this.current.length === 0 || isAllowed(this.list, ip);
  }
}

/**
 * Rejects requests from outside the allowlist before routing, so a blocked
 * client reaches neither the login form nor the API. Empty list: no check.
 */
export function registerIpAllowlist(
  app: NestFastifyApplication,
  allowlist: LiveAllowlist,
): void {
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, reply, done) => {
      if (allowlist.allows(request.ip)) return done();
      void reply.code(403).send({
        status: 'error',
        message: 'Access from your IP address is not allowed.',
        data: {
          statusCode: 403,
          code: ErrorCodes.IP_NOT_ALLOWED,
          timestamp: new Date().toISOString(),
          path: request.url.split('?')[0],
        },
      });
    });
}
