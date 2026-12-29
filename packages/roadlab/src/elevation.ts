import type { Layout, Street } from './geometry.ts';
import { inside, overlaps, required } from './math.ts';
import type { Point, Station } from './math.ts';
import { nodeHeight, nodeLevel, types, verge } from './network.ts';
import { groundAt, highest } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import type { Network, RoadType } from './network.ts';

// Heights. Every node has a height, and every road a height line between its two nodes: a smooth
// curve that leaves and arrives at the grade the road has through each node, so a climb over
// several segments reads as one slope, and that never rises above or dips below its two nodes. Junctions are flat. Each surface carries its heights along
// its own sweep, and surfaces that pass over each other sit in different layers, each built and
// picked on its own, so a bridge never takes the height of the road below or cuts into it.

export const step = 3; // Metres per press of the elevation buttons.
export const deckDepth = 1.2; // A raised road's deck, from the asphalt down.
export const clearance = 4.5; // Least height between two levels that pass over each other.
const minimumSpan = 24; // Pier spacing along a raised road.

// Railway grade changes: the least radius of their vertical curves, in metres.
export const railRadius = 800;
export const maxGrade = (type: RoadType): number => (type === 'rail' ? 0.035 : 0.2);
// The steepest ground a road follows. Steeper than this it keeps this grade and leaves the ground,
// over a valley on a bridge. Well under the limit, so a road on a hillside has grade to spare for
// the height changes a builder asks for, and reads as a road rather than a roller coaster.
export const snapGrade = (type: RoadType): number => (type === 'rail' ? 0.025 : 0.08);
// A ground line's kinks are eased over this many metres: rail needs far gentler vertical curves.
const easing = (type: RoadType): number => (type === 'rail' ? 60 : 24);

export interface Profile {
  start: number; // Where the line starts along the road: after a junction, or 0.
  length: number;
  at: (s: number) => number;
  grade: (s: number) => number;
  // Change of grade per metre: one over the vertical radius.
  bend: (s: number) => number;
  flat: boolean;
}

// Hermite curve from height `a` with grade `ga` to `b` with grade `gb` over `length`.
function hermite(a: number, b: number, ga: number, gb: number, length: number): Profile {
  const flat = Math.abs(a - b) < 1e-6 && Math.abs(ga) < 1e-6 && Math.abs(gb) < 1e-6;
  return {
    start: 0,
    length,
    flat,
    at: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      const u2 = u * u;
      const u3 = u2 * u;
      return (
        (2 * u3 - 3 * u2 + 1) * a +
        (u3 - 2 * u2 + u) * length * ga +
        (-2 * u3 + 3 * u2) * b +
        (u3 - u2) * length * gb
      );
    },
    grade: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      const u2 = u * u;
      return (
        ((6 * u2 - 6 * u) * a) / length +
        (3 * u2 - 4 * u + 1) * ga +
        ((-6 * u2 + 6 * u) * b) / length +
        (3 * u2 - 2 * u) * gb
      );
    },
    bend: (s) => {
      const u = Math.max(0, Math.min(1, s / length));
      return (((12 * u - 6) * (a - b)) / length + (6 * u - 4) * ga + (6 * u - 2) * gb) / length;
    },
  };
}

