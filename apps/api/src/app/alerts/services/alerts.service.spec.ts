import { DatabaseSync } from 'node:sqlite';
import { HttpException } from '@nestjs/common';
import { migrate } from '../../../db/database';
import { MIGRATIONS } from '../../../db/migrations';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import type { AlertSender } from '../providers/alert-sender.interface';
import { SqliteAlertsRepository } from '../repositories/sqlite-alerts.repository';
import { AlertDeliveryService } from './alert-delivery.service';
import { AlertsService } from './alerts.service';

const TOKEN = '123456789:AAHfakefakefakefakefakefakefakefake';

function setup(send: AlertSender['send'] = () => Promise.resolve()) {
  const db = new DatabaseSync(':memory:');
  migrate(db, MIGRATIONS);
  const repo = new SqliteAlertsRepository(db);
  const service = new AlertsService(repo, new AlertDeliveryService(repo, { send }));
  return { repo, service };
}

function codeOf(error: unknown): unknown {
  const body = (error as HttpException).getResponse() as { code?: unknown };
  return body.code;
}

describe('AlertsService', () => {
  it('never returns a channel secret, and keeps it when an update leaves it out', () => {
    const { service, repo } = setup();
    const created = service.createChannel({
      kind: 'telegram', name: 'Phone', enabled: true, chatId: '42', secret: TOKEN,
    });
    expect(JSON.stringify(service.overview())).not.toContain(TOKEN);
    expect(created.secretSet).toBe(true);
    service.updateChannel(created.id, { kind: 'telegram', name: 'Phone 2', enabled: true, chatId: '42' });
    expect(repo.findChannel(created.id)?.secret).toBe(TOKEN);
  });

  it('shows only the host of a webhook', () => {
    const { service } = setup();
    const created = service.createChannel({
      kind: 'webhook', name: 'Slack', enabled: true, secret: 'https://hooks.slack.com/services/T0/B0/XYZtoken',
    });
    expect(created.hint).toBe('hooks.slack.com');
    expect(JSON.stringify(created)).not.toContain('XYZtoken');
  });

  it('refuses a channel missing what its kind needs', () => {
    const { service } = setup();
    expect(() =>
      service.createChannel({ kind: 'telegram', name: 'x', enabled: true, chatId: '1', secret: 'nope' }),
    ).toThrow(HttpException);
    expect(() =>
      service.createChannel({ kind: 'email', name: 'x', enabled: true, host: 'smtp.example.com' }),
    ).toThrow(HttpException);
  });

  it('fills a disk rule default and requires both numbers for CPU', () => {
    const { service } = setup();
    expect(service.createRule({ kind: 'disk', name: 'Disk', enabled: true }).threshold).toBe(90);
    try {
      service.createRule({ kind: 'cpu', name: 'CPU', enabled: true, threshold: 80 });
      throw new Error('expected a refusal');
    } catch (error: unknown) {
      expect(codeOf(error)).toBe(ErrorCodes.VALIDATION_ERROR);
    }
  });

  it('forgets a rule’s alerts when it changes', () => {
    const { service, repo } = setup();
    const rule = service.createRule({ kind: 'unit_failed', name: 'Units', enabled: true });
    repo.addState({ ruleId: rule.id, subject: 'x.service', since: 1, message: 'm' });
    service.updateRule(rule.id, { kind: 'unit_failed', name: 'Units', enabled: true, target: 'nginx' });
    expect(repo.listStates()).toEqual([]);
  });

  it('reports a failed test send without the secret', async () => {
    const { service } = setup(() => Promise.reject(new Error('Telegram refused it: chat not found')));
    const created = service.createChannel({
      kind: 'telegram', name: 'Phone', enabled: true, chatId: '42', secret: TOKEN,
    });
    await expect(service.testChannel(created.id)).rejects.toThrow('chat not found');
  });
});
