import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { City } from '@neon-transit/core';
import { roadTerrain, StreetFlag, StreetKind, streetNetwork } from '@neon-transit/core';
import { MAX_ARMS } from '@neon-transit/roadlab/arms.ts';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Problem } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import type { LayoutMemo } from '@neon-transit/roadlab/memo.ts';
import { dropDeadBridges, foldEdge, keepMainComponent, MIN_EDGE } from './cleanup.ts';
import type { Fields } from './fields.ts';
import type { Graph } from './graph.ts';
import { clearOfWater } from './insert.ts';
import { count } from './timings.ts';

/**
 * Makes the street graph fit Road Lab's rules, the same rules the editor holds a player to. Lays
 * the streets out, then fixes what Road Lab reports and tries again: a street too short for the
 * junctions or bends at its ends loses a bend node or folds into a junction, a bend that changes
 * road type too sharply keeps one type, approaches too close in angle lose the minor street, and
 * streets that overlap lose the less important one. Returns the problems left after the last try.
 */
export function fitRoadLab(
  g: Graph,
  f: Fields,
  terrain: City['terrain'],
  size: number,
  keep: (e: number) => boolean = () => false,
  rounds = 24,
  memo: LayoutMemo = layoutMemo(),
): Problem[] {
  const ground = roadTerrain(terrain, size);
  let problems: Problem[] = [];
  let last = '';
  // Once a fix has undone itself, problems go last first, so the ones it kept waiting get a turn.
  let backwards = false;
  for (let round = 0; round < rounds; round++) {
    const live: number[] = [];
    for (let e = 0; e < g.edgeCount; e++) {
      if (g.alive[e] === true) {
        live.push(e);
      }
    }
    const network = streetNetwork(
      g,
      {
        from: live.map((e) => g.a[e] ?? 0),
        to: live.map((e) => g.b[e] ?? 0),
        kind: live.map((e) => g.kind[e] ?? 0),
        flags: live.map((e) => g.flags[e] ?? 0),
      },
      ground,
    );
    problems = [];
    layout(network, { problems, memo });
    count('layouts');
    count('fitRounds');
    count('fitProblems', problems.length);
    if (problems.length === 0) {
      break;
    }
    // One fix per node per round: a fix changes the streets round it, so the rest wait for a
    // fresh layout.
    const touched = new Set<number>();
    const free = (nodes: readonly number[]): boolean => nodes.every((n) => !touched.has(n));
    const touch = (e: number): void => {
      touched.add(g.a[e] ?? 0);
      touched.add(g.b[e] ?? 0);
    };
    let changed = 0;
    for (const problem of backwards ? problems.toReversed() : problems) {
      const edges = problem.roads.map((r) => live[r] ?? -1).filter((e) => g.alive[e] === true);
      const ends = edges.flatMap((e) => [g.a[e] ?? 0, g.b[e] ?? 0]);
      if (!free([...problem.nodes, ...ends])) {
        continue;
      }
      // Nothing named a street: take the streets at the nodes it named.
      const near = edges.length > 0 ? edges : problem.nodes.flatMap((n) => g.adj[n] ?? []);
      // Folding a street into a junction only crowds the junction's arms closer together.
      const fixed =
        fix(g, f, problem, near, keep) ||
        (!problem.message.startsWith('Roads too close') &&
          untangle(g, f, problem, near, keep, true));
      if (fixed) {
        edges.forEach(touch);
        problem.nodes.forEach((n) => touched.add(n));
        changed++;
      }
    }
    count('fitFixes', changed);
    dropDeadBridges(g);
    keepMainComponent(g);
    if (changed === 0) {
      break;
    }
    // A fix that undoes itself (a street taken out and put back) leaves the streets as the last
    // round left them, and every round after would do the same again: the problems it blocked
    // (one fix per node) get a round of going first, and if that changes nothing either, it ends.
    const now = snapshot(g);
    if (now === last) {
      if (backwards) {
        break;
      }
      backwards = true;
    }
    last = now;
  }
  return problems;
}

/**
 * The street graph as the fixes see it: nodes, live streets in order, and the order of the
 * streets at each node, numbered among the live ones so a street put back under a new id compares
 * equal.
 */
