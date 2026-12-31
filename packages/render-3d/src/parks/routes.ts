import type { Polygon, Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import { edgeDistance, lineDistance, resample, smooth, within } from './ground.ts';

/**
 * Where a park's paths can go: a grid of points inside the ring, each far
 * enough from the outline for a path, joined to its eight neighbours. Paths
 * are cheapest routes over it, and a step costs more the nearer it is to the
 * outline, so they keep to the middle and bend round the corners of an
 * L-shaped or crooked park instead of leaving it.
 */
export class PathGrid {
  readonly step: number;
  /** Per node: position and distance to the outline. */
  readonly x: number[] = [];
  readonly y: number[] = [];
  readonly depth: number[] = [];
  private readonly index = new Map<number, number>();
  private readonly i0: number;
  private readonly j0: number;
  private readonly cols: number;

  readonly ring: Polygon;

  constructor(ring: Polygon, margin: number, step: number) {
    this.ring = ring;
    this.step = step;
    const box = polygon.bounds(ring);
    this.i0 = Math.floor(box.minX / step);
    this.j0 = Math.floor(box.minY / step);
    this.cols = Math.ceil(box.maxX / step) - this.i0 + 1;
    const rows = Math.ceil(box.maxY / step) - this.j0 + 1;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < this.cols; i++) {
        const x = (this.i0 + i + 0.5) * step;
        const y = (this.j0 + j + 0.5) * step;
        if (!polygon.contains(ring, x, y)) {
          continue;
        }
        const d = edgeDistance(ring, x, y);
        if (d < margin) {
          continue;
        }
        this.index.set(j * this.cols + i, this.x.length);
        this.x.push(x);
        this.y.push(y);
        this.depth.push(d);
      }
    }
  }

  get size(): number {
    return this.x.length;
  }

  /** The node nearest (x, y), within `reach` metres, or -1. */
  nearest(x: number, y: number, reach = this.step * 2): number {
    let best = -1;
    let bestD = reach;
    const ci = Math.floor(x / this.step) - this.i0;
    const cj = Math.floor(y / this.step) - this.j0;
    const r = Math.ceil(reach / this.step);
    for (let j = cj - r; j <= cj + r; j++) {
      for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || i >= this.cols) {
          continue;
        }
        const n = this.index.get(j * this.cols + i);
        if (n === undefined) {
          continue;
        }
        const d = Math.hypot((this.x[n] ?? 0) - x, (this.y[n] ?? 0) - y);
        if (d < bestD) {
          bestD = d;
          best = n;
        }
      }
    }
    return best;
  }

  /** The deepest node: as far from the outline as the park allows. */
  deepest(): number {
    let best = -1;
    let bestD = -1;
    for (let n = 0; n < this.size; n++) {
      if ((this.depth[n] ?? 0) > bestD) {
        bestD = this.depth[n] ?? 0;
        best = n;
      }
    }
    return best;
  }

  private neighbours(n: number, visit: (m: number, length: number) => void): void {
    const i = Math.floor((this.x[n] ?? 0) / this.step) - this.i0;
    const j = Math.floor((this.y[n] ?? 0) / this.step) - this.j0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if ((di === 0 && dj === 0) || i + di < 0 || i + di >= this.cols) {
          continue;
        }
        const m = this.index.get((j + dj) * this.cols + i + di);
        if (m !== undefined) {
          visit(m, this.step * (di !== 0 && dj !== 0 ? Math.SQRT2 : 1));
        }
      }
    }
  }

  /**
   * Cheapest route from `from` to the nearest node `goal` accepts, as node
   * indices from `from`; a step costs its length times 1 + `pull` / depth,
   * so the larger `pull`, the more it keeps to the middle. Also gives every
   * node's cost from `from` when `goal` accepts none.
   */
  route(
    from: number,
    goal: (n: number) => boolean,
    pull = 6,
  ): { nodes: number[]; cost: Float64Array } {
    const cost = new Float64Array(this.size).fill(Infinity);
    const back = new Int32Array(this.size).fill(-1);
    const heap = new MinHeap();
    cost[from] = 0;
    heap.push(from, 0);
    let found = -1;
    while (heap.size > 0) {
      const [n, c] = heap.pop();
      if (c > (cost[n] ?? Infinity)) {
        continue;
      }
      if (n !== from && goal(n)) {
        found = n;
        break;
      }
      this.neighbours(n, (m, length) => {
        const step = length * (1 + pull / Math.max(0.5, this.depth[m] ?? 0.5));
        const next = c + step;
        if (next < (cost[m] ?? Infinity)) {
          cost[m] = next;
          back[m] = n;
          heap.push(m, next);
        }
      });
    }
    const nodes: number[] = [];
    for (let n = found; n >= 0; n = back[n] ?? -1) {
      nodes.push(n);
      if (n === from) {
        break;
      }
    }
    return { nodes: nodes.reverse(), cost };
  }

  point(n: number): Vec2 {
    return [this.x[n] ?? 0, this.y[n] ?? 0];
  }
}