// The ground a road runs on, from `from` to `to` along its rows: the terrain where it is gentle
// enough, else the gentlest line at the snap grade that clears it, so the road bridges a dip
// instead of following it down. It starts and ends on the ground at its two nodes, climbing at up
// to the grade limit where a node sits right by a slope.
function groundLine(
  terrain: Terrain,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
): Profile {
  const ds = 2;
  const n = Math.max(2, Math.ceil((to - from) / ds) + 1);
  const step = (to - from) / (n - 1);
  const ground = new Float64Array(n);
  let r = 0;
  for (let i = 0; i < n; i++) {
    const s = from + i * step;
    while (r < rows.length - 2 && required(rows[r + 1]).s < s) r++;
    const a = required(rows[r]);
    const b = required(rows[r + 1] ?? a);
    const u = b.s === a.s ? 0 : Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
    ground[i] = groundAt(terrain, {
      x: a.p.x + (b.p.x - a.p.x) * u,
      y: a.p.y + (b.p.y - a.p.y) * u,
    });
  }
  // The lowest line over the ground that never falls faster than the snap grade, walking either
  // way: it fills every dip with a gentle sag, and stands off every slope steeper than that.
  const g = snapGrade(type) * step;
  const forward = Float64Array.from(ground);
  const back = Float64Array.from(ground);
  for (let i = 1; i < n; i++)
    forward[i] = Math.max(required(forward[i]), required(forward[i - 1]) - g);
  for (let i = n - 2; i >= 0; i--) back[i] = Math.max(required(back[i]), required(back[i + 1]) - g);
  // Off the ground, it bridges a valley: a stretch whose ground falls more than a metre below the
  // ground where it leaves and lands. A steady climb steeper than the snap grade isn't one, and
  // the road climbs it on the ground; so is a stretch that runs off the road's end.
  const clear = Float64Array.from(ground);
  for (let i = 0; i < n;) {
    const over = (k: number): boolean =>
      Math.max(required(forward[k]), required(back[k])) > required(ground[k]) + 0.01;
    if (!over(i)) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < n && over(end + 1)) end++;
    if (i > 0 && end < n - 1) {
      let floor = Infinity;
      for (let k = i; k <= end; k++) floor = Math.min(floor, required(ground[k]));
      const lands = Math.min(required(ground[i - 1]), required(ground[end + 1]));
      if (floor < lands - 1) {
        for (let k = i; k <= end; k++) clear[k] = Math.max(required(forward[k]), required(back[k]));
      }
    }
    i = end + 1;
  }
  // Ground steeper than the limit the road can't follow at all: it clears that in the air too.
  const G = maxGrade(type);
  for (let i = 1; i < n; i++)
    clear[i] = Math.max(required(clear[i]), required(clear[i - 1]) - G * step);
  for (let i = n - 2; i >= 0; i--)
    clear[i] = Math.max(required(clear[i]), required(clear[i + 1]) - G * step);
  // Pinned to the ground at both nodes, leaving and arriving at no more than the grade limit.
  const [ha, hb] = ends;
  const line = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = i * step;
    const b = (n - 1 - i) * step;
    line[i] = Math.min(
      ha + G * a,
      hb + G * b,
      Math.max(required(clear[i]), ha - G * a, hb - G * b),
    );
  }
  // Ease the kinks: the average over a window that shrinks toward the pinned ends.
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = required(sums[i]) + required(line[i]);
  const reach = Math.max(0, Math.round(easing(type) / 2 / step));
  const eased = line.map((_, i) => {
    const k = Math.min(reach, i, n - 1 - i);
    return (required(sums[i + k + 1]) - required(sums[i - k])) / (2 * k + 1);
  });
  const index = (s: number): [number, number] => {
    const f = Math.max(0, Math.min(n - 1, (s - from) / step));
    const i = Math.min(n - 2, Math.floor(f));
    return [i, f - i];
  };
  const at = (s: number): number => {
    const [i, u] = index(s);
    return required(eased[i]) * (1 - u) + required(eased[i + 1]) * u;
  };
  const grade = (s: number): number => {
    const [i] = index(s);
    return (required(eased[i + 1]) - required(eased[i])) / step;
  };
  const flat = eased.every((h) => Math.abs(h - required(eased[0])) < 1e-6);
  // Its curvature is the easing's business; vertical curve checks are for the set heights.
  return { start: from, length: to - from, at, grade, bend: () => 0, flat };
}

