import { useEffect, useRef, useState } from "react";
import type { ZodType } from "zod";
import { openStream, type StreamKind, type StreamParams } from "./live-connection";

interface LiveStreamOptions<T> {
  kind: StreamKind;
  /** Off: no stream (not following, or the page doesn't need one). */
  enabled: boolean;
  /** Changing it reopens the stream (new filters). */
  resetKey: string;
  /** Read at every (re)open, so it can return the latest cursor. */
  params: () => StreamParams;
  /** Same schema as the REST answer the stream replaces. */
  schema: ZodType<T>;
  onData: (data: T) => void;
}

export interface LiveStreamState {
  /** True while data arrives over the socket; false means the caller polls. */
  live: boolean;
  /** The last read that failed on the server (it keeps trying). */
  error: string | undefined;
}

/**
 * A stream on the tab's live socket (ENDPOINTS.md › Live socket › Streams).
 * Pages keep their polling and turn it off while `live` is true, so a proxy
 * that blocks WebSockets or a restarting panel never freezes a view.
 */
export function useLiveStream<T>({ kind, enabled, resetKey, params, schema, onData }: LiveStreamOptions<T>): LiveStreamState {
  const [live, setLive] = useState(false);
  const [error, setError] = useState<string>();
  // The latest callbacks, without reopening the stream on every render.
  const latest = useRef({ params, schema, onData });
  useEffect(() => {
    latest.current = { params, schema, onData };
  });

  useEffect(() => {
    if (!enabled) return;
    const close = openStream(kind, () => latest.current.params(), {
      onData: (data) => {
        const parsed = latest.current.schema.safeParse(data);
        if (!parsed.success) return;
        setError(undefined);
        latest.current.onData(parsed.data);
      },
      onLive: setLive,
      onError: setError,
      // Ended (finished, refused): the caller's polling takes over and shows any error.
      onEnd: () => setLive(false),
    });
    return () => {
      close();
      setLive(false);
      setError(undefined);
    };
  }, [kind, enabled, resetKey]);

  return { live: enabled && live, error: enabled ? error : undefined };
}