function snapshot(g: Graph): string {
  const rank = new Int32Array(g.edgeCount).fill(-1);
  const parts: number[] = [g.nodeCount];
  for (let n = 0; n < g.nodeCount; n++) {
    parts.push(g.x[n] ?? 0, g.y[n] ?? 0);
  }
  let live = 0;
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] === true) {
      rank[e] = live++;
      parts.push(g.a[e] ?? 0, g.b[e] ?? 0, g.kind[e] ?? 0, g.flags[e] ?? 0);
    }
  }
  for (let n = 0; n < g.nodeCount; n++) {
    const list = g.adj[n] ?? [];
    parts.push(-1 - list.length, ...list.map((e) => rank[e] ?? -1));
  }
  return parts.join(',');
}

function fix(
  g: Graph,
  f: Fields,
  problem: Problem,
  edges: readonly number[],
  keep: (e: number) => boolean,
): boolean {
  const { message } = problem;
  if (message.startsWith('Change road type')) {
    // The wider kind, and the narrow pavement if either has it: an old-town street's pavement
    // runs on along the street round the bend.
    const kind = Math.max(...edges.map((e) => g.kind[e] ?? 0));
    const old = edges.some((e) => ((g.flags[e] ?? 0) & StreetFlag.oldPavement) !== 0);
    for (const e of edges) {
      g.kind[e] = kind;
      if (old) {
        g.flags[e] = (g.flags[e] ?? 0) | StreetFlag.oldPavement;
      }
    }
    return edges.length > 0;
  }
  if (message.startsWith('Roads need at least 15°')) {
    const [p, q] = edges;
    if (p === undefined || q === undefined) {
      return false;
    }
    const rank = (e: number): number => (keep(e) ? 1e9 : 0) + (g.kind[e] ?? 0) * 1e6 - g.length(e);
    g.removeEdge(rank(p) < rank(q) ? p : q);
    return true;
  }
  if (
    message.startsWith('Not enough road') ||
    message.startsWith('This wide road needs a broader bend')
  ) {
    const e = edges[0];
    return e !== undefined && shorten(g, f, e, keep);
  }
  if (message.startsWith('The junction or bend folds') || message.startsWith('This bend is too')) {
    for (const n of problem.nodes) {
      if (g.degree(n) === 2 && dissolve(g, f, n)) {
        return true;
      }
    }
    return false;
  }
  if (message.startsWith('Roads overlap') || message.startsWith('Too low to pass over')) {
    return untangle(g, f, problem, edges, keep);
  }
  if (message.startsWith('Roads too close')) {
    return separate(g, f, edges, keep);
  }
  if (message.startsWith('Too many roads at one junction')) {
    return problem.nodes.some((n) => thin(g, f, n, keep));
  }
  return false;
}

/** Fixes a street too short for its ends: straighten a bend away, drop a stub, or fold it. */
function shorten(g: Graph, f: Fields, e: number, keep: (e: number) => boolean): boolean {
  const ends = [g.a[e] ?? 0, g.b[e] ?? 0];
  const bends = ends
    .filter((n) => g.degree(n) === 2)
    .sort((m, n) => deviation(g, m) - deviation(g, n));
  for (const n of bends) {
    if (dissolve(g, f, n)) {
      return true;
    }
  }
  if (!keep(e) && ends.some((n) => g.degree(n) === 1)) {
    g.removeEdge(e);
    return true;
  }
  return foldEdge(g, f, e, keep);
}

/** How far a bend node sits off the straight line between its neighbours, in metres. */
function deviation(g: Graph, n: number): number {
  const [d, e] = g.adj[n] ?? [];
  if (d === undefined || e === undefined) {
    return Infinity;
  }
  const p = g.other(d, n);
  const q = g.other(e, n);
  const px = g.x[p] ?? 0;
  const py = g.y[p] ?? 0;
  const dx = (g.x[q] ?? 0) - px;
  const dy = (g.y[q] ?? 0) - py;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) {
    return Infinity;
  }
  return Math.abs(((g.x[n] ?? 0) - px) * dy - ((g.y[n] ?? 0) - py) * dx) / len;
}

