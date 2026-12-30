import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { nextFloat, nextInt, nextRange, StreetKind } from '@neon-transit/core';
import type { Centre } from './centres.ts';
import type { Fields } from './fields.ts';
import type { Graph } from './graph.ts';
import { clearOfWater, drawRoad, through } from './insert.ts';
import type { Noise2 } from './noise.ts';
import { chaikin, MinHeap } from './terrain.ts';

/** Grid the router plans major roads on. */
const CELL = 15;
interface RouteOptions {
  /** Extra cost per water cell crossed; Infinity forbids water. */
  readonly waterCost: number;
  /** Grade above which climbing gets expensive fast. */
  readonly maxGrade: number;
  /** Cost multiplier near existing major roads, so new ones keep apart. */
  readonly repel: number;
  /** Give up when more than this share of the path runs beside major roads. */
  readonly maxShared?: number;
}

/**
 * Plans major roads as cheapest paths over the terrain: they follow valleys
 * and the coast, climb hills along the contours and cross water at narrow
 * places. Noise in the cost bends them so they never look ruled.
 */
export class Router {
  private readonly n: number;
  private readonly height: Float32Array;
  private readonly water: Uint8Array;
  /** 1 on reserved land, which routes never enter. */
  private readonly blocked: Uint8Array;
  private readonly wiggle: Float32Array;
  /** 1 near existing major roads. */
  readonly near: Uint8Array;

  constructor(f: Fields, noise: Noise2) {
    this.n = Math.floor(f.size / CELL) + 1;
    const n = this.n;
    this.height = new Float32Array(n * n);
    this.water = new Uint8Array(n * n);
    this.blocked = new Uint8Array(n * n);
    this.wiggle = new Float32Array(n * n);
    this.near = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = i * CELL;
        const y = j * CELL;
        this.height[k] = f.height(x, y);
        this.water[k] = f.water(x, y) ? 1 : 0;
        // Reserved land and a band round it, so routes don't hug its fence.
        this.blocked[k] = f.reserved(x, y, -10) ? 1 : 0;
        this.wiggle[k] = 1 + 0.45 * (noise(x / 180 + 500, y / 180 - 300) + 1);
      }
    }
  }

  /** Marks cells within ~4 cells (60 m) of a polyline as taken by a major road. */
  markRoad(line: readonly number[]): void {
    const n = this.n;
    for (let k = 0; k < line.length; k += 2) {
      const ci = Math.round((line[k] ?? 0) / CELL);
      const cj = Math.round((line[k + 1] ?? 0) / CELL);
      for (let dj = -4; dj <= 4; dj++) {
        for (let di = -4; di <= 4; di++) {
          const i = ci + di;
          const j = cj + dj;
          if (i >= 0 && j >= 0 && i < n && j < n) {
            this.near[j * n + i] = 1;
          }
        }
      }
    }
  }

  /** A smooth polyline from (ax, ay) to (bx, by), or undefined if unreachable. */
  route(ax: number, ay: number, bx: number, by: number, o: RouteOptions): number[] | undefined {
    const n = this.n;
    const clampCell = (v: number): number => Math.min(Math.max(Math.round(v / CELL), 0), n - 1);
    const start = clampCell(ay) * n + clampCell(ax);
    const goal = clampCell(by) * n + clampCell(bx);
    const gi = goal % n;
    const gj = Math.floor(goal / n);
    const si = start % n;
    const sj = Math.floor(start / n);
    const dist = new Float64Array(n * n).fill(Infinity);
    const prev = new Int32Array(n * n).fill(-1);
    const heap = new MinHeap();
    dist[start] = 0;
    heap.push(start, 0);
    const free = 8; // cells around the ends that ignore repel
    while (heap.size > 0) {
      const key = heap.peekKey();
      const cur = heap.pop();
      if (cur === goal) {
        break;
      }
      const ci = cur % n;
      const cj = Math.floor(cur / n);
      const base = dist[cur] ?? 0;
      // A stale entry: this cell was settled from a cheaper one already.
      if (key > base + Math.hypot(ci - gi, cj - gj) * CELL * 1.6) {
        continue;
      }
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) {
            continue;
          }
          const len = Math.hypot(di, dj) * CELL;
          const ni = ci + di;
          const nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= n || nj >= n) {
            continue;
          }
          const k = nj * n + ni;
          // Reserved land is off limits, except right by the ends (an
          // airport gate sits on its own fence).
          if (
            this.blocked[k] === 1 &&
            Math.max(Math.abs(ni - si), Math.abs(nj - sj)) > 2 &&
            Math.max(Math.abs(ni - gi), Math.abs(nj - gj)) > 2
          ) {
            continue;
          }
          // Bridges are level: steps onto, over or off water pay no grade.
          const wet = this.water[k] === 1 || this.water[cur] === 1;
          const grade = wet ? 0 : Math.abs((this.height[k] ?? 0) - (this.height[cur] ?? 0)) / len;
          let cost = len * (this.wiggle[k] ?? 1);
          cost *= 1 + (grade / o.maxGrade) ** 2 * (grade > o.maxGrade ? 8 : 1);
          if (this.water[k] === 1) {
            if (!Number.isFinite(o.waterCost)) {
              continue;
            }
            cost += o.waterCost;
          }
          if (this.near[k] === 1) {
            const endDist = Math.min(
              Math.max(Math.abs(ni - si), Math.abs(nj - sj)),
              Math.max(Math.abs(ni - gi), Math.abs(nj - gj)),
            );
            if (endDist > free) {
              cost *= o.repel;
            }
          }
          const d = base + cost;
          if (d < (dist[k] ?? Infinity)) {
            dist[k] = d;
            prev[k] = cur;
            heap.push(k, d + Math.hypot(ni - gi, nj - gj) * CELL * 1.6);
          }
        }
      }
    }
    if (!Number.isFinite(dist[goal] ?? Infinity)) {
      return undefined;
    }
    const cells: number[] = [];
    for (let k = goal; k !== -1; k = prev[k] ?? -1) {
      cells.push(k);
    }
    cells.reverse();
    if (o.maxShared !== undefined) {
      let shared = 0;
      for (const k of cells) {
        shared += this.near[k] ?? 0;
      }
      if (shared > cells.length * o.maxShared) {
        return undefined;
      }
    }
    const line: number[] = [ax, ay];
    for (let c = 1; c < cells.length - 1; c++) {
      const k = cells[c] ?? 0;
      line.push((k % n) * CELL, Math.floor(k / n) * CELL);
    }
    line.push(bx, by);
    return smoothKeepEnds(line, 3);
  }
}

