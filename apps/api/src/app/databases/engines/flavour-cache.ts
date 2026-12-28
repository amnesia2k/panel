import type { EngineFlavour } from '../domain/flavour';

/**
 * One flavour check per pool: the version string doesn't change while a
 * pool is open, and a reconnect after an upgrade opens a new pool. A
 * failed check is forgotten, so the next request tries again.
 */
export class FlavourCache<Pool extends object> {
  private readonly known = new WeakMap<Pool, Promise<EngineFlavour>>();

  get(
    pool: Pool,
    detect: () => Promise<EngineFlavour>,
  ): Promise<EngineFlavour> {
    const cached = this.known.get(pool);
    if (cached) return cached;
    const pending = detect();
    this.known.set(pool, pending);
    pending.catch(() => this.known.delete(pool));
    return pending;
  }
}
