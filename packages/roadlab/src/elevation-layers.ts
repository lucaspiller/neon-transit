import type { Layout } from './geometry.ts';
import { inside, overlaps, required } from './math.ts';
import type { Point } from './math.ts';
import { types } from './network.ts';
import type { Network } from './network.ts';
import { deckDepth, elevation, minimumSpan } from './elevation.ts';
import type { Box, Surface } from './elevation-surfaces.ts';
import { heightOn, roadKey, surfaces } from './elevation-surfaces.ts';

// Two numbers per point, keyed by its coordinates in whole millimetres (exact within 2,000 km of
// the origin), in a table of plain numbers: a Map makes an object per entry, and the collector's
// work outweighed the lookups. Undefined is kept as NaN. Once it holds `most` entries, the next
// starts it again empty.
export class PointMemo {
  /** Every memo made, to empty them all when a thread goes idle (trimPointMemos). */
  private static readonly made = new Set<WeakRef<PointMemo>>();

  private size = 0;
  private mask = 0;
  private keys = new Int32Array(0);
  private values = new Float64Array(0);
  private used = new Uint8Array(0);
  private readonly most: number;

  constructor(most: number) {
    this.most = most;
    this.reset(1 << 12);
    PointMemo.made.add(new WeakRef(this));
  }

  /**
   * Empties every memo, back to its first few kilobytes: a full one holds 25 MB, and a thread
   * done building keeps its layouts and so their memos. A memo only spares lookups, so what it
   * answers afterwards is the same.
   */
  static trimAll(): void {
    for (const ref of PointMemo.made) {
      const memo = ref.deref();
      if (memo === undefined) PointMemo.made.delete(ref);
      else if (memo.size > 0) memo.reset(1 << 12);
    }
  }

  private reset(slots: number): void {
    this.size = 0;
    this.mask = slots - 1;
    this.keys = new Int32Array(slots * 2);
    this.values = new Float64Array(slots * 2);
    this.used = new Uint8Array(slots);
  }

  private hash(x: number, y: number): number {
    const h = Math.imul(Math.imul(x, 0x9e3779b1) ^ y, 0x85ebca6b);
    return (h ^ (h >>> 15)) & this.mask;
  }

  // The slot holding millimetre point (x, y), or -1.
  find(x: number, y: number): number {
    for (let i = this.hash(x, y); this.used[i] === 1; i = (i + 1) & this.mask) {
      if (this.keys[i * 2] === x && this.keys[i * 2 + 1] === y) return i;
    }
    return -1;
  }

  top(slot: number): number | undefined {
    const v = this.values[slot * 2] ?? NaN;
    return Number.isNaN(v) ? undefined : v;
  }

  near(slot: number): number | undefined {
    const v = this.values[slot * 2 + 1] ?? NaN;
    return Number.isNaN(v) ? undefined : v;
  }

  set(x: number, y: number, top: number | undefined, near: number | undefined): void {
    if (this.size >= this.most) this.reset(this.mask + 1);
    else if (this.size * 2 >= this.mask + 1) this.grow();
    let i = this.hash(x, y);
    while (this.used[i] === 1) i = (i + 1) & this.mask;
    this.used[i] = 1;
    this.keys[i * 2] = x;
    this.keys[i * 2 + 1] = y;
    this.values[i * 2] = top ?? NaN;
    this.values[i * 2 + 1] = near ?? NaN;
    this.size++;
  }

  private grow(): void {
    const { keys, values, used } = this;
    this.reset((this.mask + 1) * 2);
    for (let i = 0; i < used.length; i++) {
      if (used[i] === 1) {
        this.set(keys[i * 2] ?? 0, keys[i * 2 + 1] ?? 0, values[i * 2], values[i * 2 + 1]);
      }
    }
  }
}

export const boxOf = (points: Point[], pad: number): Box => ({
  minX: Math.min(...points.map((p) => p.x)) - pad,
  maxX: Math.max(...points.map((p) => p.x)) + pad,
  minY: Math.min(...points.map((p) => p.y)) - pad,
  maxY: Math.max(...points.map((p) => p.y)) + pad,
});