function smoothKeepEnds(line: number[], rounds: number): number[] {
  let out = line;
  for (let r = 0; r < rounds; r++) {
    out = chaikin(out);
  }
  return out;
}

export interface MajorRoads {
  /** Radius of the ring boulevard around the old core. */
  readonly ringRadius: number;
  /** The ring's centre line, closed, for later stages (district cuts). */
  readonly ring: number[];
}

/**
 * The skeleton: a square at each centre, the ring boulevard where the old
 * walls stood, gates on the ring with main streets in to the square,
 * arterials out to the later centres, radial avenues to the map edge, and
 * arterials between the later centres.
 */
export function layMajorRoads(
  rng: RngState,
  g: Graph,
  f: Fields,
  noise: Noise2,
  centres: readonly Centre[],
): MajorRoads {
  const size = f.size;
  const router = new Router(f, noise);
  const core = centres[0];
  if (core === undefined) {
    throw new Error('No centres');
  }

  // Squares first, so roads arrive at their corners.
  const squareNodes: number[][] = [];
  centres.forEach((c, i) => {
    const r = i === 0 ? nextRange(rng, 32, 48) : nextRange(rng, 24, 36);
    const sides = 4 + nextInt(rng, 3);
    const turn = nextRange(rng, 0, Math.PI * 2);
    const pts: number[] = [];
    for (let s = 0; s < sides; s++) {
      const a = turn + ((s + nextRange(rng, -0.2, 0.2)) / sides) * Math.PI * 2;
      const rr = r * nextRange(rng, 0.75, 1.25);
      pts.push(c.x + PortableMath.cos(a) * rr, c.y + PortableMath.sin(a) * rr);
    }
    // Corners straight onto the graph: a square is a few short sides.
    const nodes: number[] = [];
    for (let s = 0; s < sides; s++) {
      const x = pts[s * 2] ?? 0;
      const y = pts[s * 2 + 1] ?? 0;
      if (!f.water(x, y)) {
        nodes.push(g.addNode(x, y));
      }
    }
    for (let s = 0; s < nodes.length && nodes.length >= 3; s++) {
      const a = nodes[s] ?? 0;
      const b = nodes[(s + 1) % nodes.length] ?? 0;
      if (clearOfWater(f, g.x[a] ?? 0, g.y[a] ?? 0, g.x[b] ?? 0, g.y[b] ?? 0)) {
        g.addEdge(a, b, StreetKind.street);
      }
    }
    squareNodes.push(nodes);
  });

  // The ring boulevard.
  const ringRadius = nextRange(rng, 300, 420);
  const ring: number[] = [];
  const ringTurn = nextRange(rng, 0, Math.PI * 2);
  const segments = 28;
  for (let s = 0; s <= segments; s++) {
    const a = ringTurn + (s / segments) * Math.PI * 2;
    const r =
      ringRadius *
      (1 + 0.14 * noise(PortableMath.cos(a) * 1.3 + 40, PortableMath.sin(a) * 1.3 + 40));
    ring.push(
      clampIn(core.x + PortableMath.cos(a) * r, size),
      clampIn(core.y + PortableMath.sin(a) * r, size),
    );
  }
  const smoothRing = chaikin(chaikin(ring));
  const ringNodes = drawRoad(g, f, smoothRing, {
    kind: StreetKind.boulevard,
    maxBridge: 200,
    spacing: 55,
  });
  router.markRoad(smoothRing);

  // Gates: ring nodes spread round the circle.
  const gateCount = 5 + nextInt(rng, 3);
  const gates: { node: number; angle: number }[] = [];
  const liveRing = ringNodes.filter((v) => v >= 0);
  for (let k = 0; k < gateCount; k++) {
    const want = ringTurn + ((k + nextRange(rng, -0.25, 0.25)) / gateCount) * Math.PI * 2;
    let best = -1;
    let bestDiff = 0.35;
    for (const v of liveRing) {
      const a = PortableMath.atan2((g.y[v] ?? 0) - core.y, (g.x[v] ?? 0) - core.x);
      const diff = Math.abs(angleDiff(a, want));
      if (diff < bestDiff && !gates.some((gt) => gt.node === v)) {
        bestDiff = diff;
        best = v;
      }
    }
    if (best >= 0) {
      gates.push({
        node: best,
        angle: PortableMath.atan2((g.y[best] ?? 0) - core.y, (g.x[best] ?? 0) - core.x),
      });
    }
  }

  // Main streets from the gates in to the core square.
  const coreSquare = squareNodes[0] ?? [];
  for (const gate of gates) {
    const gx = g.x[gate.node] ?? 0;
    const gy = g.y[gate.node] ?? 0;
    const target = nearestOf(g, coreSquare, gx, gy);
    if (target < 0) {
      continue;
    }
    const line = router.route(gx, gy, g.x[target] ?? 0, g.y[target] ?? 0, {
      waterCost: Infinity,
      maxGrade: 0.1,
      repel: 1,
    });
    if (line !== undefined) {
      layLine(g, f, gate.node, target, line, StreetKind.street, 0, 40);
    }
  }

  const majorOptions = { waterCost: 60, maxGrade: 0.07, repel: 3, maxShared: 0.3 };
  const later = centres.slice(1);
  const usedGates = new Set<number>();

  // Arterials from the nearest gate out to each later centre.
  later.forEach((c, i) => {
    const angle = PortableMath.atan2(c.y - core.y, c.x - core.x);
    let gate = gates[0];
    let bestDiff = Infinity;
    for (const gt of gates) {
      const d = Math.abs(angleDiff(gt.angle, angle));
      if (d < bestDiff) {
        bestDiff = d;
        gate = gt;
      }
    }
    if (gate === undefined) {
      return;
    }
    usedGates.add(gate.node);
    const target = nearestOf(g, squareNodes[i + 1] ?? [], g.x[gate.node] ?? 0, g.y[gate.node] ?? 0);
    if (target < 0) {
      return;
    }
    const line = router.route(
      g.x[gate.node] ?? 0,
      g.y[gate.node] ?? 0,
      g.x[target] ?? 0,
      g.y[target] ?? 0,
      majorOptions,
    );
    if (line !== undefined) {
      layLine(g, f, gate.node, target, line, StreetKind.sixLane, 340, 60);
      router.markRoad(line);
    }
  });

  // Radial avenues from the other gates to the map edge.
  for (const gate of gates) {
    if (usedGates.has(gate.node) && nextFloat(rng) < 0.7) {
      continue;
    }
    const gx = g.x[gate.node] ?? 0;
    const gy = g.y[gate.node] ?? 0;
    const exit = edgePoint(core.x, core.y, gate.angle + nextRange(rng, -0.25, 0.25), size);
    const line = router.route(gx, gy, exit.x, exit.y, { ...majorOptions, repel: 4 });
    if (line !== undefined) {
      layLine(g, f, gate.node, -1, line, StreetKind.avenue, 260, 60);
      router.markRoad(line);
    }
  }

  // Arterials between later centres (a spanning tree plus one loop), and
  // one exit from each later centre to the map edge.
  const links = spanningLinks(later, rng);
  for (const [a, b] of links) {
    const ca = later[a];
    const cb = later[b];
    const na = nearestOf(g, squareNodes[a + 1] ?? [], cb?.x ?? 0, cb?.y ?? 0);
    const nb = nearestOf(g, squareNodes[b + 1] ?? [], ca?.x ?? 0, ca?.y ?? 0);
    if (na < 0 || nb < 0) {
      continue;
    }
    const line = router.route(g.x[na] ?? 0, g.y[na] ?? 0, g.x[nb] ?? 0, g.y[nb] ?? 0, majorOptions);
    if (line !== undefined) {
      layLine(g, f, na, nb, line, StreetKind.sixLane, 340, 60);
      router.markRoad(line);
    }
  }
  later.forEach((c, i) => {
    const away = PortableMath.atan2(c.y - core.y, c.x - core.x) + nextRange(rng, -0.5, 0.5);
    const exit = edgePoint(c.x, c.y, away, size);
    if (Math.hypot(exit.x - c.x, exit.y - c.y) > 1100) {
      return;
    }
    const start = nearestOf(g, squareNodes[i + 1] ?? [], exit.x, exit.y);
    if (start < 0) {
      return;
    }
    const line = router.route(g.x[start] ?? 0, g.y[start] ?? 0, exit.x, exit.y, majorOptions);
    if (line !== undefined) {
      layLine(g, f, start, -1, line, StreetKind.avenue, 260, 60);
      router.markRoad(line);
    }
  });

  return { ringRadius, ring: smoothRing };
}

