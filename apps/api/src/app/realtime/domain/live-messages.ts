import { LIVE_TOPICS, type LiveTopic } from '../realtime.constants';

/** What a client may send. */
export interface ClientMessage {
  type: 'subscribe' | 'unsubscribe';
  topic: LiveTopic;
}

/** What the server sends. */
export type ServerMessage =
  | { type: 'event'; topic: LiveTopic; data: unknown }
  | { type: 'error'; message: string };

const CLIENT_TYPES: ReadonlySet<string> = new Set(['subscribe', 'unsubscribe']);
const TOPICS: ReadonlySet<string> = new Set(LIVE_TOPICS);
const MESSAGE_KEYS = ['topic', 'type'];

/**
 * A client message, or undefined if it is anything else. Same rule as the
 * REST DTOs: exact shape only, unknown fields rejected.
 */
export function parseClientMessage(text: string): ClientMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return undefined;
  const keys = Object.keys(value).sort();
  if (keys.join() !== MESSAGE_KEYS.join()) return undefined;
  const { type, topic } = value as Record<string, unknown>;
  if (typeof type !== 'string' || !CLIENT_TYPES.has(type)) return undefined;
  if (typeof topic !== 'string' || !TOPICS.has(topic)) return undefined;
  return { type: type as ClientMessage['type'], topic: topic as LiveTopic };
}