/** Binary heap of (node, cost), cheapest first. */
class MinHeap {
  private readonly nodes: number[] = [];
  private readonly costs: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, cost: number): void {
    this.nodes.push(node);
    this.costs.push(cost);
    let i = this.nodes.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((this.costs[parent] ?? 0) <= cost) {
        break;
      }
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): [number, number] {
    const top: [number, number] = [this.nodes[0] ?? -1, this.costs[0] ?? Infinity];
    const lastNode = this.nodes.pop() ?? -1;
    const lastCost = this.costs.pop() ?? Infinity;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.costs[0] = lastCost;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.nodes.length && (this.costs[l] ?? 0) < (this.costs[m] ?? 0)) {
          m = l;
        }
        if (r < this.nodes.length && (this.costs[r] ?? 0) < (this.costs[m] ?? 0)) {
          m = r;
        }
        if (m === i) {
          break;
        }
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const n = this.nodes[a] ?? 0;
    const c = this.costs[a] ?? 0;
    this.nodes[a] = this.nodes[b] ?? 0;
    this.costs[a] = this.costs[b] ?? 0;
    this.nodes[b] = n;
    this.costs[b] = c;
  }
}

/** Drops points that a straight line past them would miss by under `tolerance` (Douglas–Peucker). */
export function simplifyLine(line: readonly Vec2[], tolerance: number): Vec2[] {
  if (line.length < 3) {
    return [...line];
  }
  const keep = new Uint8Array(line.length);
  keep[0] = 1;
  keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop() ?? [0, 0];
    const pa = line[a] ?? [0, 0];
    const pb = line[b] ?? [0, 0];
    let worst = -1;
    let worstD = tolerance;
    for (let k = a + 1; k < b; k++) {
      const p = line[k] ?? [0, 0];
      const d = lineDistance([pa, pb], p[0], p[1]);
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return line.filter((_, k) => keep[k] === 1);
}

/**
 * A route's nodes as a smooth path that stays `clearance` inside the ring:
 * simplified, then rounded, backing off the rounding where it would cut a
 * corner of the park. `start` and `end` are put on as they are.
 */
export function shapePath(
  ring: Polygon,
  points: readonly Vec2[],
  clearance: number,
  head: readonly Vec2[] = [],
): Vec2[] {
  for (const tolerance of [2.5, 1.2, 0]) {
    const simple = simplifyLine(points, tolerance);
    for (const passes of [3, 1, 0]) {
      const line = smooth([...head, ...simple], passes);
      const fine = resample(line.slice(head.length > 0 ? head.length - 1 : 0), 1.5);
      if (fine.every(([x, y]) => within(ring, x, y, clearance))) {
        return resample(line, 2.5);
      }
    }
  }
  return resample([...head, ...points], 2.5);
}