// A road's height line runs between its visible ends where they meet a junction, which is flat,
// and between its nodes otherwise, so it carries on through bends and transitions.
export function profiles(
  graph: Network,
  samples: Station[][],
  streets: Pick<Street, 'rows' | 'fromJunction' | 'toJunction'>[],
): Profile[] {
  const lengths = samples.map((rows) => required(rows.at(-1)).s);
  const chord = graph.roads.map(
    (road, i) =>
      (nodeHeight(graph, road.b) - nodeHeight(graph, road.a)) / Math.max(1, required(lengths[i])),
  );
  const incident = graph.nodes.map((): number[] => []);
  graph.roads.forEach((road, i) => {
    incident[road.a]?.push(i);
    if (road.b !== road.a) incident[road.b]?.push(i);
  });
  // The road's grade at one of its ends, measured from a to b.
  const endGrade = (road: number, node: number, junction: boolean): number => {
    const roads = required(incident[node]);
    const own = required(chord[road]);
    if (roads.length === 1) return own;
    if (junction || roads.length > 2) return 0;
    const other = required(roads.find((i) => i !== road) ?? road);
    const arrives = required(graph.roads[road]).b === node;
    const leaves = required(graph.roads[other]).a === node;
    const next = (arrives === leaves ? 1 : -1) * required(chord[other]);
    // Carry the grade through only where the climb carries on. At a crest or where a ramp meets a
    // level span the node is level, so a bridge deck between two ramps stays flat instead of
    // bulging over them. Capped as in monotone splines, so the line never overshoots its nodes.
    if (own * next <= 0) return 0;
    const sign = own > 0 ? 1 : -1;
    return (
      sign *
      Math.min((Math.abs(own) + Math.abs(next)) / 2, 3 * Math.min(Math.abs(own), Math.abs(next)))
    );
  };
  return graph.roads.map((road, i) => {
    const street = required(streets[i]);
    const from = street.fromJunction ? required(street.rows[0]).s : 0;
    const to = street.toJunction ? required(street.rows.at(-1)).s : required(lengths[i]);
    const line = hermite(
      nodeHeight(graph, road.a),
      nodeHeight(graph, road.b),
      endGrade(i, road.a, street.fromJunction),
      endGrade(i, road.b, street.toJunction),
      Math.max(1, to - from),
    );
    // Set heights ride on the ground the road runs on.
    const terrain = graph.terrain;
    const ground =
      terrain === undefined
        ? undefined
        : groundLine(
            terrain,
            required(samples[i]),
            from,
            Math.max(from + 1, to),
            [
              nodeLevel(graph, road.a) - nodeHeight(graph, road.a),
              nodeLevel(graph, road.b) - nodeHeight(graph, road.b),
            ],
            road.type,
          );
    if (ground === undefined) {
      return {
        ...line,
        start: from,
        at: (s) => line.at(s - from),
        grade: (s) => line.grade(s - from),
        bend: (s) => line.bend(s - from),
      };
    }
    return {
      ...line,
      start: from,
      flat: line.flat && ground.flat,
      at: (s) => line.at(s - from) + ground.at(s),
      grade: (s) => line.grade(s - from) + ground.grade(s),
      bend: (s) => line.bend(s - from),
    };
  });
}

export function checkGrades(
  graph: Network,
  samples: Station[][],
  streets: Pick<Street, 'rows' | 'fromJunction' | 'toJunction'>[],
  fail: (message: string, where: { roads: number[] }) => void = (message) => {
    throw new Error(message);
  },
): void {
  for (const [i, profile] of profiles(graph, samples, streets).entries()) {
    if (profile.flat) continue;
    const type = required(graph.roads[i]).type;
    let steepest = 0;
    let sharpest = 0;
    for (let k = 0; k <= 32; k++) {
      const s = profile.start + (profile.length * k) / 32;
      steepest = Math.max(steepest, Math.abs(profile.grade(s)));
      sharpest = Math.max(sharpest, Math.abs(profile.bend(s)));
    }
    if (type === 'rail' && sharpest * railRadius > 1 + 1e-6) {
      fail(
        `Too sharp a change of grade: railways need vertical curves of ${String(railRadius)} m. Lengthen the segment or change the height less.`,
        { roads: [i] },
      );
    }
    if (steepest > maxGrade(type) + 1e-6) {
      // Name the road: a new junction can steepen a ramp next to it by taking its flat part.
      const { a, b } = required(graph.roads[i]);
      const percent = (grade: number): string => `${String(Math.round(grade * 1000) / 10)}%`;
      fail(
        `Too steep: N${String(a + 1)} to N${String(b + 1)} would climb ${percent(steepest)}, and ${
          type === 'rail' ? 'railways' : 'roads'
        } climb at most ${percent(maxGrade(type))}. Lengthen it or change the height less.`,
        { roads: [i] },
      );
    }
  }
}

// Where heights vary, as boxes, so the mesh builder only refines there.
export interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  step?: number; // How finely a mesh follows the heights here.
}

// One surface and its heights: a street, bend or transition along its rows, a junction flat.
export interface Surface {
  key: string;
  pavement: Point[];
  rows?: Station[];
  limit: number;
  height: (s: number) => number;
  flat: boolean;
}