/**
 * Replaces the two streets through a node of degree two with one straight street between its
 * neighbours, the wider kind, when that crosses nothing and keeps out of the water.
 */
function dissolve(g: Graph, f: Fields, n: number): boolean {
  const [d, e] = g.adj[n] ?? [];
  if (d === undefined || e === undefined || g.degree(n) !== 2) {
    return false;
  }
  const p = g.other(d, n);
  const q = g.other(e, n);
  if (p === q || g.edgeBetween(p, q) >= 0) {
    return false;
  }
  const px = g.x[p] ?? 0;
  const py = g.y[p] ?? 0;
  const qx = g.x[q] ?? 0;
  const qy = g.y[q] ?? 0;
  const flags = (g.flags[d] ?? 0) | (g.flags[e] ?? 0);
  if ((flags & StreetFlag.bridge) === 0 && !clearOfWater(f, px, py, qx, qy)) {
    return false;
  }
  const skip = (x: number): boolean => x === d || x === e;
  if (g.firstCrossing(px, py, qx, qy, p, q, skip) !== undefined) {
    return false;
  }
  const kind = Math.max(g.kind[d] ?? 0, g.kind[e] ?? 0);
  g.removeEdge(d);
  g.removeEdge(e);
  g.addEdge(p, q, kind, flags);
  return true;
}

/**
 * Streets that can still step down to the old town's narrower pavement do, to make room before
 * anything is reshaped or removed. True when one did.
 */
function narrowPavements(
  g: Graph,
  edges: readonly number[],
  keep: (e: number) => boolean,
): boolean {
  let narrowed = false;
  for (const e of edges) {
    const flags = g.flags[e] ?? 0;
    if (
      !keep(e) &&
      g.kind[e] === StreetKind.street &&
      (flags & (StreetFlag.oldPavement | StreetFlag.path)) === 0
    ) {
      g.flags[e] = flags | StreetFlag.oldPavement;
      narrowed = true;
    }
  }
  return narrowed;
}

/**
 * Two street surfaces overlap. Streets first take the narrower pavement; failing that a bend
 * straightens, and failing that the less important street goes, if the network stays joined
 * without it.
 */
function untangle(
  g: Graph,
  f: Fields,
  problem: Problem,
  edges: readonly number[],
  keep: (e: number) => boolean,
  lastResort = false,
): boolean {
  if (narrowPavements(g, edges, keep)) {
    return true;
  }
  // A bend or junction surface: try straightening a bend node first.
  for (const n of problem.nodes) {
    if (g.degree(n) === 2 && dissolve(g, f, n)) {
      return true;
    }
  }
  // When the usual fix failed, a short street can still fold into a junction.
  if (lastResort) {
    for (const e of [...edges].sort((p, q) => g.length(p) - g.length(q))) {
      if (g.length(e) < 40 && !keep(e) && foldEdge(g, f, e, keep)) {
        return true;
      }
    }
  }
  // Kept streets (the airport's) stay: the streets at the named junctions give way instead.
  const kept = edges.filter((e) => !keep(e));
  const candidates =
    kept.length > 0 ? kept : problem.nodes.flatMap((n) => g.adj[n] ?? []).filter((e) => !keep(e));
  if (candidates.length === 0) {
    return false;
  }
  // A dead end goes before anything else is reshaped.
  for (const e of candidates) {
    if (g.degree(g.a[e] ?? 0) === 1 || g.degree(g.b[e] ?? 0) === 1) {
      g.removeEdge(e);
      return true;
    }
  }
  // Or a bend at the end of a street involved.
  for (const e of candidates) {
    for (const n of [g.a[e] ?? 0, g.b[e] ?? 0]) {
      if (g.degree(n) === 2 && dissolve(g, f, n)) {
        return true;
      }
    }
  }
  // Dead ends go first, then the least important street whose loss keeps the network joined.
  const rank = (e: number): number =>
    (g.degree(g.a[e] ?? 0) === 1 || g.degree(g.b[e] ?? 0) === 1 ? 0 : 1e9) +
    (g.kind[e] ?? 0) * 1e6 +
    g.length(e);
  return [...candidates].sort((p, q) => rank(p) - rank(q)).some((e) => cut(g, e, keep));
}

