import type { GraphNode } from "./databases-contracts";

export interface Point {
  x: number;
  y: number;
}

/** The ring sits this far out from the middle, as a share of the drawing's size: room for captions at the edge. */
const RING_RADIUS = 0.38;
/** Past this many nodes the ring is split in two, so captions don't overlap. */
const RING_CAPACITY = 24;
/** The inner ring, as a share of the outer one. */
const INNER_RING = 0.6;

/**
 * Where each node goes in a square drawing of `size`: the center node in
 * the middle and the rest evenly round a ring (two rings when there are
 * many). Deterministic, so the picture doesn't jump between renders.
 */
export function radialLayout(centerId: string | undefined, ids: readonly string[], size: number): Map<string, Point> {
  const middle = size / 2;
  const placed = new Map<string, Point>();
  const others = ids.filter((id) => id !== centerId);
  if (centerId !== undefined && ids.includes(centerId)) placed.set(centerId, { x: middle, y: middle });
  else if (others.length === 1) {
    placed.set(others[0] ?? "", { x: middle, y: middle });
    return placed;
  }
  const outer = middle * 2 * RING_RADIUS;
  const split = others.length > RING_CAPACITY;
  const rings = split
    ? [
        { ids: others.filter((_, i) => i % 2 === 0), radius: outer, turn: 0 },
        // The inner ring is turned half a step, so its captions sit between the outer ones.
        { ids: others.filter((_, i) => i % 2 === 1), radius: outer * INNER_RING, turn: 0.5 },
      ]
    : [{ ids: others, radius: outer, turn: 0 }];
  for (const ring of rings) {
    ring.ids.forEach((id, index) => {
      // From the top, clockwise.
      const angle = -Math.PI / 2 + ((index + ring.turn) / ring.ids.length) * 2 * Math.PI;
      placed.set(id, { x: middle + ring.radius * Math.cos(angle), y: middle + ring.radius * Math.sin(angle) });
    });
  }
  return placed;
}

/** Properties that usually hold a node's name, tried in order. */
const CAPTION_KEYS = ["name", "title", "label", "username", "email", "id", "uuid"];
/** Longer captions are cut: the drawing has room for a word or two. */
const CAPTION_MAX = 18;

/** A short caption for a node: its name-like property, else its first label. */
export function nodeCaption(node: GraphNode): string {
  for (const key of CAPTION_KEYS) {
    const value = node.properties[key];
    if (value !== undefined && value !== null && String(value) !== "") return cut(String(value));
  }
  return cut(node.labels[0] ?? node.id);
}

function cut(text: string): string {
  return text.length > CAPTION_MAX ? `${text.slice(0, CAPTION_MAX - 1)}…` : text;
}

/** Every property key across some nodes, sorted: the columns of a node table. */
export function propertyColumns(items: readonly { properties: Record<string, unknown> }[]): string[] {
  const keys = new Set<string>();
  for (const item of items) for (const key of Object.keys(item.properties)) keys.add(key);
  return [...keys].sort();
}
