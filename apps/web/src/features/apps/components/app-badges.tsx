import { StatusBadge } from "@/components/ui/status-badge";
import type { AppStatus } from "../apps-contracts";

/** Running, stopped, or unknown (the status couldn't be read). */
export function AppStateBadge({ status }: { status: AppStatus }) {
  if (status.error) return <StatusBadge tone="attention">Status unknown</StatusBadge>;
  if (status.running) return <StatusBadge tone="healthy">Running</StatusBadge>;
  return <StatusBadge tone="danger">Stopped</StatusBadge>;
}

/** Docker publishes these ports past the firewall: worth fixing. */
export function ExposedPortsWarning({ exposed }: { exposed: readonly string[] }) {
  if (exposed.length === 0) return null;
  return (
    <p role="alert" className="rounded-md bg-amber-soft px-3 py-2 text-sm">
      <span className="font-medium">Open to the internet: </span>
      {exposed.join(", ")}. Docker publishes these ports on every address, past the firewall. In the compose file, write them as{" "}
      <code>127.0.0.1:3000:3000</code> so only this server (and the site in front of it) can reach them.
    </p>
  );
}
