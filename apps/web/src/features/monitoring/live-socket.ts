import { type LiveStatus, subscribeTopic } from "@/lib/live/live-connection";
import { metricSnapshotSchema, type MetricSnapshot } from "./monitoring-contracts";

export type { LiveStatus } from "@/lib/live/live-connection";

interface LiveMetricsHandlers {
  onSnapshot: (snapshot: MetricSnapshot) => void;
  onStatus: (status: LiveStatus) => void;
}

/**
 * Subscribes to live metrics on the tab's shared live socket, which
 * reconnects by itself and sends the user to the login page when the
 * session ends. Returns the function that stops it.
 */
export function connectLiveMetrics(handlers: LiveMetricsHandlers): () => void {
  return subscribeTopic(
    "metrics.live",
    (data) => {
      const parsed = metricSnapshotSchema.safeParse(data);
      if (parsed.success) handlers.onSnapshot(parsed.data);
    },
    handlers.onStatus,
  );
}
