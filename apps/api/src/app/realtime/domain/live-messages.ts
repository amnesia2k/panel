import {
  LIVE_STREAM_ID_PATTERN,
  LIVE_STREAM_KINDS,
  LIVE_TOPICS,
  type LiveStreamKind,
  type LiveTopic,
} from '../realtime.constants';

/** A stream's filters: flat, primitive values only (checked again per kind). */
export type StreamParams = Record<string, string | number | boolean>;

/** What a client may send. */
export type ClientMessage =
  | { type: 'subscribe' | 'unsubscribe'; topic: LiveTopic }
  | {
      type: 'streamOpen';
      id: string;
      kind: LiveStreamKind;
      params: StreamParams;
    }
  | { type: 'streamClose'; id: string };

/** What the server sends. */
export type ServerMessage =
  | { type: 'event'; topic: LiveTopic; data: unknown }
  | { type: 'error'; message: string }
  /** New data on a stream: its shape is the REST answer the stream replaces. */
  | { type: 'stream'; id: string; data: unknown }
  /** The stream stopped for good (job finished, not allowed, not found). */
  | { type: 'streamEnd'; id: string; reason: string; code?: number }
  /** One read failed; the stream keeps trying. */
  | { type: 'streamError'; id: string; message: string };

const TOPICS: ReadonlySet<string> = new Set(LIVE_TOPICS);
const KINDS: ReadonlySet<string> = new Set(LIVE_STREAM_KINDS);
/** No stream's filters have more keys than this. */
const MAX_PARAM_KEYS = 8;

/** Exact key set per message type: unknown fields are rejected. */
const KEYS_BY_TYPE: Record<string, string> = {
  subscribe: 'topic,type',
  unsubscribe: 'topic,type',
  streamOpen: 'id,kind,params,type',
  streamClose: 'id,type',
};

/**
 * A client message, or undefined if it is anything else. Same rule as the
 * REST DTOs: exact shape only, unknown fields rejected. A stream's params
 * are only checked for shape here; each kind validates them with its DTO.
 */
export function parseClientMessage(text: string): ClientMessage | undefined {
  const value = parseObject(text);
  if (!value) return undefined;
  const type = value.type;
  if (typeof type !== 'string' || !(type in KEYS_BY_TYPE)) return undefined;
  if (Object.keys(value).sort().join() !== KEYS_BY_TYPE[type]) {
    return undefined;
  }
  if (type === 'subscribe' || type === 'unsubscribe') {
    const topic = value.topic;
    if (typeof topic !== 'string' || !TOPICS.has(topic)) return undefined;
    return { type, topic: topic as LiveTopic };
  }
  const id = value.id;
  if (typeof id !== 'string' || !LIVE_STREAM_ID_PATTERN.test(id)) {
    return undefined;
  }
  if (type === 'streamClose') return { type, id };
  const kind = value.kind;
  if (typeof kind !== 'string' || !KINDS.has(kind)) return undefined;
  const params = streamParams(value.params);
  if (!params) return undefined;
  return { type: 'streamOpen', id, kind: kind as LiveStreamKind, params };
}

function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function streamParams(value: unknown): StreamParams | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_PARAM_KEYS) return undefined;
  for (const [, v] of entries) {
    if (!['string', 'number', 'boolean'].includes(typeof v)) return undefined;
  }
  return value as StreamParams;
}
