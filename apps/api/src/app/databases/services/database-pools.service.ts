import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  MAX_OPEN_POOLS,
  POOL_IDLE_MS,
  POOL_SWEEP_MS,
} from '../databases.constants';
import type { EngineBase } from '../engines/database-engine';

/** Something to close after the pool itself (an SSH tunnel under it). */
export type PoolCleanup = () => Promise<void>;

/** Given to `open`: registers what closes with the pool. */
export type OnPoolClose = (cleanup: PoolCleanup) => void;

interface OpenPool {
  connectionId: string;
  engine: EngineBase;
  pool: unknown;
  cleanups: PoolCleanup[];
  lastUsed: number;
  /** Requests using it right now: never closed under them. */
  inUse: number;
}

/**
 * Database pools, opened on first use and closed after POOL_IDLE_MS idle,
 * at most MAX_OPEN_POOLS at once (each holds up to POOL_MAX_CONNECTIONS):
 * an idle panel holds no database connections, and a busy one stays
 * inside the API's memory budget (PLAN.md 2.4).
 */
@Injectable()
export class DatabasePoolsService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabasePoolsService.name);
  private readonly pools = new Map<string, OpenPool>();
  private readonly opening = new Map<string, Promise<OpenPool>>();
  private readonly sweeper: NodeJS.Timeout;

  constructor() {
    this.sweeper = setInterval(() => void this.sweep(), POOL_SWEEP_MS);
    this.sweeper.unref();
  }

  /**
   * Runs `work` with the pool for this key, opening it with `open` when
   * there is none. The pool can't be closed while work runs. `open` may
   * register cleanups (a tunnel), run after the pool closes.
   */
  async use<T>(
    key: string,
    connectionId: string,
    engine: EngineBase,
    open: (onClose: OnPoolClose) => Promise<unknown>,
    work: (pool: unknown) => Promise<T>,
  ): Promise<T> {
    const entry = await this.get(key, connectionId, engine, open);
    entry.inUse += 1;
    entry.lastUsed = Date.now();
    try {
      return await work(entry.pool);
    } finally {
      entry.inUse -= 1;
      entry.lastUsed = Date.now();
    }
  }

  private async get(
    key: string,
    connectionId: string,
    engine: EngineBase,
    open: (onClose: OnPoolClose) => Promise<unknown>,
  ): Promise<OpenPool> {
    const existing = this.pools.get(key);
    if (existing) return existing;
    const pending = this.opening.get(key);
    if (pending) return pending;
    const promise = (async () => {
      await this.makeRoom();
      const cleanups: PoolCleanup[] = [];
      const entry: OpenPool = {
        connectionId,
        engine,
        pool: await open((cleanup) => cleanups.push(cleanup)),
        cleanups,
        lastUsed: Date.now(),
        inUse: 0,
      };
      this.pools.set(key, entry);
      return entry;
    })();
    this.opening.set(key, promise);
    try {
      return await promise;
    } finally {
      this.opening.delete(key);
    }
  }

  /** Closes the least recently used idle pool when the limit is reached. */
  private async makeRoom(): Promise<void> {
    if (this.pools.size < MAX_OPEN_POOLS) return;
    const idle = [...this.pools.entries()]
      .filter(([, entry]) => entry.inUse === 0)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
    if (idle) await this.closeKey(idle[0]);
  }

  /** Closes every pool of a connection (it was edited or deleted). */
  async closeConnection(connectionId: string): Promise<void> {
    const keys = [...this.pools.entries()]
      .filter(([, entry]) => entry.connectionId === connectionId)
      .map(([key]) => key);
    await Promise.all(keys.map((key) => this.closeKey(key)));
  }

  private async closeKey(key: string): Promise<void> {
    const entry = this.pools.get(key);
    if (!entry) return;
    this.pools.delete(key);
    try {
      await entry.engine.close(entry.pool);
    } catch {
      this.logger.warn(`A ${entry.engine.label} pool didn't close cleanly.`);
    }
    for (const cleanup of entry.cleanups) {
      await cleanup().catch(() =>
        this.logger.warn(
          `A ${entry.engine.label} tunnel didn't close cleanly.`,
        ),
      );
    }
  }

  async sweep(now = Date.now()): Promise<void> {
    const stale = [...this.pools.entries()]
      .filter(
        ([, entry]) =>
          entry.inUse === 0 && now - entry.lastUsed >= POOL_IDLE_MS,
      )
      .map(([key]) => key);
    await Promise.all(stale.map((key) => this.closeKey(key)));
  }

  /** How many pools are open (tests, and the memory figures in PLAN.md 2.4). */
  get size(): number {
    return this.pools.size;
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.sweeper);
    await Promise.all([...this.pools.keys()].map((key) => this.closeKey(key)));
  }
}
