import type { Layout, Street } from './geometry.ts';
import { inside, overlaps, required } from './math.ts';
import type { Point, Station } from './math.ts';
import { nodeHeight, nodeLevel, types, verge } from './network.ts';
import { groundAt, highest } from './terrain.ts';
import type { Terrain } from './terrain.ts';
import type { Network, RoadType } from './network.ts';

// Heights. Every node has a height, and every road a height line between its two nodes: a smooth
// curve that leaves and arrives at the grade the road has through each node, so a climb over
// several segments reads as one slope, and that never rises above or dips below its two nodes.
// A junction on the ground tilts with it (see Pad), and a raised one is level. Each surface carries
// its heights along its own sweep, and surfaces that pass over each other sit in different layers, each built and
// picked on its own, so a bridge never takes the height of the road below or cuts into it.

export const step = 3; // Metres per press of the elevation buttons.
export const deckDepth = 1.2; // A raised road's deck, from the asphalt down.
export const clearance = 4.5; // Least height between two levels that pass over each other.
const minimumSpan = 24; // Pier spacing along a raised road.

// Railway grade changes: the least radius of their vertical curves, in metres.
export const railRadius = 800;
// Paths are steps where they need to be: any grade a walker can climb.
export const maxGrade = (type: RoadType): number =>
  type === 'rail' ? 0.035 : type === 'path' ? 1 : 0.2;
// The steepest ground a road follows. Steeper than this it keeps this grade and leaves the ground,
// over a valley on a bridge. Well under the limit, so a road on a hillside has grade to spare for
// the height changes a builder asks for, and reads as a road rather than a roller coaster.
export const snapGrade = (type: RoadType): number => (type === 'rail' ? 0.025 : 0.08);
// A ground line's kinks are eased over this many metres: rail needs far gentler vertical curves.
const easing = (type: RoadType): number => (type === 'rail' ? 60 : 24);
// The steepest a junction on the ground tilts with it: the steepest ground a road follows.
const tilt = 0.08;
// How much more a junction's edge may rise or fall toward a street that can't reach it otherwise,
// per metre from its node: with the tilt, its edges never climb from the node faster than a road.
const bendGrade = 0.2 - tilt;

export interface Profile {
  start: number; // Where the line starts along the road: after a junction, or 0.
  length: number;
  at: (s: number) => number;
  grade: (s: number) => number;
  // Change of grade per metre: one over the vertical radius.
  bend: (s: number) => number;
  flat: boolean;
  // Its ends are farther apart in height than the grade limit climbs over its length, so it
  // climbs steeper to meet them.
  strained: boolean;
}

