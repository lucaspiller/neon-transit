import { checkGrades, clearance, layers, separation, surfaces as heights } from './elevation.ts';
import {
  required,
  add,
  atDistance,
  cross,
  dot,
  frame,
  hasBendRadius,
  length,
  mix,
  mul,
  normal,
  offset,
  overlaps,
  simple,
  stations,
  sub,
} from './math.ts';
import type { Curve, Point, Station } from './math.ts';
import { sameNetwork, types, verge } from './network.ts';
import type { Network, RoadType, TramLink } from './network.ts';
import type { LayoutMemo } from './memo.ts';

import { railDirections } from './rail.ts';
import { checkArms } from './arms.ts';
import { checkSpacing } from './spacing.ts';
import { trackConnection } from './tram.ts';
import type { TrackConnection } from './tram.ts';

const sidewalk = verge('street');
const radius = 4;
const tau = 2 * Math.PI;
const insideBendRoom = (type: RoadType): number =>
  types[type].lanes >= 6 ? 10 : types[type].lanes >= 4 ? 7 : 2.5;
const roadBendRadius = (type: RoadType): number =>
  types[type].half + verge(type) + insideBendRoom(type);
interface Arm {
  id: number;
  start: boolean;
  angle: number;
  dir: Point;
  half: number;
  trim: number;
  junction: boolean;
  type: RoadType;
}
interface Corner {
  a: Arm;
  b: Arm;
  from: number;
  to: number;
  handle: number;
  outerHandle: number;
}
export interface Surface {
  asphalt: Point[];
  pavement: Point[];
  kerbs: Point[][];
}
export type Street = Surface & {
  rows: Station[];
  fromJunction: boolean;
  toJunction: boolean;
  phase: number;
  reverse: boolean;
};
// arms: the roads meeting at the node, in corner order: corner i runs from arm i to arm i + 1.
export type Junction = Surface & {
  node: number;
  corners: Point[][];
  arms: { road: number; start: boolean }[];
};
// Where a bend or transition meets a road: the road, whether that road starts at the node, and the
// distance along the road. Heights carry across the seam from here.
export interface Seam {
  road: number;
  start: boolean;
  s: number;
}
export type Transition = Junction &
  Pick<Street, 'rows' | 'phase' | 'reverse'> & {
    ends: readonly [Seam, Seam];
    types: [RoadType, RoadType];
    curve: Curve;
  };
export type Bend = Street & { type: RoadType; node: number; ends: readonly [Seam, Seam] };
interface BendPlan {
  node: number;
  a: Arm;
  b: Arm;
  type: RoadType;
  handle: number;
}
export interface Crossing {
  road: number;
  rail: number;
  p: Point;
}
export class RoadClearanceError extends Error {}

// A broken placement rule, with the nodes and roads it concerns. The editor stops at the first;
// a generated city collects them all and fixes them.
export interface Problem {
  message: string;
  nodes: number[];
  roads: number[];
  // Set when the rule is about room between junctions, which a nearby node can sometimes fix.
  clearance?: true;
}
export interface LayoutOptions {
  // When given, rule breaks are collected here and layout carries on with its best guess.
  problems?: Problem[];
  // Results kept from earlier layouts of much the same network, to skip work that repeats.
  memo?: LayoutMemo;
}
type Fail = (
  message: string,
  where: { nodes?: number[]; roads?: number[] },
  clearance?: boolean,
) => void;
function failer(problems: Problem[] | undefined): Fail {
  return (message, { nodes = [], roads = [] }, clearance = false) => {
    if (problems === undefined) {
      throw clearance ? new RoadClearanceError(message) : new Error(message);
    }
    problems.push(clearance ? { message, nodes, roads, clearance } : { message, nodes, roads });
  };
}

export interface Layout {
  streets: Street[];
  junctions: Junction[];
  transitions: Transition[];
  bends: Bend[];
  samples: Station[][];
  crossings: Crossing[];
  trackConnections: Map<TramLink, TrackConnection>;
  // Surfaces that pass over others, by key (see elevation.ts), and the layer each sits in.
  layers: Map<string, number>;
}

function ring(a: Point[], b: Point[]): Point[] {
  const out = a.slice();
  for (let k = b.length - 1; k >= 0; k--) {
    out.push(required(b[k]));
  }
  return out;
}