export const inBox = (p: Point, box: Box): boolean =>
  p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;

// Least height difference between two overlapping surfaces, measured where they overlap.
export function separation(a: Surface, b: Surface): number {
  const samples = (from: Surface, over: Surface): Point[] => {
    const box = boxOf(over.pavement, 0);
    return (from.rows?.map(({ p }) => p) ?? from.pavement).filter(
      (p) => inBox(p, box) && inside(p, over.pavement),
    );
  };
  let points = [...samples(a, b), ...samples(b, a)];
  if (points.length === 0) {
    points = [
      ...a.pavement.filter((p) => inside(p, b.pavement)),
      ...b.pavement.filter((p) => inside(p, a.pavement)),
    ];
  }
  if (points.length === 0) return 0;
  return Math.min(...points.map((p) => Math.abs(heightOn(a, p) - heightOn(b, p))));
}

// Layers: surfaces that pass over each other go in different layers, lower ones first.
export function layers(
  list: Surface[],
  conflicts: readonly (readonly [number, number])[],
): Map<string, number> {
  const result = new Map<string, number>();
  if (conflicts.length === 0) return result;
  const neighbours = list.map((): number[] => []);
  for (const [a, b] of conflicts) {
    required(neighbours[a]).push(b);
    required(neighbours[b]).push(a);
  }
  const level = list.map((surface) =>
    surface.rows === undefined
      ? surface.height(0)
      : surface.height(required(surface.rows[surface.rows.length >> 1]).s),
  );
  const order = list.map((_, i) => i).sort((a, b) => required(level[a]) - required(level[b]));
  const assigned = new Map<number, number>();
  for (const i of order) {
    const taken = new Set(required(neighbours[i]).map((j) => assigned.get(j)));
    let layer = 0;
    while (taken.has(layer)) layer++;
    assigned.set(i, layer);
    if (layer > 0) result.set(required(list[i]).key, layer);
  }
  return result;
}

// Pier footprints under raised roads: a row every span or so, where there is room underneath and
// nothing else in the way.
// `keep` picks the roads: a test for each, or the list of them in order.
export function piers(
  graph: Network,
  layout: Layout,
  keep: ((road: number) => boolean) | readonly number[],
): Point[][] {
  const lift = elevation(graph, layout);
  if (!lift.raised) return [];
  const { list } = surfaces(graph, layout);
  const roads =
    typeof keep === 'function'
      ? layout.streets.flatMap((_, road) => (keep(road) ? [road] : []))
      : keep;
  return roads.flatMap((road) => {
    const street = required(layout.streets[road]);
    const type = required(graph.roads[road]).type;
    const rows = street.rows;
    const first = required(rows[0]);
    const span = required(rows.at(-1)).s - first.s;
    const count = Math.max(1, Math.round(span / minimumSpan));
    const half = types[type].half * 0.6;
    return Array.from({ length: count }, (_, k) => first.s + ((k + 0.5) * span) / count).flatMap(
      (s) => {
        const row = rows.find((r) => r.s >= s) ?? first;
        if (lift.road(road, row.t) - lift.ground(row.p) < deckDepth + 2) return [];
        const { p, dir } = row;
        const side = { x: -dir.y, y: dir.x };
        const corner = (along: number, across: number): Point => ({
          x: p.x + dir.x * along + side.x * across,
          y: p.y + dir.y * along + side.y * across,
        });
        const footprint = [
          corner(-0.6, -half),
          corner(0.6, -half),
          corner(0.6, half),
          corner(-0.6, half),
        ];
        const own = roadKey(road);
        const blocked = list.some(
          (surface) => surface.key !== own && overlaps(footprint, surface.pavement),
        );
        return blocked ? [] : [footprint];
      },
    );
  });
}

// Distance from a point to a polygon's outline.
export function edgeDistance(p: Point, poly: readonly Point[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = required(poly[i]);
    const b = required(poly[i + 1 === poly.length ? 0 : i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const u = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(p.x - a.x - dx * u, p.y - a.y - dy * u));
  }
  return best;
}