/**
 * Two streets too close together, beside each other or as a narrow wedge at a junction. Streets
 * first take the narrower pavement. Then only the lesser one it may change gives way, so a main road never gives way to a side street (nor the
 * airport loop to anything): it loses a dead end, straightens a bend at one end, or goes, if the
 * network stays joined without it.
 */
function separate(
  g: Graph,
  f: Fields,
  edges: readonly number[],
  keep: (e: number) => boolean,
): boolean {
  if (narrowPavements(g, edges, keep)) {
    return true;
  }
  const free = edges.filter((e) => !keep(e));
  const least = Math.min(...free.map((e) => g.kind[e] ?? 0));
  const candidates = free
    .filter((e) => (g.kind[e] ?? 0) === least)
    .sort((p, q) => g.length(p) - g.length(q));
  for (const e of candidates) {
    if (g.degree(g.a[e] ?? 0) === 1 || g.degree(g.b[e] ?? 0) === 1) {
      g.removeEdge(e);
      return true;
    }
  }
  for (const e of candidates) {
    for (const n of [g.a[e] ?? 0, g.b[e] ?? 0]) {
      if (g.degree(n) === 2 && dissolve(g, f, n)) {
        return true;
      }
    }
  }
  return candidates.some((e) => cut(g, e, keep));
}

/**
 * A junction with more than MAX_ARMS streets: a side street goes, the one squeezed closest to the
 * street beside it first, if the network stays joined without it or loses only a stub; else one
 * moves onto the street beside it. Main roads and the airport loop stay.
 */
function thin(g: Graph, f: Fields, n: number, keep: (e: number) => boolean): boolean {
  if (g.degree(n) <= MAX_ARMS) {
    return false;
  }
  const angle = (e: number): number => {
    const o = g.other(e, n);
    return PortableMath.atan2((g.y[o] ?? 0) - (g.y[n] ?? 0), (g.x[o] ?? 0) - (g.x[n] ?? 0));
  };
  const turn = (p: number, q: number): number => {
    const t = Math.abs(angle(p) - angle(q));
    return Math.min(t, 2 * Math.PI - t);
  };
  // A street put back after a failed try comes back under a new id, so each pass reads the
  // junction afresh.
  const around = (): number[] => [...(g.adj[n] ?? [])].sort((p, q) => angle(p) - angle(q));
  const side = (): number[] => {
    const all = around();
    // The smaller turn to the street either side.
    const room = (e: number): number => {
      const i = all.indexOf(e);
      return Math.min(...[i - 1, i + 1].map((j) => turn(e, all.at(j % all.length) ?? e)));
    };
    return all
      .filter((e) => !keep(e) && (g.kind[e] ?? 0) < StreetKind.avenue)
      .sort((p, q) => (g.kind[p] ?? 0) - (g.kind[q] ?? 0) || room(p) - room(q));
  };
  return (
    side().some((e) => cut(g, e, keep, false)) ||
    side().some((e) => cut(g, e, keep, true)) ||
    side().some((e) =>
      around()
        .filter((d) => d !== e)
        .sort((p, q) => turn(e, p) - turn(e, q))
        .some((d) => move(g, f, n, e, d, keep)),
    )
  );
}

/** The shortest street a street moved off a crowded junction may join, metres: it joins halfway. */
const MOVE_ONTO = 80;
/** The least angle a moved street meets the street it joins at, and its other streets at. */
const MOVE_ANGLE = Math.PI / 6;

/**
 * Moves street e off junction n onto street d beside it: e's far end is joined to the middle of
 * d instead, at a new junction, if that way is dry, crosses nothing and meets the streets at both
 * ends at a fair angle. Bridges and kept streets stay. True when it moved.
 */
