import { StatusBadge } from "@/components/ui/status-badge";
import type { StatusTone } from "@/components/ui/status-tones";
import type { LiveStatus } from "../live-socket";

const BADGES: Record<LiveStatus, { tone: StatusTone; label: string }> = {
  live: { tone: "healthy", label: "Live" },
  connecting: { tone: "neutral", label: "Connecting…" },
  // Numbers still update every few seconds by polling; the badge says why they're slower.
  offline: { tone: "attention", label: "Reconnecting" },
};

/** Whether the numbers on screen are streaming or being polled. */
export function LiveStatusBadge({ status }: { status: LiveStatus }) {
  const { tone, label } = BADGES[status];
  return (
    <span aria-live="polite">
      <StatusBadge tone={tone}>{label}</StatusBadge>
    </span>
  );
}
