import type { AlertChannel, AlertMessage } from '../domain/alerts';

/** DI token for AlertSender. */
export const ALERT_SENDER = Symbol('ALERT_SENDER');

/**
 * Delivers one alert to one channel. Rejects with an Error whose message
 * is safe to show and store: implementations remove the channel's secret.
 */
export interface AlertSender {
  send(channel: AlertChannel, message: AlertMessage): Promise<void>;
}
