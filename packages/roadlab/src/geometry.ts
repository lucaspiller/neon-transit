import {
  checkGrades,
  clearance,
  layers,
  plan,
  separation,
  surfaces as heights,
} from './elevation.ts';
import { atDistance, overlaps, required, simple } from './math.ts';
import type { Curve, Point, Station } from './math.ts';
import { types, verge } from './network.ts';
import type { Network, RoadType, TramLink } from './network.ts';
import { KEEP, layoutMemo } from './memo.ts';
import type { LayoutMemo, NodePiece, NodePlan, Piece, Shape, StreetPiece } from './memo.ts';

import { railDirections } from './rail.ts';
import { checkArms } from './arms.ts';
import { checkSpacing } from './spacing.ts';
import { trackConnection } from './tram.ts';
import type { TrackConnection } from './tram.ts';
export { sweepEdge, sweepStrip, sweep } from './geometry-sweep.ts';

import { bounds, crossing, sweep } from './geometry-sweep.ts';
import { curveHash, makeShape, planNode, sameCurve } from './geometry-plan.ts';
import type { Reach } from './geometry-node.ts';
import { makeNodePiece } from './geometry-node.ts';

export const radius = 4;
export const tau = 2 * Math.PI;
const insideBendRoom = (type: RoadType): number =>
  types[type].lanes >= 6 ? 10 : types[type].lanes >= 4 ? 7 : 2.5;
/** Radius of a bend's centre line on a road of this type. */
export const roadBendRadius = (type: RoadType): number =>
  types[type].half + verge(type) + insideBendRoom(type);
export interface Arm {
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
  // scene workers). The layout is the same; it can't take `problems`, and only a quiet memo
  // (layoutMemo(true)), since a memo filled without the checks would hand a layout that checks
  // an answer with some left out.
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
export function first(p: Piece, q: Piece): boolean {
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
  if (quiet && options.problems !== undefined) {
    throw new Error('A quiet layout takes no problems');
  }
  if (options.memo !== undefined && options.memo.quiet !== quiet) {
    throw new Error('A quiet layout takes only a quiet memo, and a quiet memo only quiet layouts');
  }
  const fail: Fail = quiet ? () => undefined : failer(options.problems);
  const memo = options.memo ?? layoutMemo(quiet);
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
          const type = required(graph.roads[road]).type;
          const hits = crossing(street, track, types[type].half + verge(type));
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