type Surfaced = Pick<Layout, 'samples' | 'streets' | 'bends' | 'transitions' | 'junctions'>;
export const roadKey = (road: number): string => `road:${String(road)}`;
export const nodeKey = (node: number): string => `node:${String(node)}`;

const surfaceCache = new WeakMap<Surfaced, { lines: Profile[]; list: Surface[] }>();

export function surfaces(graph: Network, layout: Surfaced): { lines: Profile[]; list: Surface[] } {
  const cached = surfaceCache.get(layout);
  if (cached !== undefined) return cached;
  const lines = profiles(graph, layout.samples, layout.streets);
  const half = (road: number): number => {
    const type = required(graph.roads[road]).type;
    return types[type].half + verge(type);
  };
  const list: Surface[] = [
    ...layout.streets.map((street, road): Surface => {
      const line = required(lines[road]);
      return {
        key: roadKey(road),
        pavement: street.pavement,
        rows: street.rows,
        limit: half(road),
        height: line.at,
        flat: line.flat,
      };
    }),
    ...[...layout.bends, ...layout.transitions].map((link): Surface => {
      const [a, b] = link.ends;
      const la = required(lines[a.road]);
      const lb = required(lines[b.road]);
      // Walking the link from a to b runs toward a's node, then away from it along b.
      const curve = hermite(
        la.at(a.s),
        lb.at(b.s),
        (a.start ? -1 : 1) * la.grade(a.s),
        (b.start ? 1 : -1) * lb.grade(b.s),
        Math.max(1, required(link.rows.at(-1)).s),
      );
      return {
        key: nodeKey(link.node),
        pavement: link.pavement,
        rows: link.rows,
        limit: Math.max(half(a.road), half(b.road)),
        height: curve.at,
        flat: curve.flat,
      };
    }),
    ...layout.junctions.map(({ pavement, node }): Surface => ({
      key: nodeKey(node),
      pavement,
      limit: 0,
      height: () => nodeLevel(graph, node),
      flat: true,
    })),
  ];
  const result = { lines, list };
  surfaceCache.set(layout, result);
  return result;
}

// Distance to a polyline and the distance along it there.
function project(rows: Station[], p: Point): { d: number; s: number } {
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
  return surface.rows === undefined
    ? surface.height(0)
    : surface.height(project(surface.rows, p).s);
}

export interface Elevation {
  // Height of the road surface at a point: the top surface there, else the nearest road close by,
  // else the ground.
  at: (p: Point) => number;
  // Height of the top surface at a point, or undefined off the roads.
  surface: (p: Point) => number | undefined;
  // Height along road `road` at curve parameter `t`.
  road: (road: number, t: number) => number;
  sloped: Box[];
  raised: boolean;
  top: number; // The highest a surface or the ground goes.
  ground: (p: Point) => number; // The terrain, under everything.
}

const cell = 6;
// Every how many rows a lookup piece ends, so pieces are about 2 m long.
const stride = (rows: readonly Station[]): number => {
  const spacing = required(rows.at(-1)).s / Math.max(1, rows.length - 1);
  return Math.max(1, Math.round(2 / Math.max(spacing, 1e-3)));
};
const cache = new WeakMap<Layout, Map<number, Elevation>>();

