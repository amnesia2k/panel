import { hostname } from 'node:os';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ALERT_EVENTS_KEPT } from '../alerts.constants';
import type {
  AlertChannel,
  AlertEventState,
  AlertMessage,
} from '../domain/alerts';
import {
  ALERTS_REPOSITORY,
  type AlertsRepository,
} from '../repositories/alerts.repository';
import {
  ALERT_SENDER,
  type AlertSender,
} from '../providers/alert-sender.interface';

/** What one alert's delivery came to. */
export interface DeliveryResult {
  delivered: number;
  errors: string[];
}

/** Sends an alert to every enabled channel and records it. */
@Injectable()
export class AlertDeliveryService {
  private readonly logger = new Logger(AlertDeliveryService.name);

  /** The clock and the server's name, swappable in tests. */
  now: () => number = () => Date.now();
  server: string = hostname();

  constructor(
    @Inject(ALERTS_REPOSITORY) private readonly repo: AlertsRepository,
    @Inject(ALERT_SENDER) private readonly sender: AlertSender,
  ) {}

  message(state: AlertEventState, title: string, body: string): AlertMessage {
    return { state, title, body, server: this.server, at: this.now() };
  }

  /** One channel; rejects with a message safe to show. */
  sendTo(channel: AlertChannel, message: AlertMessage): Promise<void> {
    return this.sender.send(channel, message);
  }

  /**
   * Every enabled channel, at once. One channel failing never stops the
   * others; the event records how many took it and why the rest didn't.
   */
  async broadcast(
    rule: { id: string; name: string },
    subject: string,
    message: AlertMessage,
  ): Promise<DeliveryResult> {
    const channels = this.repo.listChannels().filter((c) => c.enabled);
    const results = await Promise.allSettled(
      channels.map((c) => this.sender.send(c, message)),
    );
    const errors: string[] = [];
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        const reason =
          result.reason instanceof Error ? result.reason.message : 'failed';
        errors.push(`${channels[i]?.name ?? 'channel'}: ${reason}`);
      }
    });
    const delivered = results.length - errors.length;
    if (errors.length > 0)
      this.logger.warn(`Alert delivery failed: ${errors.join('; ')}`);
    this.repo.addEvent(
      {
        ruleId: rule.id,
        ruleName: rule.name,
        subject,
        state: message.state,
        message: message.body,
        at: message.at,
        delivered,
        errors: errors.join('\n'),
      },
      ALERT_EVENTS_KEPT,
    );
    return { delivered, errors };
  }
}
