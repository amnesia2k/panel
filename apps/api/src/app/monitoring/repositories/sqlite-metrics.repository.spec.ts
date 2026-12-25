import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import { HISTORY_METRICS, type HistoryMetric } from '../monitoring.constants';
import { SqliteMetricsRepository } from './sqlite-metrics.repository';

function values(value: number): Record<HistoryMetric, number> {
  return Object.fromEntries(HISTORY_METRICS.map((m) => [m, value])) as Record<
    HistoryMetric,
    number
  >;
}

function setup() {
  const db = new DatabaseSync(':memory:');
  migrate(db, MIGRATIONS);
  return { db, repo: new SqliteMetricsRepository(db) };
}

describe('SqliteMetricsRepository', () => {
  it('stores a point per metric and reads them back oldest first', () => {
    const { repo } = setup();
    repo.insert('local', 2_000, values(2));
    repo.insert('local', 1_000, values(1));
    const points = repo.findSince('local', 0);
    expect(points).toHaveLength(HISTORY_METRICS.length * 2);
    expect(points[0]).toEqual({ ts: 1_000, metric: 'cpu', value: 1 });
    expect(points.at(-1)?.ts).toBe(2_000);
  });

  it('reads only the range asked for, for one server', () => {
    const { repo } = setup();
    repo.insert('local', 1_000, values(1));
    repo.insert('local', 5_000, values(5));
    repo.insert('other', 5_000, values(9));
    const points = repo.findSince('local', 3_000);
    expect(new Set(points.map((p) => p.value))).toEqual(new Set([5]));
  });

  it('skips metrics this build does not know', () => {
    const { db, repo } = setup();
    db.prepare(
      "INSERT INTO metrics (server_id, ts, metric, value) VALUES ('local', 1, 'gpu', 3)",
    ).run();
    expect(repo.findSince('local', 0)).toEqual([]);
  });

  it('deletes points older than the cut-off', () => {
    const { repo } = setup();
    repo.insert('local', 1_000, values(1));
    repo.insert('local', 5_000, values(5));
    expect(repo.deleteBefore(3_000)).toBe(HISTORY_METRICS.length);
    expect(repo.findSince('local', 0).every((p) => p.ts === 5_000)).toBe(true);
  });

  it('averages minutes into 5-minute buckets, then those into hours', () => {
    const { repo } = setup();
    const FIVE_MIN = 300_000;
    const HOUR = 3_600_000;
    // Minutes 0-4 hold 1..5 (average 3); minute 5 starts the next bucket.
    for (let i = 0; i < 6; i++) repo.insert('local', i * 60_000, values(i + 1));
    repo.rollUp(FIVE_MIN, 60_000, 0, FIVE_MIN);
    const fives = repo.findRollupsSince('local', FIVE_MIN, 0);
    expect(fives.find((p) => p.metric === 'cpu')).toEqual({
      ts: 0,
      metric: 'cpu',
      value: 3,
    });
    // The open bucket (minute 5) is outside [from, to), so it isn't written.
    expect(new Set(fives.map((p) => p.ts))).toEqual(new Set([0]));

    repo.rollUp(HOUR, FIVE_MIN, 0, HOUR);
    const hours = repo.findRollupsSince('local', HOUR, 0);
    expect(hours.find((p) => p.metric === 'cpu')?.value).toBe(3);
    // Re-running replaces rather than duplicating.
    repo.rollUp(HOUR, FIVE_MIN, 0, HOUR);
    expect(repo.findRollupsSince('local', HOUR, 0)).toHaveLength(
      HISTORY_METRICS.length,
    );
  });

  it('deletes one tier past its retention, leaving the others', () => {
    const { repo } = setup();
    repo.insert('local', 0, values(1));
    repo.rollUp(300_000, 60_000, 0, 300_000);
    repo.rollUp(3_600_000, 300_000, 0, 3_600_000);
    expect(repo.deleteRollupsBefore(300_000, 1)).toBe(HISTORY_METRICS.length);
    expect(repo.findRollupsSince('local', 3_600_000, 0)).toHaveLength(
      HISTORY_METRICS.length,
    );
  });
});