// The height field of one layer, or of all of them when `layer` is left out.
export function elevation(graph: Network, layout: Layout, layer = -1): Elevation {
  let fields = cache.get(layout);
  if (fields === undefined) {
    fields = new Map();
    cache.set(layout, fields);
  }
  const cached = fields.get(layer);
  if (cached !== undefined) return cached;
  const { lines, list } = surfaces(graph, layout);
  const layerOf = (key: string): number => layout.layers.get(key) ?? 0;
  const terrain = graph.terrain;
  const raised = terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0);
  const segments: { a: Station; b: Station; surface: Surface; layer: number }[] = [];
  const grid = new Map<number, number[]>();
  const cellKey = (x: number, y: number): number => x * 65_536 + y;
  const sloped: Box[] = [];
  const pads: { surface: Surface; box: Box; layer: number }[] = [];
  // The pads whose boxes touch each cell, so a lookup checks a few rather than every junction.
  const padGrid = new Map<number, number[]>();
  if (raised) {
    for (const surface of list) {
      const own = layerOf(surface.key);
      if (layer >= 0 && own !== layer) continue;
      const rows = surface.rows;
      if (rows === undefined) {
        const box = boxOf(surface.pavement, 6);
        for (let x = Math.floor(box.minX / cell); x <= Math.floor(box.maxX / cell); x++) {
          for (let y = Math.floor(box.minY / cell); y <= Math.floor(box.maxY / cell); y++) {
            const key = cellKey(x, y);
            const found = padGrid.get(key);
            if (found === undefined) padGrid.set(key, [pads.length]);
            else found.push(pads.length);
          }
        }
        pads.push({ surface, box, layer: own });
        continue;
      }
      // Pieces of at least 2 m: rail rows come every half metre, and every lookup near a road
      // checks each piece in its cell. A cell holds the pieces within a little of the pavement;
      // points beyond that only need a rough height, and junction pads cover their own corners.
      const near = surface.limit + 2;
      const every = stride(rows);
      const kept = rows.filter((_, i) => i === 0 || i === rows.length - 1 || i % every === 0);
      for (let i = 1; i < kept.length; i++) {
        const a = required(kept[i - 1]);
        const b = required(kept[i]);
        const index = segments.length;
        segments.push({ a, b, surface, layer: own });
        const x0 = Math.floor((Math.min(a.p.x, b.p.x) - near) / cell);
        const x1 = Math.floor((Math.max(a.p.x, b.p.x) + near) / cell);
        const y0 = Math.floor((Math.min(a.p.y, b.p.y) - near) / cell);
        const y1 = Math.floor((Math.max(a.p.y, b.p.y) + near) / cell);
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            const key = cellKey(x, y);
            const found = grid.get(key);
            if (found === undefined) grid.set(key, [index]);
            else found.push(index);
          }
        }
      }
      if (!surface.flat) {
        for (let i = 0; i < rows.length - 1; i += 8) {
          const piece = rows.slice(i, i + 9);
          // Flat triangles sag below a curving height line by bend times step squared over 8.
          // Keep that under the gap between asphalt and paint, or paint sinks on steep ramps.
          let bend = 0;
          const [first, last] = [required(rows[0]).s + 1, required(rows.at(-1)).s - 1];
          for (const row of piece) {
            // Sampled inside the road: past a dead end the line stops with a kink.
            const s = Math.max(first, Math.min(last, row.s));
            const d = 1;
            bend = Math.max(
              bend,
              Math.abs(surface.height(s + d) - 2 * surface.height(s) + surface.height(s - d)) /
                (d * d),
            );
          }
          sloped.push({
            ...boxOf(
              piece.map(({ p }) => p),
              surface.limit + 1,
            ),
            step: Math.max(1.5, Math.min(6, Math.sqrt((8 * 0.008) / Math.max(bend, 1e-9)))),
          });
        }
      }
    }
  }
  // Per layer, the nearest sweep decides; across layers the top surface wins.
  // The best sweep per layer, reused by every lookup: a map per lookup cost more than the lookup.
  const count = 1 + Math.max(0, ...list.map((surface) => layerOf(surface.key)));
  const bestD = new Float64Array(count);
  const bestH = new Float64Array(count);
  const bestOn = new Uint8Array(count);
  const consider = (own: number, d: number, on: boolean, h: () => number): void => {
    const was = bestOn[own] === 1;
    const current = required(bestD[own]);
    if ((on && !was) || (on === was && d < current)) {
      bestD[own] = d;
      bestH[own] = h();
      bestOn[own] = on ? 1 : 0;
    }
  };
  // Meshes ask for the same corners many times, once per triangle and wall that shares them.
  // Keyed by the point to the millimetre, as one number: exact within 67 km of the origin.
  const memo = new Map<number, { top: number | undefined; near: number | undefined }>();
  const query = (p: Point): { top: number | undefined; near: number | undefined } => {
    const key = Math.round(p.x * 1000) * 134_217_728 + Math.round(p.y * 1000);
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (memo.size > 1_000_000) memo.clear();
    const found = lookup(p);
    memo.set(key, found);
    return found;
  };
  const lookup = (p: Point): { top: number | undefined; near: number | undefined } => {
    bestD.fill(Infinity);
    bestOn.fill(0);
    // A junction counts on its outline too, and reaches out like a street does: its corners are
    // often farther from the streets' sweeps than they reach, and must not fall to the ground.
    const cellAt = cellKey(Math.floor(p.x / cell), Math.floor(p.y / cell));
    for (const index of padGrid.get(cellAt) ?? []) {
      const { surface, box, layer: own } = required(pads[index]);
      if (!inBox(p, box)) continue;
      const d = inside(p, surface.pavement) ? 0 : edgeDistance(p, surface.pavement);
      consider(own, d, d <= 0.05, () => surface.height(0));
    }
    const found = grid.get(cellKey(Math.floor(p.x / cell), Math.floor(p.y / cell)));
    for (const index of found ?? []) {
      const { a, b, surface, layer: own } = required(segments[index]);
      const dx = b.p.x - a.p.x;
      const dy = b.p.y - a.p.y;
      const u = Math.max(
        0,
        Math.min(1, ((p.x - a.p.x) * dx + (p.y - a.p.y) * dy) / (dx * dx + dy * dy || 1)),
      );
      const d = Math.hypot(p.x - a.p.x - dx * u, p.y - a.p.y - dy * u);
      // A road the point is on beats a nearer one it is only beside: the edge of a wide avenue
      // can sit closer to a narrow slip's centre line than to its own.
      consider(own, d, d <= surface.limit + 0.05, () => surface.height(a.s + (b.s - a.s) * u));
    }
    let top: number | undefined;
    let near: number | undefined;
    let nearest = Infinity;
    for (let own = 0; own < count; own++) {
      const d = required(bestD[own]);
      if (d === Infinity) continue;
      const h = required(bestH[own]);
      if (bestOn[own] === 1 && (top === undefined || h > top)) top = h;
      if (d < nearest) {
        nearest = d;
        near = h;
      }
    }
    return { top, near };
  };
  const result: Elevation = {
    raised,
    sloped,
    top: highest(terrain) + Math.max(0, ...graph.nodes.map((node) => node.h ?? 0)),
    ground: (p) => groundAt(terrain, p),
    at: (p) => {
      if (!raised) return 0;
      const { top, near } = query(p);
      return top ?? near ?? groundAt(terrain, p);
    },
    surface: (p) => {
      if (!raised) {
        return list.some(
          (surface) =>
            (surface.rows === undefined
              ? inside(p, surface.pavement)
              : project(surface.rows, p).d <= surface.limit) &&
            (layer < 0 || layerOf(surface.key) === layer),
        )
          ? 0
          : undefined;
      }
      return query(p).top;
    },
    road: (road, t) => {
      if (!raised) return 0;
      const rows = required(layout.samples[road]);
      const i = Math.max(
        1,
        rows.findIndex((row) => row.t >= t),
      );
      const a = required(rows[i - 1]);
      const b = required(rows[i] ?? a);
      const u = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      return required(lines[road]).at(a.s + (b.s - a.s) * u);
    },
  };
  fields.set(layer, result);
  return result;
}

