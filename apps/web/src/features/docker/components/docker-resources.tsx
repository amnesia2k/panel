import { Panel, PanelHeader } from "@/components/ui/panel";
import type { DockerNetwork, DockerVolume } from "../docker-contracts";

/** Volumes (where containers keep data) and networks, read-only. */
export function DockerResources({ volumes, networks }: { volumes: DockerVolume[]; networks: DockerNetwork[] }) {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Panel className="overflow-hidden">
        <PanelHeader title={`Volumes · ${volumes.length}`} />
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {volumes.length === 0 ? <li className="px-5 py-3 text-sm text-muted-foreground">No volumes.</li> : null}
          {volumes.map((v) => (
            <li key={v.name} className="px-5 py-2.5">
              <p className="truncate font-mono text-sm" title={v.name}>
                {v.name}
              </p>
              <p className="truncate text-xs text-muted-foreground" title={v.mountpoint}>
                {v.project ? `${v.project} · ` : ""}
                {v.mountpoint}
              </p>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel className="overflow-hidden">
        <PanelHeader title={`Networks · ${networks.length}`} />
        <ul className="mt-2 divide-y divide-border border-t border-border">
          {networks.map((n) => (
            <li key={n.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
              <span className="min-w-0 truncate font-mono text-sm">{n.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {n.project ? `${n.project} · ` : ""}
                {n.driver}
              </span>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
