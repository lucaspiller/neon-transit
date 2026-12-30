import { PortableMath } from './portable-math.ts';
import {
  checkGrades,
  clearance,
  layers,
  plan,
  separation,
  surfaces as heights,
} from './elevation.ts';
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
import { KEEP, layoutMemo, mixHash } from './memo.ts';
import type {
  CornerPlan,
  LayoutMemo,
  NodePiece,
  NodePlan,
  Piece,
  Shape,
  StreetPiece,
} from './memo.ts';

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
/** Radius of a bend's centre line on a road of this type. */
export const roadBendRadius = (type: RoadType): number =>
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
  // Leaves out the checks that only find rule breaks, for a caller that never reads them (the
  // scene workers). The layout is the same; it can't take `problems` or a memo, since a memo
  // filled without the checks would hand a later layout an answer with some left out.
  quiet?: boolean;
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
  if (type === 'path') {
    // All pavement: no carriageway, so no kerbs either.
    return { kerbs: [], asphalt: [], pavement: ring(left, right) };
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

let serials = 0;

function sameCurve(a: Curve, b: Curve): boolean {
  for (let k = 0; k < 4; k++) {
    const p = a[k];
    const q = b[k];
    if (p === undefined || q === undefined || !Object.is(p.x, q.x) || !Object.is(p.y, q.y)) {
      return false;
    }
  }
  return true;
}

function curveHash(curve: Curve, type: RoadType): number {
  let h = 0x811c9dc5 ^ type.length ^ (type.charCodeAt(0) << 8);
  for (const { x, y } of curve) {
    h = mixHash(mixHash(h, x), y);
  }
  return h;
}

// A road's samples, end directions and the rules its curve breaks on its own.
function makeShape(curve: Curve, type: RoadType, hash: number): Shape {
  const samples = stations(curve, type === 'rail' ? 0.5 : 2);
  const handles: [boolean, boolean] = [false, false];
  const dirs = ([true, false] as const).map((start, end) => {
    let dir = mul(frame(curve, start ? 0 : 1).dir, start ? 1 : -1);
    if (length(dir) < 0.5) {
      handles[end] = true;
      const chord = sub(curve[start ? 3 : 0], curve[start ? 0 : 3]);
      dir = mul(chord, 1 / Math.max(1e-9, length(chord)));
    }
    return dir;
  }) as [Point, Point];
  return {
    serial: serials++,
    round: 0,
    hash,
    curve: curve.map(({ x, y }) => ({ x, y })) as unknown as Curve,
    type,
    samples,
    length: required(samples[samples.length - 1]).s,
    dirs,
    handles,
    wide: types[type].lanes >= 4 && !hasBendRadius(curve, roadBendRadius(type)),
    tight: !checkWidth(samples, types[type].half + verge(type)),
  };
}

// What the roads meeting at a node make of it: corners, a bend or a transition, and how far each
// arm is trimmed back. Arms are numbered by their place in `list`, which is the order they arrive.
function planNode(shapes: Shape[], starts: boolean[], hash: number, key: number[]): NodePlan {
  const list: Arm[] = shapes.map((shape, id) => {
    const start = required(starts[id]);
    const dir = required(shape.dirs[start ? 0 : 1]);
    return {
      id,
      start,
      dir,
      angle: PortableMath.atan2(dir.y, dir.x),
      half: types[shape.type].half,
      type: shape.type,
      trim: 0,
      junction: false,
    };
  });
  const arms = list.slice();
  const plan: NodePlan = {
    serial: serials++,
    round: 0,
    hash,
    key,
    trims: [],
    junction: [],
    partner: list.map(() => -1),
    many: list.length >= 3,
    problems: [],
  };
  const done = (): NodePlan => {
    plan.trims = arms.map((arm) => arm.trim);
    plan.junction = arms.map((arm) => arm.junction);
    return plan;
  };
  const fail = (message: string, roads: number[] = []): void => {
    plan.problems.push({ message, roads });
  };
  list.sort((a, b) => a.angle - b.angle);
  const [a, b] = list as [Arm, Arm, ...Arm[]];
  const type = a.type;
  if (list.some((arm) => !sameNetwork(arm.type, type))) {
    fail('A level crossing does not join railway and road nodes.');
    return done();
  }
  if (type === 'rail' && list.length > 2) {
    fail('For a rail switch, leave a gap and use Tram → Link tracks.');
    return done();
  }
  if (list.length === 2) {
    plan.partner[a.id] = b.id;
    plan.partner[b.id] = a.id;
    const turn = PortableMath.acos(Math.max(-1, Math.min(1, -dot(a.dir, b.dir))));
    if (b.type !== type) {
      if (turn > Math.PI / 6 + 1e-8) {
        fail(
          'Change road type on a gentler stretch (30° or less). Keep the same type through the bend.',
          [a.id, b.id],
        );
      }
    } else if (turn > Math.PI - Math.PI / 12) {
      // Too sharp to round: falls through to the corners below, which report it.
    } else {
      if (turn > 1e-5) {
        // Round the corner on the centreline, then sweep the whole road over it.
        const bendRadius = type === 'rail' ? 10 : roadBendRadius(type);
        a.trim = b.trim = bendRadius * PortableMath.tan(turn / 2);
        plan.bend = {
          a: a.id,
          b: b.id,
          type,
          handle: ((4 * bendRadius) / 3) * PortableMath.tan(turn / 4),
        };
      }
      return done();
    }
  }
  plan.corners = list.map((a, i): CornerPlan => {
    const b = required(list[(i + 1) % list.length]);
    let gap = b.angle - a.angle + (i === list.length - 1 ? tau : 0);
    if (gap < Math.PI / 12) {
      fail('Roads need at least 15° between approaches.', [a.id, b.id]);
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
      const advance = radius / PortableMath.tan(gap / 2);
      from = Math.max(2, cross(diff, b.dir) / sin + advance);
      to = Math.max(2, cross(diff, a.dir) / sin + advance);
      handle = ((4 * radius) / 3) * PortableMath.tan((Math.PI - gap) / 4);
      outerHandle = (handle * (radius - sidewalk)) / radius;
    }
    a.trim = Math.max(a.trim, from);
    b.trim = Math.max(b.trim, to);
    a.junction = b.junction = list.length >= 3;
    return { a: a.id, b: b.id, from, to, handle, outerHandle };
  });
  plan.ring = list.map(({ id }) => id);
  return done();
}

// An arm as the surfaces at a node see it: its road's shape and its trim once streets are cut.
interface Reach {
  shape: Shape;
  start: boolean;
  trim: number;
  half: number;
}

function at(arm: Reach, distance: number, width: number): { p: Point; dir: Point } {
  const { curve, samples, length: total } = arm.shape;
  const row = atDistance(curve, samples, arm.start ? distance : total - distance);
  const dir = mul(row.dir, arm.start ? 1 : -1);
  return { p: offset(row.p, dir, width), dir };
}

function edge(arm: Reach, from: number, to: number, width: number): Point[] {
  const rows = arm.shape.samples;
  const total = arm.shape.length;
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

function corner(c: CornerPlan, arms: Reach[], outer: boolean): Point[] {
  // The kerb, or the back of the pavement.
  const extra = outer ? sidewalk : 0;
  const armA = required(arms[c.a]);
  const armB = required(arms[c.b]);
  const widthA = armA.half + extra;
  const widthB = -(armB.half + extra);
  const a = at(armA, c.from, widthA);
  const b = at(armB, c.to, widthB);
  const handle = outer ? c.outerHandle : c.handle;
  const curve: Curve = [a.p, sub(a.p, mul(a.dir, handle)), sub(b.p, mul(b.dir, handle)), b.p];
  // Edge a from the far end back to the corner, the fillet, then edge b out from it.
  const before = edge(armA, c.from, armA.trim, widthA);
  const out: Point[] = [];
  for (let k = before.length - 1; k >= 1; k--) {
    out.push(required(before[k]));
  }
  for (const { p } of stations(curve)) {
    out.push(p);
  }
  const after = edge(armB, c.to, armB.trim, widthB);
  for (let k = 1; k < after.length; k++) {
    out.push(required(after[k]));
  }
  return out;
}

const seamAt = (arm: Reach): number => (arm.start ? arm.trim : arm.shape.length - arm.trim);

// The surface at a node: a bend, a transition or a junction, from its plan and its arms.
function makeNodePiece(plan: NodePlan, arms: Reach[], round: number): NodePiece {
  const trims = arms.map((arm) => arm.trim);
  if (plan.bend !== undefined) {
    const { type, handle } = plan.bend;
    const a = required(arms[plan.bend.a]);
    const b = required(arms[plan.bend.b]);
    const start = at(a, a.trim, 0);
    const end = at(b, b.trim, 0);
    const rows = stations(
      [start.p, sub(start.p, mul(start.dir, handle)), sub(end.p, mul(end.dir, handle)), end.p],
      type === 'rail' ? 0.5 : 2,
    );
    return {
      round,
      plan,
      trims,
      surface: sweep(rows, type),
      corners: [],
      rows,
      curve: undefined,
      seams: [seamAt(a), seamAt(b)],
      tight: !checkWidth(rows, a.half + verge(type)),
    };
  }
  const corners = plan.corners ?? [];
  const kerbs = corners.map((c) => corner(c, arms, false));
  const surface = {
    kerbs,
    asphalt: kerbs.flat(),
    pavement: corners.flatMap((c) => corner(c, arms, true)),
  };
  const first = required(corners[0]);
  const a = required(arms[first.a]);
  const b = required(arms[first.b]);
  if (plan.many) {
    return {
      round,
      plan,
      trims,
      surface,
      corners: kerbs,
      rows: [],
      curve: undefined,
      seams: [0, 0],
      tight: false,
    };
  }
  const start = at(a, a.trim, 0);
  const end = at(b, b.trim, 0);
  const handle = length(sub(end.p, start.p)) / 3;
  const curve: Curve = [
    start.p,
    sub(start.p, mul(start.dir, handle)),
    sub(end.p, mul(end.dir, handle)),
    end.p,
  ];
  return {
    round,
    plan,
    trims,
    surface,
    corners: kerbs,
    rows: stations(curve, 0.75),
    curve,
    seams: [seamAt(a), seamAt(b)],
    tight: false,
  };
}

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

function file<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

// Grid of the surfaces tested for overlaps, so each is only tested against its neighbours.
const cell = 64;
function cells(box: readonly [number, number, number, number], visit: (key: number) => void): void {
  const [l, t, r, b] = box;
  for (let cy = Math.floor(t / cell); cy <= Math.floor(b / cell); cy++) {
    for (let cx = Math.floor(l / cell); cx <= Math.floor(r / cell); cx++) {
      visit(cy * 65536 + cx);
    }
  }
}

// Orders two surfaces by where they lie, then by their outline, so that the order does not depend
// on how the network is numbered.
function first(p: Piece, q: Piece): boolean {
  for (let k = 0; k < 4; k++) {
    const a = p.box[k] ?? 0;
    const b = q.box[k] ?? 0;
    if (a !== b) return a < b;
  }
  if (p.pavement.length !== q.pavement.length) return p.pavement.length < q.pavement.length;
  for (const [k, a] of p.pavement.entries()) {
    const b = required(q.pavement[k]);
    if (a.x !== b.x) return a.x < b.x;
    if (a.y !== b.y) return a.y < b.y;
  }
  return p.index < q.index;
}

const unlink = (list: Piece[], piece: Piece): void => {
  const at = list.indexOf(piece);
  if (at >= 0) list.splice(at, 1);
};

/**
 * Lays the network out: streets, the surfaces at nodes, the crossings and layers, and the rules
 * it breaks. With a memo, each road, node and surface the last layout already worked out from
 * the same inputs is taken from it, so a small change costs about what it touches; the result
 * is the same either way.
 */
export function layout(graph: Network, options: LayoutOptions = {}): Layout {
  const quiet = options.quiet === true;
  if (quiet && (options.problems !== undefined || options.memo !== undefined)) {
    throw new Error('A quiet layout takes neither problems nor a memo');
  }
  const fail: Fail = quiet ? () => undefined : failer(options.problems);
  const memo = options.memo ?? layoutMemo();
  const round = ++memo.round;
  if (!quiet) checkArms(graph, fail);
  const roadCount = graph.roads.length;
  const nodeCount = graph.nodes.length;

  // Each road's shape: its samples and end directions.
  const shapes: Shape[] = [];
  for (const road of graph.roads) {
    const hash = curveHash(road.curve, road.type);
    let shape = memo.shapes
      .get(hash)
      ?.find((known) => known.type === road.type && sameCurve(known.curve, road.curve));
    if (shape === undefined) {
      shape = makeShape(road.curve, road.type, hash);
      file(memo.shapes, hash, shape);
    }
    shape.round = round;
    shapes.push(shape);
  }
  const samples = shapes.map((shape) => shape.samples);
  for (let id = 0; id < roadCount; id++) {
    const shape = required(shapes[id]);
    for (const end of [0, 1]) {
      if (shape.handles[end] === true) {
        fail('Move the curve handle away from its endpoint.', { roads: [id] });
      }
    }
  }
  if (graph.tramLinks.length > 0) {
    railDirections(graph);
  }

  // The arms at each node, in the order they arrive: road order, a road's start before its end.
  // Arm 2 * road + 0 is the road's start, 2 * road + 1 its end.
  const firstArm = new Int32Array(nodeCount + 1);
  for (const road of graph.roads) {
    firstArm[road.a + 1] = (firstArm[road.a + 1] ?? 0) + 1;
    firstArm[road.b + 1] = (firstArm[road.b + 1] ?? 0) + 1;
  }
  for (let node = 0; node < nodeCount; node++) {
    firstArm[node + 1] = (firstArm[node + 1] ?? 0) + (firstArm[node] ?? 0);
  }
  const armAt = new Int32Array(2 * roadCount);
  const place = new Int32Array(2 * roadCount);
  const fill = firstArm.slice(0, nodeCount);
  graph.roads.forEach((road, id) => {
    for (const [end, node] of [road.a, road.b].entries()) {
      const at = fill[node] ?? 0;
      armAt[at] = 2 * id + end;
      place[2 * id + end] = at - (firstArm[node] ?? 0);
      fill[node] = at + 1;
    }
  });
  const degree = (node: number): number => (firstArm[node + 1] ?? 0) - (firstArm[node] ?? 0);
  const armOf = (node: number, k: number): number => armAt[(firstArm[node] ?? 0) + k] ?? 0;

  // What each node makes of its arms.
  const plans: (NodePlan | undefined)[] = [];
  for (let node = 0; node < nodeCount; node++) {
    const count = degree(node);
    if (count < 2) {
      plans.push(undefined);
      continue;
    }
    const key: number[] = [];
    let hash = 0x811c9dc5 ^ count;
    for (let k = 0; k < count; k++) {
      const arm = armOf(node, k);
      const serial = required(shapes[arm >> 1]).serial;
      key.push(serial, arm & 1);
      hash = Math.imul(Math.imul(hash ^ serial, 0x01000193) ^ (arm & 1), 0x01000193);
    }
    let plan = memo.plans.get(hash)?.find((known) => sameNumbers(known.key, key));
    if (plan === undefined) {
      const own: Shape[] = [];
      const starts: boolean[] = [];
      for (let k = 0; k < count; k++) {
        const arm = armOf(node, k);
        own.push(required(shapes[arm >> 1]));
        starts.push((arm & 1) === 0);
      }
      plan = planNode(own, starts, hash, key);
      file(memo.plans, hash, plan);
    }
    plan.round = round;
    plans.push(plan);
  }
  for (let node = 0; node < nodeCount; node++) {
    for (const { message, roads } of plans[node]?.problems ?? []) {
      fail(message, { nodes: [node], roads: roads.map((k) => armOf(node, k) >> 1) });
    }
  }

  // Streets: each road between the trims its two ends ask for.
  const railPortals = new Set(
    graph.tramLinks.flatMap(({ a, b }) =>
      [a, b]
        .filter(({ lane, t }) => lane === null && (t === 0 || t === 1))
        .map(({ road, t }) => `${String(road)}:${String(t)}`),
    ),
  );
  const trimOf = (node: number, arm: number): number => plans[node]?.trims[place[arm] ?? 0] ?? 0;
  const pieces: StreetPiece[] = [];
  const streets = graph.roads.map((road, id): Street => {
    const shape = required(shapes[id]);
    const planA = plans[road.a];
    const planB = plans[road.b];
    const placeA = place[2 * id] ?? 0;
    const placeB = place[2 * id + 1] ?? 0;
    const trimA = trimOf(road.a, 2 * id);
    const trimB = trimOf(road.b, 2 * id + 1);
    const flags =
      ((planA?.partner[placeA] ?? -1) >= 0 ? 1 : 0) |
      ((planB?.partner[placeB] ?? -1) >= 0 ? 2 : 0) |
      (planA?.junction[placeA] === true ? 4 : 0) |
      (planB?.junction[placeB] === true ? 8 : 0) |
      (degree(road.a) === 1 && !railPortals.has(`${String(id)}:0`) ? 16 : 0) |
      (degree(road.b) === 1 && !railPortals.has(`${String(id)}:1`) ? 32 : 0);
    let piece = memo.streets
      .get(shape)
      ?.find(
        (known) =>
          known.round !== round &&
          known.flags === flags &&
          Object.is(known.trimA, trimA) &&
          Object.is(known.trimB, trimB),
      );
    if (piece === undefined) {
      const all = shape.samples;
      const total = shape.length;
      let a = trimA;
      let b = trimB;
      let clearance: string | undefined;
      if (total - b - a < 3) {
        clearance =
          types[road.type].lanes >= 4 && (flags & 3) !== 0
            ? 'This wide road needs a broader bend. Move the endpoint farther away or use a gentler angle.'
            : 'Not enough road between junctions or bends. Move the endpoint farther away.';
        // Share out what road there is, leaving 3 m or less of street between the ends.
        const scale = Math.max(0, total - 3) / Math.max(1e-9, a + b);
        a *= scale;
        b *= scale;
      }
      const to = total - b;
      const rows = [atDistance(shape.curve, all, a)];
      for (const row of all) {
        if (row.s > a && row.s < to) {
          rows.push(row);
        }
      }
      rows.push(atDistance(shape.curve, all, to));
      piece = {
        round,
        shape,
        trimA,
        trimB,
        flags,
        trims: [a, b],
        rows,
        surface: sweep(rows, road.type, (flags & 16) !== 0, (flags & 32) !== 0),
        clearance,
      };
      file(memo.streets, shape, piece);
    }
    piece.round = round;
    pieces.push(piece);
    return {
      ...piece.surface,
      rows: piece.rows,
      fromJunction: (flags & 4) !== 0,
      toJunction: (flags & 8) !== 0,
      phase: 0,
      reverse: false,
    };
  });
  graph.roads.forEach((road, id) => {
    const piece = required(pieces[id]);
    if (piece.clearance !== undefined) {
      fail(piece.clearance, { roads: [id], nodes: [road.a, road.b] }, true);
    }
    if (piece.shape.wide) {
      fail('This wide road needs a broader curve. Move the bend handle or extend the road.', {
        roads: [id],
      });
    }
    if (piece.shape.tight) {
      fail('This bend is too tight for the road width.', { roads: [id] });
    }
  });
  const raised = graph.terrain !== undefined || graph.nodes.some((node) => (node.h ?? 0) !== 0);
  const planned = plan(graph, samples, streets);
  if (!quiet) checkGrades(graph, samples, streets, fail, planned.lines);

  // The surfaces at nodes: bends, then transitions and junctions.
  const trimmed = (arm: number): number => required(pieces[arm >> 1]).trims[arm & 1] ?? 0;
  const nodePieces: (NodePiece | undefined)[] = [];
  for (let node = 0; node < nodeCount; node++) {
    const plan = plans[node];
    if (plan === undefined || (plan.bend === undefined && plan.corners === undefined)) {
      nodePieces.push(undefined);
      continue;
    }
    const count = degree(node);
    const trims: number[] = [];
    for (let k = 0; k < count; k++) {
      trims.push(trimmed(armOf(node, k)));
    }
    let piece = memo.nodes
      .get(plan)
      ?.find((known) => known.round !== round && sameNumbers(known.trims, trims));
    if (piece === undefined) {
      const arms: Reach[] = [];
      for (let k = 0; k < count; k++) {
        const arm = armOf(node, k);
        const shape = required(shapes[arm >> 1]);
        arms.push({
          shape,
          start: (arm & 1) === 0,
          trim: required(trims[k]),
          half: types[shape.type].half,
        });
      }
      piece = makeNodePiece(plan, arms, round);
      file(memo.nodes, plan, piece);
    }
    piece.round = round;
    nodePieces.push(piece);
  }
  const seamOf = (node: number, piece: NodePiece, k: number, end: 0 | 1): Seam => {
    const arm = armOf(node, k);
    return { road: arm >> 1, start: (arm & 1) === 0, s: piece.seams[end] };
  };
  const bends: Bend[] = [];
  const junctions: Junction[] = [];
  const transitions: Transition[] = [];
  // The bend or transition at the end of each arm, and which way it runs from there.
  const linkAt = new Int32Array(2 * roadCount).fill(-1);
  const links: (Bend | Transition)[] = [];
  const linkArm = (arm: number, reverse: boolean): void => {
    linkAt[arm] = 2 * links.length + (reverse ? 1 : 0);
  };
  nodePieces.forEach((piece, node) => {
    const bend = piece?.plan.bend;
    if (piece === undefined || bend === undefined) return;
    const result: Bend = {
      ...piece.surface,
      type: bend.type,
      node,
      ends: [seamOf(node, piece, bend.a, 0), seamOf(node, piece, bend.b, 1)] as const,
      rows: piece.rows,
      fromJunction: false,
      toJunction: false,
      phase: 0,
      reverse: false,
    };
    bends.push(result);
    linkArm(armOf(node, bend.a), false);
    linkArm(armOf(node, bend.b), true);
    links.push(result);
    if (piece.tight) {
      fail('This bend is too tight for the road width.', {
        nodes: [node],
        roads: [armOf(node, bend.a) >> 1, armOf(node, bend.b) >> 1],
      });
    }
  });
  nodePieces.forEach((piece, node) => {
    const plan = piece?.plan;
    if (piece === undefined || plan?.corners === undefined) return;
    const surface = {
      node,
      arms: (plan.ring ?? []).map((k) => {
        const arm = armOf(node, k);
        return { road: arm >> 1, start: (arm & 1) === 0 };
      }),
      kerbs: piece.surface.kerbs,
      corners: piece.corners,
      asphalt: piece.surface.asphalt,
      pavement: piece.surface.pavement,
    };
    if (plan.many) {
      junctions.push(surface);
      return;
    }
    const { a, b } = required(plan.corners[0]);
    const transition: Transition = {
      ...surface,
      curve: required(piece.curve),
      rows: piece.rows,
      ends: [seamOf(node, piece, a, 0), seamOf(node, piece, b, 1)] as const,
      types: [
        required(shapes[armOf(node, a) >> 1]).type,
        required(shapes[armOf(node, b) >> 1]).type,
      ],
      phase: 0,
      reverse: false,
    };
    transitions.push(transition);
    linkArm(armOf(node, a), false);
    linkArm(armOf(node, b), true);
    links.push(transition);
  });

  // Walk the visible chain, including rounded links, so dashes cross the seams.
  const partnerOf = (arm: number): number => {
    const road = required(graph.roads[arm >> 1]);
    const node = (arm & 1) === 0 ? road.a : road.b;
    const other = plans[node]?.partner[place[arm] ?? 0] ?? -1;
    return other < 0 ? -1 : armOf(node, other);
  };
  const visited = new Uint8Array(roadCount);
  function chain(entry: number): void {
    let next = entry;
    let phase = 0;
    while (next >= 0 && visited[next >> 1] === 0) {
      const id = next >> 1;
      const start = (next & 1) === 0;
      visited[id] = 1;
      const street = required(streets[id]);
      street.phase = phase;
      street.reverse = !start;
      phase += required(street.rows.at(-1)).s - required(street.rows[0]).s;
      const exit = 2 * id + (start ? 1 : 0);
      const link = linkAt[exit] ?? -1;
      if (link >= 0) {
        const seam = required(links[link >> 1]);
        seam.phase = phase;
        seam.reverse = (link & 1) === 1;
        phase += required(seam.rows.at(-1)).s;
      }
      next = partnerOf(exit);
    }
  }
  for (let arm = 0; arm < 2 * roadCount; arm++) {
    if (partnerOf(arm) < 0) {
      chain(arm);
    }
  }
  for (let id = 0; id < roadCount; id++) {
    chain(2 * id);
  }

  const surfaces = [...streets, ...bends, ...transitions, ...junctions];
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
  const lifted = raised ? heights(graph, result, planned).list : [];

  // The surfaces kept from the last layout keep the overlaps found between them; only new ones
  // are tested, against their neighbours in the grid.
  const known = memo.pieces;
  const fresh: Piece[] = [];
  const order: Piece[] = [];
  for (const [i, { pavement, asphalt }] of surfaces.entries()) {
    let piece = known.get(pavement);
    if (piece === undefined || piece.round === round) {
      piece = {
        pavement,
        box: bounds(pavement),
        folds: !quiet && (!simple(pavement) || !simple(asphalt)),
        index: i,
        round,
        stamp: -1,
        touching: [],
      };
      fresh.push(piece);
    }
    piece.round = round;
    piece.index = i;
    order.push(piece);
  }
  const grid = memo.grid;
  for (const piece of known.values()) {
    if (piece.round === round) continue;
    cells(piece.box, (key) => {
      const list = grid.get(key);
      if (list !== undefined) unlink(list, piece);
    });
    for (const other of piece.touching) unlink(other.touching, piece);
  }
  memo.pieces = new Map(order.map((piece) => [piece.pavement, piece]));
  for (const piece of fresh) {
    const [l, t, r, b] = piece.box;
    const near: Piece[] = [];
    const stamp = round * 2 ** 20 + piece.index;
    cells(piece.box, (key) => {
      for (const other of grid.get(key) ?? []) {
        if (other.stamp !== stamp) {
          other.stamp = stamp;
          near.push(other);
        }
      }
    });
    for (const other of near) {
      const [x, y, right, bottom] = other.box;
      if (!(l <= right && x <= r && t <= bottom && y <= b)) continue;
      // The test is not quite symmetric: run it the same way round however the surfaces are
      // numbered, so a layout kept in a memo finds what one from scratch does.
      const [p, q] = first(piece, other) ? [other, piece] : [piece, other];
      // A path meeting a street is never a problem nor a bridge (see the loop below).
      if (quiet && (kinds[piece.index] === 'path') !== (kinds[other.index] === 'path')) continue;
      if (overlaps(p.pavement, q.pavement)) {
        piece.touching.push(other);
        other.touching.push(piece);
      }
    }
    cells(piece.box, (key) => {
      file(grid, key, piece);
    });
  }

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
  order.forEach((piece, i) => {
    if (piece.folds) {
      fail('The junction or bend folds over itself. Try more space or a gentler angle.', where(i));
    }
    const near: number[] = [];
    for (const other of piece.touching) {
      if (other.index < i) near.push(other.index);
    }
    near.sort((p, q) => p - q);
    for (const j of near) {
      // A path ends on the pavement of the street it leads to.
      if ((kinds[i] === 'path') !== (kinds[j] === 'path')) {
        continue;
      }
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
  });
  if (!quiet) checkSpacing(graph, samples, bends, fail, memo.spacing);
  // Only surfaces that pass over another take a layer: the rest stay in the bottom one.
  const lifting = [...new Set(conflicts.flat())].sort((p, q) => p - q);
  const index = new Map(lifting.map((i, k) => [i, k]));
  result.layers = layers(
    lifting.map((i) => required(lifted[i])),
    conflicts.map(([i, j]) => [required(index.get(i)), required(index.get(j))] as const),
  );
  forget(memo);
  for (const link of graph.tramLinks) {
    result.trackConnections.set(link, trackConnection(graph, result, link));
  }
  return result;
}

// Drops what none of the last KEEP layouts used.
function forget(memo: LayoutMemo): void {
  const oldest = memo.round - KEEP;
  for (const map of [memo.shapes, memo.plans, memo.streets, memo.nodes] as Map<
    unknown,
    { round: number }[]
  >[]) {
    for (const [key, list] of map) {
      if (list.every((entry) => entry.round > oldest)) continue;
      const kept = list.filter((entry) => entry.round > oldest);
      if (kept.length === 0) map.delete(key);
      else map.set(key, kept);
    }
  }
}