// The height field a road and its marks follow: its own layer's, so a road under a bridge keeps
// its marks on itself.
export const roadField = (graph: Network, layout: Layout, road: number): Elevation =>
  elevation(graph, layout, layout.layers.size === 0 ? -1 : (layout.layers.get(roadKey(road)) ?? 0));
export const nodeField = (graph: Network, layout: Layout, node: number): Elevation =>
  elevation(graph, layout, layout.layers.size === 0 ? -1 : (layout.layers.get(nodeKey(node)) ?? 0));

const boxOf = (points: Point[], pad: number): Box => ({
  minX: Math.min(...points.map((p) => p.x)) - pad,
  maxX: Math.max(...points.map((p) => p.x)) + pad,
  minY: Math.min(...points.map((p) => p.y)) - pad,
  maxY: Math.max(...points.map((p) => p.y)) + pad,
});
const inBox = (p: Point, box: Box): boolean =>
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
export function piers(graph: Network, layout: Layout, keep: (road: number) => boolean): Point[][] {
  const lift = elevation(graph, layout);
  if (!lift.raised) return [];
  const { list } = surfaces(graph, layout);
  return layout.streets.flatMap((street, road) => {
    if (!keep(road)) return [];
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
function edgeDistance(p: Point, poly: readonly Point[]): number {
  let best = Infinity;
  for (const [i, a] of poly.entries()) {
    const b = required(poly[(i + 1) % poly.length]);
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
