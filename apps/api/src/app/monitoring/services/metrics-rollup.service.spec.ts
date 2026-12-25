import type { MetricsRepository } from '../repositories/metrics.repository';
import { MetricsRollupService } from './metrics-rollup.service';

const FIVE_MIN = 300_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function fakeRepo() {
  const rollUps: [number, number, number, number][] = [];
  const deletes: [number, number][] = [];
  const repo = {
    rollUp: (r: number, s: number, from: number, to: number) => {
      rollUps.push([r, s, from, to]);
    },
    deleteRollupsBefore: (r: number, before: number) => {
      deletes.push([r, before]);
      return 0;
    },
  } as unknown as MetricsRepository;
  return { repo, rollUps, deletes };
}

describe('MetricsRollupService', () => {
  it('catches up over the whole source on its first run, then only the newest buckets', () => {
    const { repo, rollUps, deletes } = fakeRepo();
    const service = new MetricsRollupService(repo);
    const now = 40 * DAY + 7 * 60_000;
    service.now = () => now;

    service.run();
    const fiveMinEnd = Math.floor(now / FIVE_MIN) * FIVE_MIN;
    const hourEnd = Math.floor(now / HOUR) * HOUR;
    expect(rollUps).toEqual([
      [FIVE_MIN, 60_000, fiveMinEnd - DAY, fiveMinEnd],
      [HOUR, FIVE_MIN, hourEnd - 7 * DAY, hourEnd],
    ]);
    expect(deletes).toEqual([
      [FIVE_MIN, now - 7 * DAY],
      [HOUR, now - 30 * DAY],
    ]);

    rollUps.length = 0;
    service.run();
    expect(rollUps[0]).toEqual([
      FIVE_MIN,
      60_000,
      fiveMinEnd - 3 * FIVE_MIN,
      fiveMinEnd,
    ]);
    expect(rollUps[1]).toEqual([HOUR, FIVE_MIN, hourEnd - 3 * HOUR, hourEnd]);
  });
});