function move(
  g: Graph,
  f: Fields,
  n: number,
  e: number,
  d: number,
  keep: (e: number) => boolean,
): boolean {
  const o = g.other(e, n);
  const m = g.other(d, n);
  const length = g.length(d);
  const bridge = (s: number): boolean => ((g.flags[s] ?? 0) & StreetFlag.bridge) !== 0;
  if (keep(d) || bridge(d) || bridge(e) || m === o || length < MOVE_ONTO) {
    return false;
  }
  const ox = g.x[o] ?? 0;
  const oy = g.y[o] ?? 0;
  const nx = g.x[n] ?? 0;
  const ny = g.y[n] ?? 0;
  const px = (nx + (g.x[m] ?? 0)) / 2;
  const py = (ny + (g.y[m] ?? 0)) / 2;
  const dx = px - ox;
  const dy = py - oy;
  const span = Math.hypot(dx, dy);
  const along = Math.abs(dx * ((g.x[m] ?? 0) - nx) + dy * ((g.y[m] ?? 0) - ny)) / (span * length);
  if (
    span < 2 * MIN_EDGE ||
    PortableMath.acos(Math.min(1, along)) < MOVE_ANGLE ||
    g.minAngleAt(o, dx, dy, e) < MOVE_ANGLE ||
    !clearOfWater(f, ox, oy, px, py) ||
    g.firstCrossing(ox, oy, px, py, o, -1, (c) => c === d || c === e) !== undefined
  ) {
    return false;
  }
  const kind = g.kind[e] ?? 0;
  const flags = g.flags[e] ?? 0;
  g.removeEdge(e);
  g.addEdge(o, g.splitEdge(d, px, py), kind, flags);
  return true;
}

/** The most junctions a street taken out may cut off from the rest; the cut-off piece goes too. */
const STUB = 8;

/**
 * Takes street e out when the network stays joined without it, or (with `stubs`) when all it
 * cuts off is a stub of at most STUB junctions without a kept street, which goes with it once the
 * round is over. Otherwise e stays. True when it went.
 */
function cut(g: Graph, e: number, keep: (e: number) => boolean, stubs = true): boolean {
  const a = g.a[e] ?? 0;
  const b = g.b[e] ?? 0;
  const kind = g.kind[e] ?? 0;
  const flags = g.flags[e] ?? 0;
  g.removeEdge(e);
  if (joined(g, a, b) || (stubs && (stub(g, a, keep) || stub(g, b, keep)))) {
    return true;
  }
  g.addEdge(a, b, kind, flags);
  return false;
}

/** True when the streets reached from n make up at most STUB junctions, none of them kept. */
function stub(g: Graph, n: number, keep: (e: number) => boolean): boolean {
  const seen = new Set([n]);
  const queue = [n];
  // The queue grows as it goes: for-of reaches what is pushed on the way.
  for (const at of queue) {
    for (const e of g.adj[at] ?? []) {
      if (keep(e)) {
        return false;
      }
      const o = g.other(e, at);
      if (!seen.has(o)) {
        seen.add(o);
        queue.push(o);
        if (queue.length > STUB) {
          return false;
        }
      }
    }
  }
  return true;
}

/** True when b can be reached from a along live streets. */
function joined(g: Graph, a: number, b: number): boolean {
  const seen = new Set([a]);
  const queue = [a];
  for (let i = 0; i < queue.length && queue.length < 4000; i++) {
    const n = queue[i] ?? 0;
    if (n === b) {
      return true;
    }
    for (const e of g.adj[n] ?? []) {
      const o = g.other(e, n);
      if (!seen.has(o)) {
        seen.add(o);
        queue.push(o);
      }
    }
  }
  return seen.has(b);
}

/**
 * Road Lab changes road type only where a road runs on at 30° or less. Where a later upgrade left
 * two kinds meeting at a sharper bend, the narrower one takes the wider kind, along the chain.
 */
