import type { Layout } from './geometry.ts';
import { required } from './math.ts';
import type { Point, Station } from './math.ts';
import { nodeLevel, types, verge } from './network.ts';
import type { Network } from './network.ts';
import type { Profile } from './elevation.ts';
import { hermite, plan } from './elevation.ts';
import type { Pad, Planned } from './elevation-pads.ts';
import { padHeight } from './elevation-pads.ts';

// Where heights vary, as boxes, so the mesh builder only refines there.
export interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  step?: number; // How finely a mesh follows the heights here.
}

// One surface and its heights: a street, bend or transition along its rows, a junction over its
// area.
export interface Surface {
  key: string;
  pavement: Point[];
  rows?: Station[];
  limit: number;
  height: (s: number) => number; // Along the rows; a junction's at its node.
  level?: (p: Point) => number; // A junction's height at a point.
  flat: boolean;
}

export type Surfaced = Pick<Layout, 'samples' | 'streets' | 'bends' | 'transitions' | 'junctions'>;

// Made once per number: drawing a city in chunks asks for every key once per chunk, and a
// string seen before is quicker to look up.
export const roadKeys: string[] = [];

export const nodeKeys: string[] = [];

export const roadKey = (road: number): string => (roadKeys[road] ??= `road:${String(road)}`);

export const nodeKey = (node: number): string => (nodeKeys[node] ??= `node:${String(node)}`);

export interface Surfaces {
  lines: Profile[];
  list: Surface[];
  pads: Map<number, Pad>;
}

export const surfaceCache = new WeakMap<Surfaced, Surfaces>();

// Surfaces already made, by their pavement, with what they were made from: a layout that keeps a
// pavement (see LayoutMemo) and its heights keeps its surface.
export const madeSurfaces = new WeakMap<Point[], { from: unknown[]; surface: Surface }>();

export function surfaceOf(pavement: Point[], from: unknown[], make: () => Surface): Surface {
  const known = madeSurfaces.get(pavement);
  if (
    known?.from.length === from.length &&
    known.from.every((value, i) => Object.is(value, from[i]))
  ) {
    return known.surface;
  }
  const surface = make();
  madeSurfaces.set(pavement, { from, surface });
  return surface;
}

// `planned`, when given, is plan() of the same layout, already worked out.
export function surfaces(graph: Network, layout: Surfaced, planned?: Planned): Surfaces {
  const cached = surfaceCache.get(layout);
  if (cached !== undefined) return cached;
  const { lines, pads } = planned ?? plan(graph, layout.samples, layout.streets);
  const half = (road: number): number => {
    const type = required(graph.roads[road]).type;
    return types[type].half + verge(type);
  };
  const list: Surface[] = [
    ...layout.streets.map((street, road): Surface => {
      const line = required(lines[road]);
      const key = roadKey(road);
      const limit = half(road);
      return surfaceOf(street.pavement, [key, street.rows, limit, line], () => ({
        key,
        pavement: street.pavement,
        rows: street.rows,
        limit,
        height: line.at,
        flat: line.flat,
      }));
    }),
    ...[...layout.bends, ...layout.transitions].map((link): Surface => {
      const [a, b] = link.ends;
      const la = required(lines[a.road]);
      const lb = required(lines[b.road]);
      const key = nodeKey(link.node);
      const from = [key, link.rows, la, lb, a.s, b.s, a.start, b.start, half(a.road), half(b.road)];
      return surfaceOf(link.pavement, from, () => {
        // Walking the link from a to b runs toward a's node, then away from it along b.
        const curve = hermite(
          la.at(a.s),
          lb.at(b.s),
          (a.start ? -1 : 1) * la.grade(a.s),
          (b.start ? 1 : -1) * lb.grade(b.s),
          Math.max(1, required(link.rows.at(-1)).s),
        );
        return {
          key,
          pavement: link.pavement,
          rows: link.rows,
          limit: Math.max(half(a.road), half(b.road)),
          height: curve.at,
          flat: curve.flat,
        };
      });
    }),
    ...layout.junctions.map(({ pavement, node }): Surface => {
      const pad = pads.get(node);
      const level = nodeLevel(graph, node);
      const key = nodeKey(node);
      const from: unknown[] = [key, level];
      if (pad !== undefined) {
        from.push(pad.centre.x, pad.centre.y, pad.level, pad.gx, pad.gy, pad.flat);
        for (const seam of pad.seams) from.push(seam.a.x, seam.a.y, seam.b.x, seam.b.y, seam.h);
      }
      return surfaceOf(pavement, from, () => ({
        key,
        pavement,
        limit: 0,
        height: () => level,
        ...(pad !== undefined && !pad.flat && { level: (p: Point) => padHeight(pad, p) }),
        flat: pad?.flat ?? true,
      }));
    }),
  ];
  const result = { lines, list, pads };
  surfaceCache.set(layout, result);
  return result;
}

// Distance to a polyline and the distance along it there.
export function project(rows: Station[], p: Point): { d: number; s: number } {
  let best = { d: Infinity, s: 0 };
  for (let i = 1; i < rows.length; i++) {
    const a = required(rows[i - 1]);
    const b = required(rows[i]);
    const dx = b.p.x - a.p.x;
    const dy = b.p.y - a.p.y;
    const u = Math.max(
      0,
      Math.min(1, ((p.x - a.p.x) * dx + (p.y - a.p.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    const d = Math.hypot(p.x - a.p.x - dx * u, p.y - a.p.y - dy * u);
    if (d < best.d) best = { d, s: a.s + (b.s - a.s) * u };
  }
  return best;
}

// A surface's own height at a point, whatever lies above or below it.
export function heightOn(surface: Surface, p: Point): number {
  if (surface.level !== undefined) return surface.level(p);
  return surface.rows === undefined
    ? surface.height(0)
    : surface.height(project(surface.rows, p).s);
}
