/**
 * `trust proxy` decides what `req.ip` is, and req.ip keys every rate limit,
 * audit row and sign-in risk check.
 *
 * NEVER `true`: that trusts every hop, so the leftmost X-Forwarded-For entry,
 * which the client writes, becomes their IP, and anyone can pick their own
 * address and step around per-IP limits.
 *
 * Default trusts only proxies on private networks (Nginx on the box, the k8s
 * ingress, Docker bridge). Override with TRUST_PROXY (a hop count or a
 * comma-separated list) when the topology changes, e.g. Cloudflare in front.
 */
export const DEFAULT_TRUST_PROXY = 'loopback, linklocal, uniquelocal';

export function parseTrustProxy(value: string | undefined): number | string {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_TRUST_PROXY;
  if (trimmed === 'true') {
    throw new Error(
      'TRUST_PROXY=true is not allowed: it lets clients choose their own IP.',
    );
  }
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

/**
 * Fastify's typings take a hop count only as a function, so a number from
 * parseTrustProxy becomes "trust the first N hops".
 */
export function toFastifyTrustProxy(
  value: number | string,
): string | ((address: string, hop: number) => boolean) {
  if (typeof value === 'string') return value;
  return (_address, hop) => hop < value;
}
