import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { DATABASE } from '../../../db/database';
import type { MetricPoint } from '../domain/history-series';
import { HISTORY_METRICS, type HistoryMetric } from '../monitoring.constants';
import type { MetricsRepository } from './metrics.repository';

const KNOWN_METRICS: ReadonlySet<string> = new Set(HISTORY_METRICS);

function isHistoryMetric(value: unknown): value is HistoryMetric {
  return typeof value === 'string' && KNOWN_METRICS.has(value);
}

/** Metric history in the panel's SQLite file. Every query is parameterized. */
@Injectable()
export class SqliteMetricsRepository implements MetricsRepository {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  insert(
    serverId: string,
    ts: number,
    values: Readonly<Record<HistoryMetric, number>>,
  ): void {
    const statement = this.db.prepare(
      'INSERT OR REPLACE INTO metrics (server_id, ts, metric, value) VALUES (?, ?, ?, ?)',
    );
    // One transaction per minute's points: one fsync instead of eight.
    this.db.exec('BEGIN');
    try {
      for (const metric of HISTORY_METRICS) {
        statement.run(serverId, ts, metric, values[metric]);
      }
      this.db.exec('COMMIT');
    } catch (error: unknown) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  findSince(serverId: string, since: number): MetricPoint[] {
    const rows = this.db
      .prepare(
        'SELECT ts, metric, value FROM metrics WHERE server_id = ? AND ts >= ? ORDER BY ts',
      )
      .all(serverId, since);
    const points: MetricPoint[] = [];
    for (const row of rows) {
      // Rows from a newer panel version (a metric this build doesn't know)
      // are skipped rather than failing the whole chart after a rollback.
      if (!isHistoryMetric(row.metric)) continue;
      points.push({
        ts: Number(row.ts),
        metric: row.metric,
        value: Number(row.value),
      });
    }
    return points;
  }

  deleteBefore(before: number): number {
    const result = this.db
      .prepare('DELETE FROM metrics WHERE ts < ?')
      .run(before);
    return Number(result.changes);
  }
}