// Hermite curve from height `a` with grade `ga` to `b` with grade `gb` over `length`.
function hermite(a: number, b: number, ga: number, gb: number, length: number): Profile {
  const flat = Math.abs(a - b) < 1e-6 && Math.abs(ga) < 1e-6 && Math.abs(gb) < 1e-6;
  return {
    start: 0,
    length,
    flat,
    strained: false,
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

// Ground lines already worked out, by the rows they ran along. Rows are only shared between
// layouts through a LayoutMemo, which hands out the same rows for the same curve and never
// changes them, so a line is reused only for the same rows, span, ends, type and terrain.
const grounds = new WeakMap<
  Station[],
  {
    terrain: Terrain;
    from: number;
    to: number;
    ends: readonly [number, number];
    type: RoadType;
    line: Profile;
  }[]
>();

function groundLine(
  terrain: Terrain,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
): Profile {
  let known = grounds.get(rows);
  const hit = known?.find(
    (k) =>
      k.terrain === terrain &&
      Object.is(k.from, from) &&
      Object.is(k.to, to) &&
      Object.is(k.ends[0], ends[0]) &&
      Object.is(k.ends[1], ends[1]) &&
      k.type === type,
  );
  if (hit !== undefined) return hit.line;
  const line = freshGroundLine(terrain, rows, from, to, ends, type);
  if (known === undefined) {
    known = [];
    grounds.set(rows, known);
  }
  // A few per rows: a road whose ends move again and again keeps only its latest.
  if (known.length >= 4) known.shift();
  known.push({ terrain, from, to, ends: [ends[0], ends[1]], type, line });
  return line;
}

// The ground a road runs on, from `from` to `to` along its rows: the terrain where it is gentle
// enough, else the gentlest line at the snap grade that clears it, so the road bridges a dip
// instead of following it down. It starts and ends on the ground at its two nodes, climbing at up
// to the grade limit where a node sits right by a slope.
function freshGroundLine(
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
  // Pinned to its ends, leaving and arriving at no more than the grade limit. Ends too far apart
  // in height for that still meet it, by a straight climb steeper than the limit: a step at
  // either end would be worse, and the layout reports it (see checkGrades).
  const [ha, hb] = ends;
  const strained = Math.abs(ha - hb) > G * (to - from) + 1e-6;
  const line = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = i * step;
    const b = (n - 1 - i) * step;
    line[i] = strained
      ? ha + ((hb - ha) * i) / (n - 1)
      : Math.min(ha + G * a, hb + G * b, Math.max(required(clear[i]), ha - G * a, hb - G * b));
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
  return { start: from, length: to - from, at, grade, bend: () => 0, flat, strained };
}

// A junction on the ground: a surface through its node's level that tilts with the ground, and
// meets each street at the street's own height, level across. Raised junctions and those on flat
// ground have none, and are level at their node.
export interface Pad {
  centre: Point;
  level: number;
  gx: number; // The tilt: the plane's grade along x and y.
  gy: number;
  seams: Seam[];
  flat: boolean;
}
// Where a street meets the junction: a level edge across the street from `a` to `b`.
interface Seam {
  a: Point;
  b: Point;
  h: number;
}

const plane = (pad: Pad, p: Point): number =>
  pad.level + pad.gx * (p.x - pad.centre.x) + pad.gy * (p.y - pad.centre.y);

// A pad's height at a point: the plane, bent near each seam to meet that street exactly. Each
// seam's difference from the plane blends in by inverse square distance against the node, which
// keeps the plane, so the bend fades toward the middle and the node stays at its level.
export function padHeight(pad: Pad, p: Point): number {
  const base = plane(pad, p);
  if (pad.flat) return base;
  const dc = (p.x - pad.centre.x) ** 2 + (p.y - pad.centre.y) ** 2;
  if (dc < 1e-12) return base;
  let weights = 1 / dc;
  let sum = 0;
  for (const { a, b, h } of pad.seams) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const u = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    const q = { x: a.x + dx * u, y: a.y + dy * u };
    const off = h - plane(pad, q);
    const d = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    if (d < 1e-12) return base + off;
    weights += 1 / d;
    sum += off / d;
  }
  return base + sum / weights;
}

type Streets = Pick<Street, 'rows' | 'fromJunction' | 'toJunction'>[];

// The last terrain seen. A city generator hands over a fresh copy of the same ground for every
// layout: one equal to the last stands in for it, so lines worked out on it are found again.
let lastTerrain: Terrain | undefined;
const standIns = new WeakMap<Terrain, Terrain>();
function sameTerrain(terrain: Terrain | undefined): Terrain | undefined {
  const last = lastTerrain;
  if (terrain === undefined || terrain === last) return terrain;
  const known = standIns.get(terrain);
  if (known !== undefined) return known;
  if (
    last?.x0 === terrain.x0 &&
    last.y0 === terrain.y0 &&
    last.spacing === terrain.spacing &&
    last.cols === terrain.cols &&
    last.rows === terrain.rows &&
    last.heights.length === terrain.heights.length &&
    last.heights.every((h, i) => Object.is(h, terrain.heights[i]))
  ) {
    standIns.set(terrain, last);
    return last;
  }
  lastTerrain = terrain;
  return terrain;
}

// Where a street's two ends meet a junction: the middle of the end, the edge across it, and the
// ground there. Kept by the street's rows, which a memo keeps while the street is unchanged.
interface Edge {
  p: Point;
  a: Point;
  b: Point;
  ground: number;
}
const edgeCache = new WeakMap<
  readonly Station[],
  { type: RoadType; terrain: Terrain; edges: [Edge, Edge] }
>();
function edgesOf(rows: readonly Station[], type: RoadType, terrain: Terrain): [Edge, Edge] {
  const known = edgeCache.get(rows);
  if (known?.type === type && known.terrain === terrain) return known.edges;
  const half = types[type].half + verge(type);
  const edge = ({ p, dir }: Station): Edge => {
    const side = { x: -dir.y * half, y: dir.x * half };
    return {
      p,
      a: { x: p.x - side.x, y: p.y - side.y },
      b: { x: p.x + side.x, y: p.y + side.y },
      ground: groundAt(terrain, p),
    };
  };
  const edges: [Edge, Edge] = [edge(required(rows[0])), edge(required(rows.at(-1)))];
  edgeCache.set(rows, { type, terrain, edges });
  return edges;
}

export interface Planned {
  lines: Profile[];
  pads: Map<number, Pad>;
}

// Heights for every road and junction: the pads, then each road's line between their seams.
export function plan(graph: Network, samples: Station[][], streets: Streets): Planned {
  const lengths = samples.map((rows) => required(rows.at(-1)).s);
  // Where each road's line runs, and the ground it starts and ends on: the junction's edge
  // where it meets one, else the ground at its node.
  const span = graph.roads.map((_, i) => {
    const street = required(streets[i]);
    const from = street.fromJunction ? required(street.rows[0]).s : 0;
    const to = street.toJunction ? required(street.rows.at(-1)).s : required(lengths[i]);
    return { from, to };
  });
  const ends = graph.roads.map((road): [number, number] => [
    nodeLevel(graph, road.a) - nodeHeight(graph, road.a),
    nodeLevel(graph, road.b) - nodeHeight(graph, road.b),
  ]);
  const pads = new Map<number, Pad>();
  const terrain = sameTerrain(graph.terrain);
  // The seams of each junction on the ground, with the road end each one belongs to.
  const seamsAt = new Map<
    number,
    { road: number; end: 0 | 1; seam: Seam; p: Point; ground: number }[]
  >();
  if (terrain !== undefined) {
    const edges = graph.roads.map((road, i) =>
      edgesOf(required(streets[i]).rows, road.type, terrain),
    );
    graph.roads.forEach((road, i) => {
      const street = required(streets[i]);
      const edge = required(edges[i]);
      for (const end of [0, 1] as const) {
        const node = end === 0 ? road.a : road.b;
        if (!(end === 0 ? street.fromJunction : street.toJunction)) continue;
        if (nodeHeight(graph, node) !== 0) continue;
        const { p, a, b, ground } = edge[end];
        const list = seamsAt.get(node) ?? [];
        list.push({ road: i, end, seam: { a, b, h: 0 }, p, ground });
        seamsAt.set(node, list);
      }
    });
    for (const [node, seams] of seamsAt) {
      const centre = required(graph.nodes[node]);
      const level = nodeLevel(graph, node);
      // The plane through the node that best fits the ground where the streets meet it.
      let [sxx, sxy, syy, sxh, syh] = [0, 0, 0, 0, 0];
      for (const { p, ground } of seams) {
        const dx = p.x - centre.x;
        const dy = p.y - centre.y;
        const dh = ground - level;
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
        sxh += dx * dh;
        syh += dy * dh;
      }
      const det = sxx * syy - sxy * sxy;
      let gx = det > 1e-6 ? (sxh * syy - syh * sxy) / det : 0;
      let gy = det > 1e-6 ? (syh * sxx - sxh * sxy) / det : 0;
      const grade = Math.hypot(gx, gy);
      if (grade > tilt) {
        gx *= tilt / grade;
        gy *= tilt / grade;
      }
      const pad: Pad = { centre, level, gx, gy, seams: seams.map(({ seam }) => seam), flat: true };
      for (const { road, end, seam, p } of seams) {
        seam.h = plane(pad, p);
        required(ends[road])[end] = seam.h;
      }
      pads.set(node, pad);
    }
    // A street that can't climb from one seam to the other within the grade limit bends the
    // junctions' edges toward each other, as far as they can go. Each plane fits all of its
    // junction's streets, so it can climb less along one than the ground does: one that is
    // steeper than its ground also bends them, but only back toward the ground, so a short
    // street between two such junctions follows its ground rather than a creased 20% ramp.
    graph.roads.forEach((road, i) => {
      const { from, to } = required(span[i]);
      const heights = required(ends[i]);
      const length = Math.max(1, to - from);
      const rise = Math.abs(heights[0] - heights[1]);
      const must = rise - maxGrade(road.type) * length;
      const edge = required(edges[i]);
      const climb = Math.abs(edge[0].ground - edge[1].ground) / length;
      const gentle = rise - Math.max(snapGrade(road.type), climb) * length;
      if (must <= 0 && gentle <= 0) return;
      const ground = [edge[0].ground, edge[1].ground];
      const own = [0, 1].map((end) =>
        seamsAt.get(end === 0 ? road.a : road.b)?.find((s) => s.road === i && s.end === end),
      );
      const room = own.map((s, end) => {
        if (s === undefined) return 0;
        const pad = required(pads.get(end === 0 ? road.a : road.b));
        const d = Math.hypot(s.p.x - pad.centre.x, s.p.y - pad.centre.y);
        return Math.max(0, bendGrade * d - Math.abs(s.seam.h - plane(pad, s.p)));
      });
      const higher = heights[0] > heights[1] ? 0 : 1;
      // First each seam back toward its own ground, then whatever the limit still needs.
      const toward = room.map((r, end) => {
        const off = required(heights[end]) - required(ground[end]);
        return Math.min(r, Math.max(0, end === higher ? off : -off));
      });
      const towardTotal = required(toward[0]) + required(toward[1]);
      const soft = Math.min(Math.max(0, gentle), towardTotal);
      const first = toward.map((t) => (towardTotal > 0 ? (soft * t) / towardTotal : 0));
      const left = room.map((r, end) => r - required(first[end]));
      const leftTotal = required(left[0]) + required(left[1]);
      const hard = Math.min(Math.max(0, must - soft), leftTotal);
      own.forEach((s, end) => {
        if (s === undefined) return;
        const extra = leftTotal > 0 ? (hard * required(left[end])) / leftTotal : 0;
        const shift = required(first[end]) + extra;
        s.seam.h += end === higher ? -shift : shift;
        heights[end] = s.seam.h;
      });
    });
    for (const pad of pads.values()) {
      pad.flat =
        Math.abs(pad.gx) < 1e-9 &&
        Math.abs(pad.gy) < 1e-9 &&
        pad.seams.every((seam) => Math.abs(seam.h - pad.level) < 1e-6);
    }
  }
  const lines = profileLines(graph, samples, streets, span, ends);
  return { lines, pads };
}

// A road's height line runs between its visible ends where they meet a junction, which is flat,
// and between its nodes otherwise, so it carries on through bends and transitions.
export const profiles = (graph: Network, samples: Station[][], streets: Streets): Profile[] =>
  plan(graph, samples, streets).lines;

function profileLines(
  graph: Network,
  samples: Station[][],
  streets: Streets,
  span: { from: number; to: number }[],
  ends: [number, number][],
): Profile[] {
  const chord = new Float64Array(graph.roads.length);
  // How many roads meet at each node, and the first two.
  const degree = new Int32Array(graph.nodes.length);
  const firstTwo = new Int32Array(2 * graph.nodes.length);
  const meet = (node: number, road: number): void => {
    const k = degree[node] ?? 0;
    if (k < 2) firstTwo[2 * node + k] = road;
    degree[node] = k + 1;
  };
  graph.roads.forEach((road, i) => {
    const length = required(samples[i]?.at(-1)).s;
    chord[i] = (nodeHeight(graph, road.b) - nodeHeight(graph, road.a)) / Math.max(1, length);
    meet(road.a, i);
    if (road.b !== road.a) meet(road.b, i);
  });
  // The road's grade at one of its ends, measured from a to b.
  const endGrade = (road: number, node: number, junction: boolean): number => {
    const count = degree[node] ?? 0;
    const own = chord[road] ?? 0;
    if (count === 1) return own;
    if (junction || count > 2) return 0;
    const first = firstTwo[2 * node] ?? 0;
    const other = first !== road ? first : (firstTwo[2 * node + 1] ?? 0);
    const arrives = required(graph.roads[road]).b === node;
    const leaves = required(graph.roads[other]).a === node;
    const next = (arrives === leaves ? 1 : -1) * (chord[other] ?? 0);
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
  // Set heights ride on the ground the road runs on.
  const terrain = sameTerrain(graph.terrain);
  return graph.roads.map((road, i) => {
    const street = required(streets[i]);
    const { from, to } = required(span[i]);
    const rows = required(samples[i]);
    const ha = nodeHeight(graph, road.a);
    const hb = nodeHeight(graph, road.b);
    const ga = endGrade(i, road.a, street.fromJunction);
    const gb = endGrade(i, road.b, street.toJunction);
    const [e0, e1] = required(ends[i]);
    let known = lineCache.get(rows);
    const hit = known?.find(
      (k) =>
        k.terrain === terrain &&
        k.type === road.type &&
        Object.is(k.from, from) &&
        Object.is(k.to, to) &&
        Object.is(k.ha, ha) &&
        Object.is(k.hb, hb) &&
        Object.is(k.ga, ga) &&
        Object.is(k.gb, gb) &&
        Object.is(k.e0, e0) &&
        Object.is(k.e1, e1),
    );
    if (hit !== undefined) return hit.line;
    const made = roadLine(terrain, rows, from, to, [e0, e1], road.type, [ha, hb, ga, gb]);
    if (known === undefined) {
      known = [];
      lineCache.set(rows, known);
    }
    if (known.length >= 4) known.shift();
    known.push({ terrain, type: road.type, from, to, ha, hb, ga, gb, e0, e1, line: made });
    return made;
  });
}

// A road's height line: the hermite through its set heights, on the ground it runs on.
function roadLine(
  terrain: Terrain | undefined,
  rows: Station[],
  from: number,
  to: number,
  ends: readonly [number, number],
  type: RoadType,
  [ha, hb, ga, gb]: readonly [number, number, number, number],
): Profile {
  const line = hermite(ha, hb, ga, gb, Math.max(1, to - from));
  const ground =
    terrain === undefined
      ? undefined
      : groundLine(terrain, rows, from, Math.max(from + 1, to), ends, type);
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
    strained: ground.strained,
    at: (s) => line.at(s - from) + ground.at(s),
    grade: (s) => line.grade(s - from) + ground.grade(s),
    bend: (s) => line.bend(s - from),
  };
}

// Lines already worked out, by the samples they run along: a road whose ends, heights and
// neighbours' grades are unchanged keeps its line, and what was found about it.
const lineCache = new WeakMap<
  Station[],
  {
    terrain: Terrain | undefined;
    type: RoadType;
    from: number;
    to: number;
    ha: number;
    hb: number;
    ga: number;
    gb: number;
    e0: number;
    e1: number;
    line: Profile;
  }[]
>();

// The steepest grade and sharpest change of grade along each line, as checkGrades samples them.
const steepness = new WeakMap<Profile, [number, number]>();

export function checkGrades(
  graph: Network,
  samples: Station[][],
  streets: Streets,
  fail: (message: string, where: { roads: number[] }) => void = (message) => {
    throw new Error(message);
  },
  lines: Profile[] = profiles(graph, samples, streets),
): void {
  for (const [i, profile] of lines.entries()) {
    if (profile.flat) continue;
    const type = required(graph.roads[i]).type;
    let found = steepness.get(profile);
    if (found === undefined) {
      let steepest = 0;
      let sharpest = 0;
      for (let k = 0; k <= 32; k++) {
        const s = profile.start + (profile.length * k) / 32;
        steepest = Math.max(steepest, Math.abs(profile.grade(s)));
        sharpest = Math.max(sharpest, Math.abs(profile.bend(s)));
      }
      found = [steepest, sharpest];
      steepness.set(profile, found);
    }
    const [steepest, sharpest] = found;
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
      const street = required(streets[i]);
      if (profile.strained && (street.fromJunction || street.toJunction)) {
        // The ground between two junctions climbs too much for the street left between them.
        fail(
          `Too steep between junctions: N${String(a + 1)} to N${String(b + 1)} climbs ${percent(steepest)} between them, and ${
            type === 'rail' ? 'railways' : 'roads'
          } climb at most ${percent(maxGrade(type))}. Lengthen the road or move a junction.`,
          { roads: [i] },
        );
        continue;
      }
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

type Surfaced = Pick<Layout, 'samples' | 'streets' | 'bends' | 'transitions' | 'junctions'>;
// Made once per number: drawing a city in chunks asks for every key once per chunk, and a
// string seen before is quicker to look up.
const roadKeys: string[] = [];
const nodeKeys: string[] = [];
export const roadKey = (road: number): string => (roadKeys[road] ??= `road:${String(road)}`);
export const nodeKey = (node: number): string => (nodeKeys[node] ??= `node:${String(node)}`);

interface Surfaces {
  lines: Profile[];
  list: Surface[];
  pads: Map<number, Pad>;
}
const surfaceCache = new WeakMap<Surfaced, Surfaces>();

// Surfaces already made, by their pavement, with what they were made from: a layout that keeps a
// pavement (see LayoutMemo) and its heights keeps its surface.
const madeSurfaces = new WeakMap<Point[], { from: unknown[]; surface: Surface }>();
function surfaceOf(pavement: Point[], from: unknown[], make: () => Surface): Surface {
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
  if (surface.level !== undefined) return surface.level(p);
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
  // Height along road `road` at curve parameter `t`. Past its line's ends, inside a junction,
  // the junction's height at `p` when given.
  road: (road: number, t: number, p?: Point) => number;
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
  const { lines, list, pads: junctionPads } = surfaces(graph, layout);
  const layerOf = (key: string): number => layout.layers.get(key) ?? 0;
  const terrain = graph.terrain;
  const raised = terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0);
  const segments: { a: Station; b: Station; surface: Surface; layer: number }[] = [];
  const grid = new Map<number, number[]>();
  const cellKey = (x: number, y: number): number => x * 65_536 + y;
  const sloped: Box[] = [];
  const pads: { surface: Surface; box: Box; tight: Box; layer: number }[] = [];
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
        pads.push({ surface, box, tight: boxOf(surface.pavement, 0), layer: own });
        // A tilted junction curves near its seams; slabs follow it every couple of metres.
        if (!surface.flat) sloped.push({ ...boxOf(surface.pavement, 1), step: 2 });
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
  // Each layer keeps its winner (a piece and where along it, or a pad) and only the winners'
  // heights are worked out, once the lookup has seen every candidate.
  const count = 1 + Math.max(0, ...list.map((surface) => layerOf(surface.key)));
  const bestD = new Float64Array(count);
  const bestOn = new Uint8Array(count);
  const bestWho = new Int32Array(count);
  const bestU = new Float64Array(count);
  // The pieces as plain numbers: start, direction, squared length, reach and layer.
  const pieces = new Float64Array(segments.length * 7);
  for (const [i, { a, b, surface, layer: own }] of segments.entries()) {
    const dx = b.p.x - a.p.x;
    const dy = b.p.y - a.p.y;
    pieces.set([a.p.x, a.p.y, dx, dy, dx * dx + dy * dy || 1, surface.limit + 0.05, own], i * 7);
  }
  const consider = (own: number, d: number, on: boolean, who: number, u: number): void => {
    const was = bestOn[own] === 1;
    const current = bestD[own] ?? 0;
    if ((on && !was) || (on === was && d < current)) {
      bestD[own] = d;
      bestWho[own] = who;
      bestU[own] = u;
      bestOn[own] = on ? 1 : 0;
    }
  };
  const heightOf = (own: number, p: Point): number => {
    const who = bestWho[own] ?? 0;
    if (who < 0) return heightOn(required(pads[-who - 1]).surface, p);
    const { a, b, surface } = required(segments[who]);
    return surface.height(a.s + (b.s - a.s) * (bestU[own] ?? 0));
  };
  // Meshes ask for the same corners many times, once per triangle and wall that shares them, and
  // corners of different coats that meet can be a fraction of a millimetre apart. So heights are
  // worked out at the nearest whole millimetre and kept by it. Where the field jumps, at a seam
  // between two surfaces, every corner in that millimetre gets the same side, in any order.
  const memo = new PointMemo(1 << 19);
  const query = (p: Point): { top: number | undefined; near: number | undefined } => {
    const x = Math.round(p.x * 1000);
    const y = Math.round(p.y * 1000);
    const slot = memo.find(x, y);
    if (slot >= 0) return { top: memo.top(slot), near: memo.near(slot) };
    const found = lookup({ x: x / 1000, y: y / 1000 });
    memo.set(x, y, found.top, found.near);
    return found;
  };
  const lookup = (p: Point): { top: number | undefined; near: number | undefined } => {
    bestD.fill(Infinity);
    bestOn.fill(0);
    const cellAt = cellKey(Math.floor(p.x / cell), Math.floor(p.y / cell));
    const found = grid.get(cellAt);
    if (found !== undefined) {
      const { x, y } = p;
      for (const index of found) {
        const at = index * 7;
        const ax = pieces[at] ?? 0;
        const ay = pieces[at + 1] ?? 0;
        const dx = pieces[at + 2] ?? 0;
        const dy = pieces[at + 3] ?? 0;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (pieces[at + 4] ?? 1)));
        const d = Math.hypot(x - ax - dx * u, y - ay - dy * u);
        // A road the point is on beats a nearer one it is only beside: the edge of a wide avenue
        // can sit closer to a narrow slip's centre line than to its own.
        consider(pieces[at + 6] ?? 0, d, d <= (pieces[at + 5] ?? 0), index, u);
      }
    }
    // A junction counts on its outline too, and reaches out like a street does: its corners are
    // often farther from the streets' sweeps than they reach, and must not fall to the ground.
    // Junctions come after the streets but win ties with them, as if they came first. One whose
    // outline's box is already too far to beat the best so far skips the outline.
    for (const index of padGrid.get(cellAt) ?? []) {
      const { surface, box, tight, layer: own } = required(pads[index]);
      if (!inBox(p, box)) continue;
      const gx = Math.max(tight.minX - p.x, 0, p.x - tight.maxX);
      const gy = Math.max(tight.minY - p.y, 0, p.y - tight.maxY);
      const least = Math.hypot(gx, gy);
      if (least > 0.05 && (bestOn[own] === 1 || least > (bestD[own] ?? 0))) continue;
      const d = inside(p, surface.pavement) ? 0 : edgeDistance(p, surface.pavement);
      const on = d <= 0.05;
      const was = bestOn[own] === 1;
      const current = bestD[own] ?? 0;
      if (
        (on && !was) ||
        (on === was && (d < current || (d === current && (bestWho[own] ?? 0) >= 0)))
      ) {
        bestD[own] = d;
        bestWho[own] = -index - 1;
        bestU[own] = 0;
        bestOn[own] = on ? 1 : 0;
      }
    }
    let top: number | undefined;
    let near: number | undefined;
    let nearest = Infinity;
    for (let own = 0; own < count; own++) {
      const d = required(bestD[own]);
      if (d === Infinity) continue;
      const h = heightOf(own, p);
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
    road: (road, t, p) => {
      if (!raised) return 0;
      const rows = required(layout.samples[road]);
      const line = required(lines[road]);
      const i = Math.max(
        1,
        rows.findIndex((row) => row.t >= t),
      );
      const a = required(rows[i - 1]);
      const b = required(rows[i] ?? a);
      const u = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      const s = a.s + (b.s - a.s) * u;
      if (p !== undefined) {
        // Inside a junction at either end: its surface, which tilts across the road.
        const ends = required(graph.roads[road]);
        const node = s < line.start ? ends.a : s > line.start + line.length ? ends.b : undefined;
        const pad = node === undefined ? undefined : junctionPads.get(node);
        if (pad !== undefined && !pad.flat) return padHeight(pad, p);
      }
      return line.at(s);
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

// Two numbers per point, keyed by its coordinates in whole millimetres (exact within 2,000 km of
// the origin), in a table of plain numbers: a Map makes an object per entry, and the collector's
// work outweighed the lookups. Undefined is kept as NaN. Once it holds `most` entries, the next
// starts it again empty.
class PointMemo {
  private size = 0;
  private mask = 0;
  private keys = new Int32Array(0);
  private values = new Float64Array(0);
  private used = new Uint8Array(0);
  private readonly most: number;

  constructor(most: number) {
    this.most = most;
    this.reset(1 << 12);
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
function edgeDistance(p: Point, poly: readonly Point[]): number {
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