/** Draws a routed line, tied to known start and end nodes when given. */
export function layLine(
  g: Graph,
  f: Fields,
  from: number,
  to: number,
  line: number[],
  kind: number,
  maxBridge: number,
  spacing: number,
): void {
  const nodes = drawRoad(g, f, line, { kind, maxBridge, spacing });
  const first = nodes.find((v) => v >= 0);
  if (first !== undefined && first !== from && from >= 0) {
    through(g, f, from, g.x[first] ?? 0, g.y[first] ?? 0, kind);
  }
  const last = [...nodes].reverse().find((v) => v >= 0);
  if (last !== undefined && to >= 0 && last !== to) {
    through(g, f, last, g.x[to] ?? 0, g.y[to] ?? 0, kind);
  }
}

function nearestOf(g: Graph, nodes: readonly number[], x: number, y: number): number {
  let best = -1;
  let bestD = Infinity;
  for (const v of nodes) {
    if (g.degree(v) === 0) {
      continue;
    }
    const d = ((g.x[v] ?? 0) - x) ** 2 + ((g.y[v] ?? 0) - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  return best;
}

/** Where a ray from (x, y) at `angle` leaves the map, pulled 2 m inside. */
function edgePoint(x: number, y: number, angle: number, size: number): { x: number; y: number } {
  const dx = PortableMath.cos(angle);
  const dy = PortableMath.sin(angle);
  let t = Infinity;
  if (dx > 1e-9) {
    t = Math.min(t, (size - 2 - x) / dx);
  }
  if (dx < -1e-9) {
    t = Math.min(t, (2 - x) / dx);
  }
  if (dy > 1e-9) {
    t = Math.min(t, (size - 2 - y) / dy);
  }
  if (dy < -1e-9) {
    t = Math.min(t, (2 - y) / dy);
  }
  return { x: x + dx * t, y: y + dy * t };
}

function spanningLinks(centres: readonly Centre[], rng: RngState): [number, number][] {
  const n = centres.length;
  if (n < 2) {
    return [];
  }
  const inTree = [0];
  const links: [number, number][] = [];
  const d = (a: number, b: number): number =>
    Math.hypot(
      (centres[a]?.x ?? 0) - (centres[b]?.x ?? 0),
      (centres[a]?.y ?? 0) - (centres[b]?.y ?? 0),
    );
  while (inTree.length < n) {
    let best: [number, number] | undefined;
    let bestD = Infinity;
    for (const a of inTree) {
      for (let b = 0; b < n; b++) {
        if (!inTree.includes(b) && d(a, b) < bestD) {
          bestD = d(a, b);
          best = [a, b];
        }
      }
    }
    if (best === undefined) {
      break;
    }
    inTree.push(best[1]);
    // Far-apart centres are linked through the core's radials instead.
    if (bestD < 1600) {
      links.push(best);
    }
  }
  if (n >= 4 && nextFloat(rng) < 0.6) {
    links.push([0, n - 1]);
  }
  return links;
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) {
    d -= Math.PI * 2;
  }
  while (d < -Math.PI) {
    d += Math.PI * 2;
  }
  return d;
}

function clampIn(v: number, size: number): number {
  return Math.min(Math.max(v, 30), size - 30);
}
