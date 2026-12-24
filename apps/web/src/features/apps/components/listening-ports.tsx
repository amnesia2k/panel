import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { usePorts } from "../apps-hooks";

/** Ports that are taken, so a new app or site picks a free one (or the right one). */
export function ListeningPorts() {
  const ports = usePorts();
  if (!ports.data || ports.data.length === 0) return null;
  // One row per port: IPv4 and IPv6 listeners of the same program are one answer.
  const rows = [...new Map(ports.data.map((p) => [p.port, p])).values()].sort((a, b) => a.port - b.port);
  return (
    <Panel>
      <PanelHeader title="Ports in use on this server" />
      <PanelBody>
        <ul className="flex flex-wrap gap-2">
          {rows.map((p) => (
            <li key={p.port} className="rounded-md border border-border px-2 py-1 font-mono text-xs">
              {p.port}
              {p.program ? <span className="text-muted-foreground"> {p.program}</span> : null}
              {isLocal(p.address) ? <span className="text-muted-foreground"> (local only)</span> : null}
            </li>
          ))}
        </ul>
      </PanelBody>
    </Panel>
  );
}

function isLocal(address: string): boolean {
  return address.startsWith("127.") || address === "::1" || address === "[::1]";
}
