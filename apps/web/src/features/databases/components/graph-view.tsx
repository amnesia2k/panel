import type { KeyboardEvent } from "react";
import { cn } from "@/lib/cn";
import type { GraphNode, GraphRelationship } from "../databases-contracts";
import { nodeCaption, radialLayout } from "../graph-layout";

/** The drawing's coordinate space; it scales to the panel's width. */
const SIZE = 520;
const NODE_RADIUS = 16;
const CENTER_RADIUS = 22;

interface GraphViewProps {
  nodes: readonly GraphNode[];
  relationships: readonly GraphRelationship[];
  /** Drawn in the middle (a neighbourhood); none for a query's result. */
  centerId?: string;
  /** Clicking a node: move the neighbourhood there. */
  onPick?: (nodeId: string) => void;
  label: string;
}

/**
 * Nodes and the relationships between them, as an SVG: the center in the
 * middle and the rest round a ring. Every node and relationship is also in
 * the table next to it, so nothing is only in the picture.
 */
export function GraphView({ nodes, relationships, centerId, onPick, label }: GraphViewProps) {
  const placed = radialLayout(
    centerId,
    nodes.map((n) => n.id),
    SIZE,
  );
  const keyPick = (event: KeyboardEvent, id: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onPick?.(id);
    }
  };

  return (
    <svg viewBox={`0 0 ${String(SIZE)} ${String(SIZE)}`} role="img" aria-label={label} className="h-auto w-full max-w-[36rem] text-foreground">
      {relationships.map((r) => {
        const from = placed.get(r.start);
        const to = placed.get(r.end);
        if (!from || !to) return null;
        return (
          <g key={r.id}>
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="stroke-border" strokeWidth={1.5} />
            <text x={(from.x + to.x) / 2} y={(from.y + to.y) / 2 - 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">
              {r.type}
            </text>
          </g>
        );
      })}
      {nodes.map((n) => {
        const at = placed.get(n.id);
        if (!at) return null;
        const center = n.id === centerId;
        return (
          <g
            key={n.id}
            role={onPick ? "button" : undefined}
            tabIndex={onPick ? 0 : undefined}
            aria-label={`${n.labels.join(", ")} ${nodeCaption(n)}`}
            onClick={onPick ? () => onPick(n.id) : undefined}
            onKeyDown={onPick ? (e) => keyPick(e, n.id) : undefined}
            className={cn(onPick && "cursor-pointer focus:outline-none [&:focus>circle]:stroke-foreground")}
          >
            <circle
              cx={at.x}
              cy={at.y}
              r={center ? CENTER_RADIUS : NODE_RADIUS}
              className={center ? "fill-signal-soft stroke-signal-strong" : "fill-muted stroke-border"}
              strokeWidth={2}
            />
            <text x={at.x} y={at.y + (center ? CENTER_RADIUS : NODE_RADIUS) + 12} textAnchor="middle" className="fill-current text-[11px]">
              {nodeCaption(n)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