export function sweepEdge(rows: Station[], width: number): Point[] {
  return rows.map(({ p, dir }) => offset(p, dir, width));
}

export function sweepStrip(rows: Station[], from: number, to: number): Point[] {
  return ring(sweepEdge(rows, from), sweepEdge(rows, to));
}

// Each edge, at -half and half, runs forward from every sample to the next. Written out in
// scalars (the arithmetic of offset, sub and dot) as layout checks every road with it.
function checkWidth(rows: Station[], half: number): boolean {
  for (let i = 0; i + 1 < rows.length; i++) {
    const r = required(rows[i]);
    const q = required(rows[i + 1]);
    const fx = r.dir.x + q.dir.x;
    const fy = r.dir.y + q.dir.y;
    for (let side = 0; side < 2; side++) {
      const w = side === 0 ? -half : half;
      const dx = q.p.x + -q.dir.y * w - (r.p.x + -r.dir.y * w);
      const dy = q.p.y + q.dir.x * w - (r.p.y + r.dir.x * w);
      if (dx * fx + dy * fy <= 0) {
        return false;
      }
    }
  }
  return true;
}

export function sweep(rows: Station[], type: RoadType, capStart = false, capEnd = false): Surface {
  const half = types[type].half;
  const border = verge(type);
  const side = (width: number): Point[] => sweepEdge(rows, width);
  const left = side(-half - border);
  const right = side(half + border);
  for (const edge of [left, right]) {
    if (capStart) {
      edge[0] = sub(required(edge[0]), mul(required(rows[0]).dir, border));
    }
    if (capEnd) {
      edge[edge.length - 1] = add(required(edge.at(-1)), mul(required(rows.at(-1)).dir, border));
    }
  }
  const l = side(-half);
  const r = side(half);
  const kerbs = [l, r];
  if (capStart) {
    kerbs.push([required(l[0]), required(r[0])]);
  }
  if (capEnd) {
    kerbs.push([required(l.at(-1)), required(r.at(-1))]);
  }
  return { kerbs, asphalt: ring(l, r), pavement: ring(left, right) };
}

function bounds(poly: Point[]): [number, number, number, number] {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const p of poly) {
    l = Math.min(l, p.x);
    t = Math.min(t, p.y);
    r = Math.max(r, p.x);
    b = Math.max(b, p.y);
  }
  return [l, t, r, b];
}

function crossing(road: Street, rail: Street, roadHalf: number): Point[] {
  const hits: Point[] = [];
  const trackHalf = types.rail.half + verge('rail');
  for (const [i, a] of road.rows.entries()) {
    const b = road.rows[i + 1];
    if (b === undefined) {
      break;
    }
    const ab = sub(b.p, a.p);
    for (const [j, c] of rail.rows.entries()) {
      const d = rail.rows[j + 1];
      if (d === undefined) {
        break;
      }
      const cd = sub(d.p, c.p);
      const determinant = cross(ab, cd);
      if (Math.abs(determinant) < 1e-8) {
        continue;
      }
      const diff = sub(c.p, a.p);
      const t = cross(diff, cd) / determinant;
      const u = cross(diff, ab) / determinant;
      if (t < -1e-8 || t > 1 + 1e-8 || u < -1e-8 || u > 1 + 1e-8) {
        continue;
      }
      const p = mix(a.p, b.p, t);
      // Adjacent sample chords can report the same crossing on their common endpoint.
      if (hits.some((q) => length(sub(p, q)) < 1e-5)) {
        continue;
      }
      const sin = Math.abs(determinant) / (length(ab) * length(cd));
      const hasRoom = (street: Street, s: number, across: number): boolean =>
        Math.min(s - required(street.rows[0]).s, required(street.rows.at(-1)).s - s) >
        across / sin + 0.5;
      if (
        sin < 0.5 - 1e-8 ||
        !hasRoom(road, a.s + (b.s - a.s) * t, trackHalf) ||
        !hasRoom(rail, c.s + (d.s - c.s) * u, roadHalf + sidewalk)
      ) {
        throw new Error('Cross at 30° or more and extend both lines beyond the crossing.');
      }
      hits.push(p);
    }
  }
  return hits;
}

