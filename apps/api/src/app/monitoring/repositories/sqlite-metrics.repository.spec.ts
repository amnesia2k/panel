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
});
