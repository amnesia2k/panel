import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { DATABASE } from '../../../db/database';
import {
  ALERT_CHANNEL_KINDS,
  ALERT_RULE_KINDS,
  type AlertChannelKind,
  type AlertRuleKind,
} from '../alerts.constants';
import type {
  AlertChannel,
  AlertEvent,
  AlertEventState,
  AlertRule,
  FiringState,
} from '../domain/alerts';
import type { AlertsRepository } from './alerts.repository';

type Row = Record<string, SQLOutputValue>;

function text(row: Row, column: string): string {
  const value = row[column];
  return typeof value === 'string' ? value : '';
}

function num(row: Row, column: string): number {
  const value = row[column];
  return typeof value === 'number' || typeof value === 'bigint'
    ? Number(value)
    : 0;
}

function numOrNull(row: Row, column: string): number | null {
  const value = row[column];
  return value === null || value === undefined ? null : Number(value);
}

function isRuleKind(value: string): value is AlertRuleKind {
  return (ALERT_RULE_KINDS as readonly string[]).includes(value);
}

function isChannelKind(value: string): value is AlertChannelKind {
  return (ALERT_CHANNEL_KINDS as readonly string[]).includes(value);
}

function toRule(row: Row): AlertRule | undefined {
  const kind = text(row, 'kind');
  // A kind from a newer panel version (after a rollback) is skipped.
  if (!isRuleKind(kind)) return undefined;
  return {
    id: text(row, 'id'),
    kind,
    name: text(row, 'name'),
    threshold: numOrNull(row, 'threshold'),
    durationMinutes: numOrNull(row, 'duration_minutes'),
    target: text(row, 'target'),
    enabled: num(row, 'enabled') === 1,
    createdAt: num(row, 'created_at'),
  };
}

function toChannel(row: Row): AlertChannel | undefined {
  const kind = text(row, 'kind');
  if (!isChannelKind(kind)) return undefined;
  let settings: unknown;
  try {
    settings = JSON.parse(text(row, 'settings'));
  } catch {
    return undefined;
  }
  return {
    id: text(row, 'id'),
    kind,
    name: text(row, 'name'),
    enabled: num(row, 'enabled') === 1,
    createdAt: num(row, 'created_at'),
    secret: text(row, 'secret'),
    settings,
  } as AlertChannel;
}

function defined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

/** Alerts in the panel's SQLite file. Every query is parameterized. */
@Injectable()
export class SqliteAlertsRepository implements AlertsRepository {
  constructor(@Inject(DATABASE) private readonly db: DatabaseSync) {}

  listRules(): AlertRule[] {
    return this.db
      .prepare('SELECT * FROM alert_rules ORDER BY created_at')
      .all()
      .map(toRule)
      .filter(defined);
  }

  findRule(id: string): AlertRule | undefined {
    const row = this.db
      .prepare('SELECT * FROM alert_rules WHERE id = ?')
      .get(id);
    return row ? toRule(row) : undefined;
  }

  saveRule(rule: AlertRule): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO alert_rules
           (id, kind, name, threshold, duration_minutes, target, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rule.id,
        rule.kind,
        rule.name,
        rule.threshold,
        rule.durationMinutes,
        rule.target,
        rule.enabled ? 1 : 0,
        rule.createdAt,
      );
  }

  deleteRule(id: string): boolean {
    this.clearStates(id);
    const result = this.db
      .prepare('DELETE FROM alert_rules WHERE id = ?')
      .run(id);
    return Number(result.changes) > 0;
  }

  listChannels(): AlertChannel[] {
    return this.db
      .prepare('SELECT * FROM alert_channels ORDER BY created_at')
      .all()
      .map(toChannel)
      .filter(defined);
  }

  findChannel(id: string): AlertChannel | undefined {
    const row = this.db
      .prepare('SELECT * FROM alert_channels WHERE id = ?')
      .get(id);
    return row ? toChannel(row) : undefined;
  }

  saveChannel(channel: AlertChannel): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO alert_channels
           (id, kind, name, settings, secret, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        channel.id,
        channel.kind,
        channel.name,
        JSON.stringify(channel.settings),
        channel.secret,
        channel.enabled ? 1 : 0,
        channel.createdAt,
      );
  }

  deleteChannel(id: string): boolean {
    const result = this.db
      .prepare('DELETE FROM alert_channels WHERE id = ?')
      .run(id);
    return Number(result.changes) > 0;
  }

  listStates(): FiringState[] {
    return this.db
      .prepare('SELECT * FROM alert_states ORDER BY since')
      .all()
      .map((row) => ({
        ruleId: text(row, 'rule_id'),
        subject: text(row, 'subject'),
        since: num(row, 'since'),
        message: text(row, 'message'),
      }));
  }

  addState(state: FiringState): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO alert_states (rule_id, subject, since, message) VALUES (?, ?, ?, ?)',
      )
      .run(state.ruleId, state.subject, state.since, state.message);
  }

  removeState(ruleId: string, subject: string): void {
    this.db
      .prepare('DELETE FROM alert_states WHERE rule_id = ? AND subject = ?')
      .run(ruleId, subject);
  }

  clearStates(ruleId: string): void {
    this.db.prepare('DELETE FROM alert_states WHERE rule_id = ?').run(ruleId);
  }

  addEvent(event: Omit<AlertEvent, 'id'>, keep: number): void {
    this.db
      .prepare(
        `INSERT INTO alert_events
           (rule_id, rule_name, subject, state, message, at, delivered, errors)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.ruleId,
        event.ruleName,
        event.subject,
        event.state,
        event.message,
        event.at,
        event.delivered,
        event.errors,
      );
    this.db
      .prepare(
        'DELETE FROM alert_events WHERE id NOT IN (SELECT id FROM alert_events ORDER BY id DESC LIMIT ?)',
      )
      .run(keep);
  }

  listEvents(limit: number): AlertEvent[] {
    return this.db
      .prepare('SELECT * FROM alert_events ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((row) => ({
        id: num(row, 'id'),
        ruleId: text(row, 'rule_id'),
        ruleName: text(row, 'rule_name'),
        subject: text(row, 'subject'),
        state: text(row, 'state') as AlertEventState,
        message: text(row, 'message'),
        at: num(row, 'at'),
        delivered: num(row, 'delivered'),
        errors: text(row, 'errors'),
      }));
  }
}
