import { useNavigate } from "@tanstack/react-router";
import { ArrowRight, Circle, Spline } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import type { Connection, GraphNode, GraphRelationship } from "../databases-contracts";
import { cellText } from "../databases-format";
import { nodeCaption, propertyColumns } from "../graph-layout";
import { useGraphItems, useGraphSchema, useNeighbours } from "../databases-hooks";
import type { DatabaseSearch } from "./database-page";
import { GraphView } from "./graph-view";

/** What the API sends per page (GRAPH_PAGE): the page steps by it. */
const PAGE = 100;
/** A node table this wide stops being readable; the rest are in the node's own view. */
const MAX_PROPERTY_COLUMNS = 8;

interface Picked {
  kind: "nodes" | "relationships";
  name: string;
}

/** Browse for graph databases: labels and relationship types on the left, their items and one node's neighbours on the right. */
export function GraphBrowse({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const schema = useGraphSchema(connection.id, search.database ?? "");
  const navigate = useNavigate();
  const database = search.database ?? schema.data?.current ?? "";
  const [picked, setPicked] = useState<Picked>();
  const [skip, setSkip] = useState(0);
  const [nodeId, setNodeId] = useState<string>();
  const pick = (next: Picked) => {
    setPicked(next);
    setSkip(0);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <Panel className="flex max-h-[75vh] flex-col overflow-hidden">
        {schema.isPending ? <div className="p-4"><LoadingState label="Reading labels…" /></div> : null}
        {schema.isError ? <div className="p-4"><ErrorState message={schema.error.message} /></div> : null}
        {schema.data ? (
          <>
            {schema.data.databases.length > 1 ? (
              <div className="border-b border-border p-3">
                <Select
                  size="sm"
                  aria-label="Database"
                  value={database}
                  onChange={(next) => {
                    setPicked(undefined);
                    setNodeId(undefined);
                    void navigate({ to: "/databases/$id", params: { id: connection.id }, search: { tab: "browse", database: next, view: "rows" } });
                  }}
                  options={schema.data.databases.map((d) => ({ value: d, label: d }))}
                />
              </div>
            ) : null}
            <nav aria-label="Labels and relationship types" className="flex-1 overflow-auto p-2 text-sm">
              <GroupList
                title="Node labels"
                empty="No labels yet."
                items={schema.data.labels}
                active={picked?.kind === "nodes" ? picked.name : undefined}
                icon={<Circle aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                onPick={(name) => pick({ kind: "nodes", name })}
              />
              <GroupList
                title="Relationship types"
                empty="No relationships yet."
                items={schema.data.relationshipTypes}
                active={picked?.kind === "relationships" ? picked.name : undefined}
                icon={<Spline aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                onPick={(name) => pick({ kind: "relationships", name })}
              />
            </nav>
          </>
        ) : null}
      </Panel>
      <div className="flex min-w-0 flex-col gap-4">
        {picked ? (
          <ItemsView connection={connection} database={database} picked={picked} skip={skip} onSkip={setSkip} onNode={setNodeId} />
        ) : (
          <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">
            Pick a label or a relationship type to see what it holds.
          </p>
        )}
        {nodeId ? <NeighboursView connection={connection} database={database} nodeId={nodeId} onNode={setNodeId} /> : null}
      </div>
    </div>
  );
}

function GroupList({
  title,
  empty,
  items,
  active,
  icon,
  onPick,
}: {
  title: string;
  empty: string;
  items: { name: string; count: number | null }[];
  active?: string;
  icon: ReactNode;
  onPick: (name: string) => void;
}) {
  return (
    <div className="mb-3">
      <h3 className="px-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {items.length === 0 ? <p className="px-2 text-muted-foreground">{empty}</p> : null}
      <ul>
        {items.map((item) => (
          <li key={item.name}>
            <button
              type="button"
              onClick={() => onPick(item.name)}
              aria-current={active === item.name ? "true" : undefined}
              className={cn("flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted", active === item.name && "bg-muted font-medium")}
            >
              {icon}
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{item.name}</span>
              {item.count !== null ? <span className="text-xs text-muted-foreground">{item.count.toLocaleString()}</span> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ItemsView({
  connection,
  database,
  picked,
  skip,
  onSkip,
  onNode,
}: {
  connection: Connection;
  database: string;
  picked: Picked;
  skip: number;
  onSkip: (skip: number) => void;
  onNode: (id: string) => void;
}) {
  const items = useGraphItems(connection.id, { database, kind: picked.kind, name: picked.name, skip }, connection.statementTimeoutMs);
  if (items.isPending) return <LoadingState label="Reading…" />;
  if (items.isError) return <ErrorState message={items.error.message} />;
  const data = items.data;
  const ends = new Map(data.ends.map((n) => [n.id, n]));
  const shown = picked.kind === "nodes" ? data.nodes.length : data.relationships.length;

  return (
    <Panel className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground">
          {picked.kind === "nodes" ? `Nodes labelled ${picked.name}` : `Relationships of type ${picked.name}`}: {skip + 1}–{skip + shown}
          {data.hasMore ? " (more after these)" : ""}. Click a node to see its neighbours.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={skip === 0} onClick={() => onSkip(Math.max(0, skip - PAGE))}>
            Previous
          </Button>
          <Button size="sm" variant="outline" disabled={!data.hasMore} onClick={() => onSkip(skip + PAGE)}>
            Next
          </Button>
        </div>
      </div>
      {picked.kind === "nodes" ? <NodeTable nodes={data.nodes} onNode={onNode} /> : <RelationshipTable relationships={data.relationships} ends={ends} onNode={onNode} />}
    </Panel>
  );
}

function NodeTable({ nodes, onNode }: { nodes: GraphNode[]; onNode: (id: string) => void }) {
  const columns = propertyColumns(nodes).slice(0, MAX_PROPERTY_COLUMNS);
  if (nodes.length === 0) return <p className="text-sm text-muted-foreground">Nothing here.</p>;
  return (
    <div className="max-h-[50vh] overflow-auto rounded-md border border-border">
      <table className="w-full text-left font-mono text-xs">
        <thead className="sticky top-0 bg-muted">
          <tr>
            <th className="px-2 py-1.5 font-medium">Node</th>
            <th className="px-2 py-1.5 font-medium">Labels</th>
            {columns.map((c) => (
              <th key={c} className="px-2 py-1.5 font-medium">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {nodes.map((n) => (
            <tr key={n.id} className="border-t border-border">
              <td className="px-2 py-1">
                <button type="button" className="text-signal-strong underline-offset-2 hover:underline" onClick={() => onNode(n.id)}>
                  {nodeCaption(n)}
                </button>
              </td>
              <td className="px-2 py-1">{n.labels.join(", ")}</td>
              {columns.map((c) => (
                <td key={c} className="max-w-64 truncate px-2 py-1">{c in n.properties ? cellText(n.properties[c] ?? null) : ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RelationshipTable({
  relationships,
  ends,
  onNode,
}: {
  relationships: GraphRelationship[];
  ends: Map<string, GraphNode>;
  onNode: (id: string) => void;
}) {
  const columns = propertyColumns(relationships).slice(0, MAX_PROPERTY_COLUMNS);
  if (relationships.length === 0) return <p className="text-sm text-muted-foreground">Nothing here.</p>;
  const end = (id: string) => {
    const node = ends.get(id);
    return (
      <button type="button" className="text-signal-strong underline-offset-2 hover:underline" onClick={() => onNode(id)}>
        {node ? nodeCaption(node) : id}
      </button>
    );
  };
  return (
    <div className="max-h-[50vh] overflow-auto rounded-md border border-border">
      <table className="w-full text-left font-mono text-xs">
        <thead className="sticky top-0 bg-muted">
          <tr>
            <th className="px-2 py-1.5 font-medium">From</th>
            <th className="px-2 py-1.5 font-medium" aria-label="Type" />
            <th className="px-2 py-1.5 font-medium">To</th>
            {columns.map((c) => (
              <th key={c} className="px-2 py-1.5 font-medium">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {relationships.map((r) => (
            <tr key={r.id} className="border-t border-border">
              <td className="px-2 py-1">{end(r.start)}</td>
              <td className="px-2 py-1 text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  {r.type}
                  <ArrowRight aria-hidden className="h-3 w-3" />
                </span>
              </td>
              <td className="px-2 py-1">{end(r.end)}</td>
              {columns.map((c) => (
                <td key={c} className="max-w-64 truncate px-2 py-1">{c in r.properties ? cellText(r.properties[c] ?? null) : ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NeighboursView({ connection, database, nodeId, onNode }: { connection: Connection; database: string; nodeId: string; onNode: (id: string) => void }) {
  const around = useNeighbours(connection.id, database, nodeId, connection.statementTimeoutMs);
  if (around.isPending) return <LoadingState label="Reading neighbours…" />;
  if (around.isError) return <ErrorState message={around.error.message} />;
  const { center, nodes, relationships, truncated } = around.data;
  if (!center) return <p className="text-sm text-muted-foreground">That node is gone (deleted since the list was read).</p>;
  const all = [center, ...nodes.filter((n) => n.id !== center.id)];

  return (
    <Panel className="grid gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="flex flex-col gap-2">
        <p className="text-sm">
          <strong>{nodeCaption(center)}</strong> <span className="text-muted-foreground">({center.labels.join(", ")})</span> and its{" "}
          {nodes.length} {nodes.length === 1 ? "neighbour" : "neighbours"}
          {truncated ? " (only the first ones are drawn)" : ""}. Click a neighbour to move there.
        </p>
        <GraphView nodes={all} relationships={relationships} centerId={center.id} onPick={onNode} label={`Neighbours of ${nodeCaption(center)}`} />
      </div>
      <dl className="flex max-h-[60vh] flex-col gap-1 overflow-auto text-xs">
        <dt className="text-muted-foreground">Element id</dt>
        <dd className="mb-2 font-mono break-all">{center.id}</dd>
        {Object.entries(center.properties).map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="text-muted-foreground">{key}</dt>
            <dd className="mb-2 font-mono break-all">{cellText(value)}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
