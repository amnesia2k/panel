import { randomUUID } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import {
  ALERT_EVENTS_SHOWN,
  DISK_DEFAULT_PERCENT,
  MAX_CHANNELS,
  MAX_RULES,
} from '../alerts.constants';
import {
  toPublicChannel,
  type AlertChannel,
  type AlertEvent,
  type AlertRule,
  type FiringState,
  type PublicAlertChannel,
} from '../domain/alerts';
import type { SaveAlertChannelDto, SaveAlertRuleDto } from '../dtos/alerts.dto';
import {
  ALERTS_REPOSITORY,
  type AlertsRepository,
} from '../repositories/alerts.repository';
import { AlertDeliveryService } from './alert-delivery.service';

/** GET /alerts */
export interface AlertsOverview {
  rules: AlertRule[];
  channels: PublicAlertChannel[];
  firing: FiringState[];
  events: AlertEvent[];
}

/** Bot tokens look like 123456:ABC-DEF...; anything else is a paste mistake. */
const BOT_TOKEN_PATTERN = /^\d{5,15}:[A-Za-z0-9_-]{30,}$/;

function invalid(message: string): HttpException {
  return new HttpException(
    { message, code: ErrorCodes.VALIDATION_ERROR },
    HttpStatus.BAD_REQUEST,
  );
}

function notFound(what: string): HttpException {
  return new HttpException(
    { message: `That ${what} doesn't exist.`, code: ErrorCodes.RESOURCE_NOT_FOUND },
    HttpStatus.NOT_FOUND,
  );
}

/** Alert rules and channels: reading, changing, and a test message. */
@Injectable()
export class AlertsService {
  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(
    @Inject(ALERTS_REPOSITORY) private readonly repo: AlertsRepository,
    private readonly delivery: AlertDeliveryService,
  ) {}

  overview(): AlertsOverview {
    return {
      rules: this.repo.listRules(),
      channels: this.repo.listChannels().map(toPublicChannel),
      firing: this.repo.listStates(),
      events: this.repo.listEvents(ALERT_EVENTS_SHOWN),
    };
  }

  createRule(dto: SaveAlertRuleDto): AlertRule {
    if (this.repo.listRules().length >= MAX_RULES)
      throw invalid(`Up to ${MAX_RULES} rules; delete one first.`);
    const rule = this.toRule(randomUUID(), this.now(), dto);
    this.repo.saveRule(rule);
    return rule;
  }

  updateRule(id: string, dto: SaveAlertRuleDto): AlertRule {
    const existing = this.repo.findRule(id);
    if (!existing) throw notFound('rule');
    const rule = this.toRule(id, existing.createdAt, dto);
    this.repo.saveRule(rule);
    // A changed rule starts fresh: its old alerts may no longer apply, and
    // leaving them would send a "resolved" for something it doesn't watch.
    this.repo.clearStates(id);
    return rule;
  }

  deleteRule(id: string): null {
    if (!this.repo.deleteRule(id)) throw notFound('rule');
    return null;
  }

  createChannel(dto: SaveAlertChannelDto): PublicAlertChannel {
    if (this.repo.listChannels().length >= MAX_CHANNELS)
      throw invalid(`Up to ${MAX_CHANNELS} channels; delete one first.`);
    const channel = this.toChannel(randomUUID(), this.now(), dto, '');
    this.repo.saveChannel(channel);
    return toPublicChannel(channel);
  }

  updateChannel(id: string, dto: SaveAlertChannelDto): PublicAlertChannel {
    const existing = this.repo.findChannel(id);
    if (!existing) throw notFound('channel');
    if (existing.kind !== dto.kind)
      throw invalid("A channel's kind can't change; add a new channel instead.");
    const channel = this.toChannel(id, existing.createdAt, dto, existing.secret);
    this.repo.saveChannel(channel);
    return toPublicChannel(channel);
  }

  deleteChannel(id: string): null {
    if (!this.repo.deleteChannel(id)) throw notFound('channel');
    return null;
  }

  /** Sends a test message to one channel, enabled or not. */
  async testChannel(id: string): Promise<{ sent: true }> {
    const channel = this.repo.findChannel(id);
    if (!channel) throw notFound('channel');
    try {
      await this.delivery.sendTo(
        channel,
        this.delivery.message(
          'test',
          'Test alert',
          'Alerts from Panel reach you here.',
        ),
      );
    } catch (error: unknown) {
      throw new HttpException(
        {
          message: `Couldn't send it: ${error instanceof Error ? error.message : 'unknown error'}`,
          code: ErrorCodes.PROVIDER_ERROR,
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return { sent: true };
  }

  private toRule(id: string, createdAt: number, dto: SaveAlertRuleDto): AlertRule {
    const base = {
      id,
      kind: dto.kind,
      name: dto.name.trim(),
      target: dto.target?.trim() ?? '',
      enabled: dto.enabled,
      createdAt,
    };
    switch (dto.kind) {
      case 'disk':
        return {
          ...base,
          threshold: dto.threshold ?? DISK_DEFAULT_PERCENT,
          durationMinutes: null,
        };
      case 'cpu':
        if (dto.threshold === undefined || dto.durationMinutes === undefined)
          throw invalid('A CPU rule needs a percent and a number of minutes.');
        return { ...base, threshold: dto.threshold, durationMinutes: dto.durationMinutes };
      default:
        return { ...base, threshold: null, durationMinutes: null };
    }
  }

  private toChannel(
    id: string,
    createdAt: number,
    dto: SaveAlertChannelDto,
    storedSecret: string,
  ): AlertChannel {
    const secret = dto.secret?.trim() || storedSecret;
    const base = { id, name: dto.name.trim(), enabled: dto.enabled, createdAt, secret };
    switch (dto.kind) {
      case 'email': {
        if (!dto.host || !dto.port || !dto.from || !dto.to?.length)
          throw invalid('Email needs the SMTP server, its port, a From address and at least one recipient.');
        const username = dto.username?.trim() ?? '';
        if (username !== '' && secret === '')
          throw invalid('Give the SMTP password for that username.');
        return {
          ...base,
          kind: 'email',
          settings: {
            host: dto.host,
            port: dto.port,
            security: dto.security ?? 'starttls',
            username,
            from: dto.from,
            to: dto.to,
          },
        };
      }
      case 'telegram':
        if (!dto.chatId) throw invalid('Telegram needs the chat id.');
        if (!BOT_TOKEN_PATTERN.test(secret))
          throw invalid("That isn't a bot token: it looks like 123456789:AAH... (from @BotFather).");
        return { ...base, kind: 'telegram', settings: { chatId: dto.chatId } };
      case 'webhook':
        if (!isWebUrl(secret))
          throw invalid('The webhook needs its full https:// (or http://) address.');
        return { ...base, kind: 'webhook', settings: {} };
    }
  }
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