export function matchBendKinds(
  nodes: Pick<City['nodes'], 'x' | 'y'>,
  edges: Pick<City['edges'], 'from' | 'to' | 'kind'>,
  floor?: Uint8Array,
): void {
  const ends = Array.from(nodes.x, (): number[] => []);
  for (let e = 0; e < edges.from.length; e++) {
    ends[edges.from[e] ?? 0]?.push(e);
    ends[edges.to[e] ?? 0]?.push(e);
  }
  const limit = PortableMath.cos(Math.PI / 6);
  const queue = ends.map((_, n) => n);
  while (queue.length > 0) {
    const n = queue.pop() ?? 0;
    const [d, e] = ends[n] ?? [];
    if (d === undefined || e === undefined || ends[n]?.length !== 2) {
      continue;
    }
    const kd = edges.kind[d] ?? 0;
    const ke = edges.kind[e] ?? 0;
    if (kd === ke) {
      continue;
    }
    const away = (x: number): [number, number] => {
      const o = edges.from[x] === n ? (edges.to[x] ?? 0) : (edges.from[x] ?? 0);
      const dx = (nodes.x[o] ?? 0) - (nodes.x[n] ?? 0);
      const dy = (nodes.y[o] ?? 0) - (nodes.y[n] ?? 0);
      const len = Math.max(Math.hypot(dx, dy), 1e-9);
      return [dx / len, dy / len];
    };
    const [ax, ay] = away(d);
    const [bx, by] = away(e);
    // Straight on is -1: the turn is the angle away from that.
    if (-(ax * bx + ay * by) >= limit) {
      continue;
    }
    // With a floor, the wider street steps back down to the narrower kind if it was upgraded.
    const wide = kd > ke ? d : e;
    const lower = floor !== undefined && (floor[wide] ?? 0) <= Math.min(kd, ke);
    const changed = lower ? wide : kd < ke ? d : e;
    edges.kind[changed] = lower ? Math.min(kd, ke) : Math.max(kd, ke);
    const far = edges.from[changed] === n ? (edges.to[changed] ?? 0) : (edges.from[changed] ?? 0);
    queue.push(far);
  }
}

/**
 * Main roads are upgraded after the street graph is fixed, and a wider road may no longer fit.
 * Upgraded streets Road Lab objects to go back to the kind they had before, `before`, and
 * bends are matched again by stepping down, until nothing upgraded breaks a rule. Returns the
 * streets it stepped back down.
 */
export function settleKinds(
  nodes: Pick<City['nodes'], 'x' | 'y'>,
  edges: Pick<City['edges'], 'from' | 'to' | 'kind'>,
  before: Uint8Array,
  terrain: City['terrain'],
  size: number,
  memo: LayoutMemo = layoutMemo(),
): Set<number> {
  const reverted = new Set<number>();
  const nearby = new Set<number>();
  const ground = roadTerrain(terrain, size);
  const ends = Array.from(nodes.x, (): number[] => []);
  for (let e = 0; e < edges.from.length; e++) {
    ends[edges.from[e] ?? 0]?.push(e);
    ends[edges.to[e] ?? 0]?.push(e);
  }
  for (let round = 0; round < 8; round++) {
    const problems: Problem[] = [];
    layout(streetNetwork(nodes, edges, ground), { problems, memo });
    count('layouts');
    count('settleRounds');
    count('settleProblems', problems.length);
    // The upgrade that broke a rule is on a street the problem names, or else on a neighbour: a
    // wider street next door takes a transition or junction out of this one.
    let changed = 0;
    for (const problem of problems) {
      const own = problem.roads.filter((e) => (edges.kind[e] ?? 0) > (before[e] ?? 0));
      if (own.length > 0) {
        for (const e of own) {
          edges.kind[e] = before[e] ?? 0;
          reverted.add(e);
          changed++;
        }
        continue;
      }
      const nodesNear = new Set(problem.nodes);
      for (const e of problem.roads) {
        nodesNear.add(edges.from[e] ?? 0);
        nodesNear.add(edges.to[e] ?? 0);
      }
      const near = new Set(problem.roads);
      for (const n of nodesNear) {
        for (const e of ends[n] ?? []) {
          near.add(e);
        }
      }
      for (const e of near) {
        if ((edges.kind[e] ?? 0) > (before[e] ?? 0)) {
          edges.kind[e] = before[e] ?? 0;
          nearby.add(e);
          changed++;
        }
      }
    }
    count('settleReverts', changed);
    if (changed === 0) {
      break;
    }
    matchBendKinds(nodes, edges, before);
  }
  // A neighbour stepped down may have been innocent: name those only when nothing else was.
  return reverted.size > 0 ? reverted : nearby;
}