export function layout(graph: Network, options: LayoutOptions = {}): Layout {
  const fail = failer(options.problems);
  checkArms(graph, fail);
  const { memo } = options;
  const samples = graph.roads.map((road) =>
    (memo?.stations ?? stations)(road.curve, road.type === 'rail' ? 0.5 : 2),
  );
  const lengths = samples.map((rows) => required(rows[rows.length - 1]).s);
  const seam = (arm: Arm): Seam => ({
    road: arm.id,
    start: arm.start,
    s: arm.start ? arm.trim : required(lengths[arm.id]) - arm.trim,
  });
  const arms = graph.nodes.map((): Arm[] => []);
  const ends = graph.roads.map((road, id) => {
    const make = (start: boolean): Arm => {
      let dir = mul(frame(road.curve, start ? 0 : 1).dir, start ? 1 : -1);
      if (length(dir) < 0.5) {
        fail('Move the curve handle away from its endpoint.', { roads: [id] });
        const chord = sub(road.curve[start ? 3 : 0], road.curve[start ? 0 : 3]);
        dir = mul(chord, 1 / Math.max(1e-9, length(chord)));
      }
      const arm = {
        id,
        start,
        dir,
        angle: Math.atan2(dir.y, dir.x),
        half: types[road.type].half,
        type: road.type,
        trim: 0,
        junction: false,
      };
      required(arms[start ? road.a : road.b]).push(arm);
      return arm;
    };
    return [make(true), make(false)] as const;
  });
  if (graph.tramLinks.length > 0) {
    railDirections(graph);
  }
  const continuation = new Map<Arm, Arm>();
  const bendPlans: BendPlan[] = [];
  const plans = arms.flatMap((list, node) => {
    if (list.length < 2) {
      return [];
    }
    list.sort((a, b) => a.angle - b.angle);
    const [a, b] = list as [Arm, Arm, ...Arm[]];
    const type = a.type;
    if (list.some((arm) => !sameNetwork(arm.type, type))) {
      fail('A level crossing does not join railway and road nodes.', { nodes: [node] });
      return [];
    }
    if (type === 'rail' && list.length > 2) {
      fail('For a rail switch, leave a gap and use Tram → Link tracks.', { nodes: [node] });
      return [];
    }
    if (list.length === 2) {
      continuation.set(a, b);
      continuation.set(b, a);
      const turn = Math.acos(Math.max(-1, Math.min(1, -dot(a.dir, b.dir))));
      if (b.type !== type) {
        if (turn > Math.PI / 6 + 1e-8) {
          fail(
            'Change road type on a gentler stretch (30° or less). Keep the same type through the bend.',
            { nodes: [node], roads: [a.id, b.id] },
          );
        }
      } else if (turn > Math.PI - Math.PI / 12) {
        // Too sharp to round: falls through to the corners below, which report it.
      } else {
        if (turn > 1e-5) {
          // Round the corner on the centreline, then sweep the whole road over it.
          const bendRadius = type === 'rail' ? 10 : roadBendRadius(type);
          a.trim = b.trim = bendRadius * Math.tan(turn / 2);
          bendPlans.push({ node, a, b, type, handle: ((4 * bendRadius) / 3) * Math.tan(turn / 4) });
        }
        return [];
      }
    }
    const corners = list.map((a, i): Corner => {
      const b = required(list[(i + 1) % list.length]);
      let gap = b.angle - a.angle + (i === list.length - 1 ? tau : 0);
      if (gap < Math.PI / 12) {
        fail('Roads need at least 15° between approaches.', { nodes: [node], roads: [a.id, b.id] });
        gap = Math.PI / 12;
      }
      let from = 6;
      let to = 6;
      let handle = 3.5;
      let outerHandle = handle;
      if (gap < Math.PI - 0.12) {
        // Intersect the facing kerb rays, then advance by the fillet tangent length.
        const diff = sub(mul(normal(b.dir), -b.half), mul(normal(a.dir), a.half));
        const sin = cross(a.dir, b.dir);
        const advance = radius / Math.tan(gap / 2);
        from = Math.max(2, cross(diff, b.dir) / sin + advance);
        to = Math.max(2, cross(diff, a.dir) / sin + advance);
        handle = ((4 * radius) / 3) * Math.tan((Math.PI - gap) / 4);
        outerHandle = (handle * (radius - sidewalk)) / radius;
      }
      a.trim = Math.max(a.trim, from);
      b.trim = Math.max(b.trim, to);
      a.junction = b.junction = list.length >= 3;
      return { a, b, from, to, handle, outerHandle };
    });
    const ring = list.map(({ id, start }) => ({ road: id, start }));
    return [{ node, corners, ring, junction: list.length >= 3 }];
  });

  function at(arm: Arm, distance: number, width: number): { p: Point; dir: Point } {
    const row = atDistance(
      required(graph.roads[arm.id]).curve,
      required(samples[arm.id]),
      arm.start ? distance : required(lengths[arm.id]) - distance,
    );
    const dir = mul(row.dir, arm.start ? 1 : -1);
    return { p: offset(row.p, dir, width), dir };
  }

  function edge(arm: Arm, from: number, to: number, width: number): Point[] {
    const rows = required(samples[arm.id]);
    const total = required(lengths[arm.id]);
    const out = [at(arm, from, width).p];
    for (let k = 0; k < rows.length; k++) {
      const s = arm.start ? required(rows[k]).s : total - required(rows[rows.length - 1 - k]).s;
      if (s > from && s < to) {
        out.push(at(arm, s, width).p);
      }
    }
    out.push(at(arm, to, width).p);
    return out;
  }

  function corner(c: Corner, outer: boolean): Point[] {
    // The kerb, or the back of the pavement.
    const extra = outer ? sidewalk : 0;
    const widthA = c.a.half + extra;
    const widthB = -(c.b.half + extra);
    const a = at(c.a, c.from, widthA);
    const b = at(c.b, c.to, widthB);
    const handle = outer ? c.outerHandle : c.handle;
    const curve: Curve = [a.p, sub(a.p, mul(a.dir, handle)), sub(b.p, mul(b.dir, handle)), b.p];
    // Edge a from the far end back to the corner, the fillet, then edge b out from it.
    const before = edge(c.a, c.from, c.a.trim, widthA);
    const out: Point[] = [];
    for (let k = before.length - 1; k >= 1; k--) {
      out.push(required(before[k]));
    }
    for (const { p } of stations(curve)) {
      out.push(p);
    }
    const after = edge(c.b, c.to, c.b.trim, widthB);
    for (let k = 1; k < after.length; k++) {
      out.push(required(after[k]));
    }
    return out;
  }

  const railPortals = new Set(
    graph.tramLinks.flatMap(({ a, b }) =>
      [a, b]
        .filter(({ lane, t }) => lane === null && (t === 0 || t === 1))
        .map(({ road, t }) => `${String(road)}:${String(t)}`),
    ),
  );
  const streets = graph.roads.map((road, id): Street => {
    const [a, b] = required(ends[id]);
    const all = required(samples[id]);
    const total = required(lengths[id]);
    if (total - b.trim - a.trim < 3) {
      fail(
        types[road.type].lanes >= 4 && (continuation.has(a) || continuation.has(b))
          ? 'This wide road needs a broader bend. Move the endpoint farther away or use a gentler angle.'
          : 'Not enough road between junctions or bends. Move the endpoint farther away.',
        { roads: [id], nodes: [road.a, road.b] },
        true,
      );
      // Share out what road there is, leaving 3 m or less of street between the ends.
      const scale = Math.max(0, total - 3) / Math.max(1e-9, a.trim + b.trim);
      a.trim *= scale;
      b.trim *= scale;
    }
    const to = total - b.trim;
    const rows = [atDistance(road.curve, all, a.trim)];
    for (const row of all) {
      if (row.s > a.trim && row.s < to) {
        rows.push(row);
      }
    }
    rows.push(atDistance(road.curve, all, to));
    if (types[road.type].lanes >= 4 && !hasBendRadius(road.curve, roadBendRadius(road.type))) {
      fail('This wide road needs a broader curve. Move the bend handle or extend the road.', {
        roads: [id],
      });
    }
    if (!checkWidth(all, a.half + verge(road.type))) {
      fail('This bend is too tight for the road width.', { roads: [id] });
    }
    return {
      ...sweep(
        rows,
        road.type,
        required(arms[road.a]).length === 1 && !railPortals.has(`${String(id)}:0`),
        required(arms[road.b]).length === 1 && !railPortals.has(`${String(id)}:1`),
      ),
      rows,
      fromJunction: a.junction,
      toJunction: b.junction,
      phase: 0,
      reverse: false,
    };
  });
  checkGrades(graph, samples, streets, fail);
  const seamAt = new Map<
    Arm,
    { seam: Pick<Street, 'rows' | 'phase' | 'reverse'>; reverse: boolean }
  >();
  const bends = bendPlans.map(({ node, a, b, type, handle }): Bend => {
    const start = at(a, a.trim, 0);
    const end = at(b, b.trim, 0);
    const rows = (memo?.stations ?? stations)(
      [start.p, sub(start.p, mul(start.dir, handle)), sub(end.p, mul(end.dir, handle)), end.p],
      type === 'rail' ? 0.5 : 2,
    );
    if (!checkWidth(rows, a.half + verge(type))) {
      fail('This bend is too tight for the road width.', { nodes: [node], roads: [a.id, b.id] });
    }
    const bend = {
      ...sweep(rows, type),
      type,
      node,
      ends: [seam(a), seam(b)] as const,
      rows,
      fromJunction: false,
      toJunction: false,
      phase: 0,
      reverse: false,
    };
    seamAt.set(a, { seam: bend, reverse: false });
    seamAt.set(b, { seam: bend, reverse: true });
    return bend;
  });

  const junctions: Junction[] = [];
  const transitions: Transition[] = [];
  for (const { node, corners, ring, junction } of plans) {
    const kerbs = corners.map((c) => corner(c, false));
    const surface = {
      node,
      arms: ring,
      kerbs,
      corners: kerbs,
      asphalt: kerbs.flat(),
      pavement: corners.flatMap((c) => corner(c, true)),
    };
    if (junction) {
      junctions.push(surface);
      continue;
    }
    const { a, b } = required(corners[0]);
    const start = at(a, a.trim, 0);
    const end = at(b, b.trim, 0);
    const handle = length(sub(end.p, start.p)) / 3;
    const curve: Curve = [
      start.p,
      sub(start.p, mul(start.dir, handle)),
      sub(end.p, mul(end.dir, handle)),
      end.p,
    ];
    const transition: Transition = {
      ...surface,
      curve,
      rows: stations(curve, 0.75),
      ends: [seam(a), seam(b)] as const,
      types: [a.type, b.type],
      phase: 0,
      reverse: false,
    };
    transitions.push(transition);
    seamAt.set(a, { seam: transition, reverse: false });
    seamAt.set(b, { seam: transition, reverse: true });
  }

  // Walk the visible chain, including rounded links, so dashes cross the seams.
  const visited = new Set<number>();
  function chain(entry: Arm): void {
    let next: Arm | undefined = entry;
    let phase = 0;
    while (next !== undefined && !visited.has(next.id)) {
      const { id, start } = next;
      visited.add(id);
      const street = required(streets[id]);
      street.phase = phase;
      street.reverse = !start;
      phase += required(street.rows.at(-1)).s - required(street.rows[0]).s;
      const exit = required(ends[id])[start ? 1 : 0];
      const link = seamAt.get(exit);
      if (link !== undefined) {
        link.seam.phase = phase;
        link.seam.reverse = link.reverse;
        phase += required(link.seam.rows.at(-1)).s;
      }
      next = continuation.get(exit);
    }
  }
  for (const arm of ends.flat()) {
    if (!continuation.has(arm)) {
      chain(arm);
    }
  }
  ends.forEach(([arm]) => {
    chain(arm);
  });

  const surfaces = [...streets, ...bends, ...transitions, ...junctions];
  const boxes = surfaces.map(({ pavement }) => bounds(pavement));
  const kinds = [...graph.roads.map((road) => road.type), ...bends.map((bend) => bend.type)];
  const crossings: Crossing[] = [];
  const result: Layout = {
    streets,
    bends,
    transitions,
    junctions,
    samples,
    crossings,
    trackConnections: new Map(),
    layers: new Map(),
  };
  // Same order as `surfaces` above: streets, bends, transitions, junctions.
  const lifted =
    graph.terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0)
      ? heights(graph, result).list
      : [];
  const conflicts: [number, number][] = [];
  const where = (i: number): { nodes?: number[]; roads?: number[] } => {
    if (i < streets.length) return { roads: [i] };
    const surface = surfaces[i];
    return surface !== undefined && 'node' in surface ? { nodes: [surface.node] } : {};
  };
  const both = (i: number, j: number): { nodes: number[]; roads: number[] } => {
    const [a, b] = [where(i), where(j)];
    return {
      nodes: [...(a.nodes ?? []), ...(b.nodes ?? [])],
      roads: [...(a.roads ?? []), ...(b.roads ?? [])],
    };
  };
  // Earlier surfaces by grid cell, so each is only tested against its neighbours. Candidates are
  // visited in index order, as a plain loop over every earlier surface would.
  const cell = 64;
  const grid = new Map<number, number[]>();
  const seen = new Int32Array(surfaces.length).fill(-1);
  const cells = (box: [number, number, number, number], visit: (key: number) => void): void => {
    const [l, t, r, b] = box;
    for (let cy = Math.floor(t / cell); cy <= Math.floor(b / cell); cy++) {
      for (let cx = Math.floor(l / cell); cx <= Math.floor(r / cell); cx++) {
        visit(cy * 65536 + cx);
      }
    }
  };
  // With a memo, each shape stands as a number and its tests are looked up.
  const ids = memo === undefined ? [] : surfaces.map(({ pavement }) => memo.id(pavement));
  const isSimple = (poly: Point[], id?: number): boolean =>
    memo === undefined ? simple(poly) : memo.simple(id ?? memo.id(poly));
  const overlap = (i: number, j: number): boolean =>
    memo === undefined
      ? overlaps(required(surfaces[i]).pavement, required(surfaces[j]).pavement)
      : memo.overlaps(required(ids[i]), required(ids[j]));
  surfaces.forEach(({ pavement, asphalt }, i) => {
    if (!isSimple(pavement, ids[i]) || !isSimple(asphalt)) {
      fail('The junction or bend folds over itself. Try more space or a gentler angle.', where(i));
    }
    const box = required(boxes[i]);
    const [l, t, r, b] = box;
    const near: number[] = [];
    cells(box, (key) => {
      for (const j of grid.get(key) ?? []) {
        if (seen[j] !== i) {
          seen[j] = i;
          near.push(j);
        }
      }
    });
    near.sort((p, q) => p - q);
    cells(box, (key) => {
      const list = grid.get(key);
      if (list === undefined) grid.set(key, [i]);
      else list.push(i);
    });
    for (const j of near) {
      const [x, y, right, bottom] = required(boxes[j]);
      if (l <= right && x <= r && t <= bottom && y <= b && overlap(i, j)) {
        // One passing over the other: a bridge, not a crossing, once there is headroom.
        if (lifted.length > 0) {
          const gap = separation(required(lifted[i]), required(lifted[j]));
          if (gap >= clearance) {
            conflicts.push([i, j]);
            continue;
          }
          if (gap > 0.5) {
            fail(
              `Too low to pass over: leave ${String(clearance)} m between the levels, or join the roads at one height.`,
              both(i, j),
            );
            continue;
          }
        }
        const railI = kinds[i] === 'rail';
        const railJ = kinds[j] === 'rail';
        if (railI !== railJ) {
          const rail = railI ? i : j;
          const road = railI ? j : i;
          const track = streets[rail];
          const street = streets[road];
          if (track !== undefined && street !== undefined) {
            const hits = crossing(street, track, types[required(graph.roads[road]).type].half);
            if (hits.length > 0) {
              crossings.push(...hits.map((p) => ({ road, rail, p })));
              continue;
            }
          }
          fail(
            'Run the track across a road segment, clear of junctions, bends and endpoints.',
            both(i, j),
          );
          continue;
        }
        if (railI) {
          fail('Tracks overlap. Extend a track from its endpoint or leave more space.', both(i, j));
          continue;
        }
        fail('Roads overlap. Snap to a road to join it, or leave more space.', both(i, j));
      }
    }
  });
  checkSpacing(graph, samples, bends, fail, memo?.spacing);
  result.layers = layers(lifted, conflicts);
  for (const link of graph.tramLinks) {
    result.trackConnections.set(link, trackConnection(graph, result, link));
  }
  return result;
}
