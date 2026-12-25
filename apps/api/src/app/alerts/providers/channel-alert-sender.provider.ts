import { Injectable } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { DELIVERY_TIMEOUT_MS } from '../alerts.constants';
import {
  redact,
  type AlertChannel,
  type AlertMessage,
  type EmailSettings,
  type TelegramSettings,
} from '../domain/alerts';
import type { AlertSender } from './alert-sender.interface';

/** Telegram's limit for one message. */
const TELEGRAM_MAX_CHARS = 4096;

/**
 * Sends alerts by email (SMTP, through nodemailer: pure JavaScript, no
 * native module to build on the server), Telegram's Bot API, or a webhook
 * (a JSON POST that Slack, Discord, ntfy and most chat tools accept).
 */
@Injectable()
export class ChannelAlertSender implements AlertSender {
  async send(channel: AlertChannel, message: AlertMessage): Promise<void> {
    try {
      switch (channel.kind) {
        case 'email':
          return await this.email(channel.settings, channel.secret, message);
        case 'telegram':
          return await this.telegram(channel.settings, channel.secret, message);
        case 'webhook':
          return await this.webhook(channel.secret, message);
      }
    } catch (error: unknown) {
      // Errors can quote the URL (Telegram's carries the bot token) or the
      // SMTP login; strip the secret before anyone sees or stores them.
      const reason = error instanceof Error ? error.message : 'unknown error';
      // No cause on purpose: the original error is what may hold the secret.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(redact(reason, [channel.secret]));
    }
  }

  private async email(
    settings: EmailSettings,
    password: string,
    message: AlertMessage,
  ): Promise<void> {
    const transport = createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.security === 'tls',
      requireTLS: settings.security === 'starttls',
      ignoreTLS: settings.security === 'none',
      auth: settings.username
        ? { user: settings.username, pass: password }
        : undefined,
      connectionTimeout: DELIVERY_TIMEOUT_MS,
      greetingTimeout: DELIVERY_TIMEOUT_MS,
      socketTimeout: DELIVERY_TIMEOUT_MS,
    });
    try {
      await transport.sendMail({
        from: settings.from,
        to: settings.to.join(', '),
        subject: `[Panel] ${message.server}: ${message.title}`,
        text: `${message.body}\n\nServer: ${message.server}\nTime: ${new Date(message.at).toISOString()}\n`,
      });
    } finally {
      transport.close();
    }
  }

  private async telegram(
    settings: TelegramSettings,
    token: string,
    message: AlertMessage,
  ): Promise<void> {
    const text = `${message.title}\n${message.body}\n${message.server}`.slice(
      0,
      TELEGRAM_MAX_CHARS,
    );
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: settings.chatId, text }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as {
        description?: unknown;
      };
      const why =
        typeof answer.description === 'string'
          ? answer.description
          : `HTTP ${response.status}`;
      throw new Error(`Telegram refused it: ${why}`);
    }
  }

  private async webhook(url: string, message: AlertMessage): Promise<void> {
    const summary = `${message.title}: ${message.body} (${message.server})`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // text is what Slack and Mattermost read, content what Discord reads;
      // the rest is for anything that wants the details.
      body: JSON.stringify({
        text: summary,
        content: summary,
        state: message.state,
        title: message.title,
        message: message.body,
        server: message.server,
        at: new Date(message.at).toISOString(),
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (!response.ok)
      throw new Error(`The webhook answered HTTP ${response.status}`);
  }
}
