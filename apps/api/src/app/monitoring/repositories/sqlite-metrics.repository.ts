import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { DATABASE } from '../../../db/database';
import type { MetricPoint } from '../domain/history-series';
import {
  HISTORY_INTERVAL_MS,
  HISTORY_METRICS,
  type HistoryMetric,
} from '../monitoring.constants';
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
    return toPoints(rows);
  }

  deleteBefore(before: number): number {
    const result = this.db
      .prepare('DELETE FROM metrics WHERE ts < ?')
      .run(before);
    return Number(result.changes);
  }

  rollUp(
    resolutionMs: number,
    sourceResolutionMs: number,
    from: number,
    to: number,
  ): void {
    // CAST keeps the bucket maths in integers: ts is INTEGER, so ts / size
    // truncates to the bucket's start instead of producing a fraction.
    const bucket = '(ts / CAST(? AS INTEGER)) * CAST(? AS INTEGER)';
    if (sourceResolutionMs === HISTORY_INTERVAL_MS) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO metric_rollups (server_id, resolution_ms, ts, metric, value)
           SELECT server_id, ?, ${bucket} AS bucket, metric, avg(value)
           FROM metrics WHERE ts >= ? AND ts < ?
           GROUP BY server_id, bucket, metric`,
        )
        .run(resolutionMs, resolutionMs, resolutionMs, from, to);
      return;
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO metric_rollups (server_id, resolution_ms, ts, metric, value)
         SELECT server_id, ?, ${bucket} AS bucket, metric, avg(value)
         FROM metric_rollups WHERE resolution_ms = ? AND ts >= ? AND ts < ?
         GROUP BY server_id, bucket, metric`,
      )
      .run(resolutionMs, resolutionMs, resolutionMs, sourceResolutionMs, from, to);
  }

  findRollupsSince(
    serverId: string,
    resolutionMs: number,
    since: number,
  ): MetricPoint[] {
    const rows = this.db
      .prepare(
        'SELECT ts, metric, value FROM metric_rollups WHERE server_id = ? AND resolution_ms = ? AND ts >= ? ORDER BY ts',
      )
      .all(serverId, resolutionMs, since);
    return toPoints(rows);
  }

  deleteRollupsBefore(resolutionMs: number, before: number): number {
    const result = this.db
      .prepare('DELETE FROM metric_rollups WHERE resolution_ms = ? AND ts < ?')
      .run(resolutionMs, before);
    return Number(result.changes);
  }
}

function toPoints(rows: readonly Record<string, unknown>[]): MetricPoint[] {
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
