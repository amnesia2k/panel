import { MAX_OPEN_POOLS, POOL_IDLE_MS } from '../databases.constants';
import type { DatabaseEngine } from '../engines/database-engine';
import { DatabasePoolsService } from './database-pools.service';

function fakeEngine() {
  const closed: unknown[] = [];
  const engine = {
    label: 'Fake',
    close: (pool: unknown) => {
      closed.push(pool);
      return Promise.resolve();
    },
  } as unknown as DatabaseEngine;
  return { engine, closed };
}

describe('DatabasePoolsService', () => {
  let pools: DatabasePoolsService;
  beforeEach(() => {
    pools = new DatabasePoolsService();
  });
  afterEach(() => pools.onModuleDestroy());

  it('opens a pool once and reuses it', async () => {
    const { engine } = fakeEngine();
    const open = jest.fn(() => Promise.resolve({ id: 1 }));
    await Promise.all([
      pools.use('a', 'a', engine, open, () => Promise.resolve()),
      pools.use('a', 'a', engine, open, () => Promise.resolve()),
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(pools.size).toBe(1);
  });

  it('closes idle pools after the idle time, but not busy ones', async () => {
    const { engine, closed } = fakeEngine();
    await pools.use(
      'idle',
      'c1',
      engine,
      () => Promise.resolve('idle'),
      () => Promise.resolve(),
    );
    let release: () => void = () => undefined;
    const busy = pools.use(
      'busy',
      'c2',
      engine,
      () => Promise.resolve('busy'),
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    await new Promise((resolve) => setImmediate(resolve));
    await pools.sweep(Date.now() + POOL_IDLE_MS + 1);
    expect(closed).toEqual(['idle']);
    release();
    await busy;
  });

  it('closes the least recently used pool past the limit', async () => {
    const { engine, closed } = fakeEngine();
    for (let i = 0; i <= MAX_OPEN_POOLS; i += 1) {
      await pools.use(
        `k${i}`,
        `c${i}`,
        engine,
        () => Promise.resolve(`p${i}`),
        () => Promise.resolve(),
      );
    }
    expect(pools.size).toBe(MAX_OPEN_POOLS);
    expect(closed).toEqual(['p0']);
  });

  it('closes every pool of an edited connection', async () => {
    const { engine, closed } = fakeEngine();
    await pools.use(
      'c1:a',
      'c1',
      engine,
      () => Promise.resolve('a'),
      () => Promise.resolve(),
    );
    await pools.use(
      'c1:b',
      'c1',
      engine,
      () => Promise.resolve('b'),
      () => Promise.resolve(),
    );
    await pools.use(
      'c2',
      'c2',
      engine,
      () => Promise.resolve('c'),
      () => Promise.resolve(),
    );
    await pools.closeConnection('c1');
    expect(closed.sort()).toEqual(['a', 'b']);
    expect(pools.size).toBe(1);
  });
});
