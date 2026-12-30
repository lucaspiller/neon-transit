import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import { projectToSegment, segmentIntersection } from './geometry.ts';

/**
 * The street graph while it's being generated: nodes and edges that can be
 * added, split and removed, with a spatial hash for the local queries growth
 * needs. Kept planar except for bridges, which cross water only.
 */
export class Graph {
  readonly x: number[] = [];
  readonly y: number[] = [];
  /** Edge ids at each node, dead ones included until compacted. */
  readonly adj: number[][] = [];
  readonly a: number[] = [];
  readonly b: number[] = [];
  readonly kind: number[] = [];
  readonly flags: number[] = [];
  readonly alive: boolean[] = [];
  private readonly cell: number;
  private readonly cols: number;
  private readonly nodeCells: number[][];
  private readonly edgeCells: number[][];
  private stamp = 0;
  private readonly seen: number[] = [];

  readonly size: number;

  constructor(size: number, cell = 40) {
    this.size = size;
    this.cell = cell;
    this.cols = Math.ceil(size / cell) + 2;
    this.nodeCells = Array.from({ length: this.cols * this.cols }, () => []);
    this.edgeCells = Array.from({ length: this.cols * this.cols }, () => []);
  }

  get nodeCount(): number {
    return this.x.length;
  }

  get edgeCount(): number {
    return this.a.length;
  }

  private cellIndex(x: number, y: number): number {
    const i = Math.min(Math.max(Math.floor(x / this.cell) + 1, 0), this.cols - 1);
    const j = Math.min(Math.max(Math.floor(y / this.cell) + 1, 0), this.cols - 1);
    return j * this.cols + i;
  }

  addNode(x: number, y: number): number {
    const id = this.x.length;
    this.x.push(x);
    this.y.push(y);
    this.adj.push([]);
    this.nodeCells[this.cellIndex(x, y)]?.push(id);
    return id;
  }

  addEdge(a: number, b: number, kind: number, flags = 0): number {
    const id = this.a.length;
    this.a.push(a);
    this.b.push(b);
    this.kind.push(kind);
    this.flags.push(flags);
    this.alive.push(true);
    this.adj[a]?.push(id);
    this.adj[b]?.push(id);
    this.forEdgeCells(id, (c) => this.edgeCells[c]?.push(id));
    return id;
  }

  removeEdge(e: number): void {
    if (this.alive[e] !== true) {
      return;
    }
    this.alive[e] = false;
    for (const n of [this.a[e] ?? 0, this.b[e] ?? 0]) {
      const list = this.adj[n];
      if (list !== undefined) {
        const k = list.indexOf(e);
        if (k >= 0) {
          list.splice(k, 1);
        }
      }
    }
    // Edge cells keep the id; queries skip dead edges.
  }

  degree(n: number): number {
    return this.adj[n]?.length ?? 0;
  }

  other(e: number, n: number): number {
    return this.a[e] === n ? (this.b[e] ?? 0) : (this.a[e] ?? 0);
  }

  edgeBetween(n: number, m: number): number {
    for (const e of this.adj[n] ?? []) {
      if (this.other(e, n) === m) {
        return e;
      }
    }
    return -1;
  }

  length(e: number): number {
    const a = this.a[e] ?? 0;
    const b = this.b[e] ?? 0;
    return Math.hypot((this.x[b] ?? 0) - (this.x[a] ?? 0), (this.y[b] ?? 0) - (this.y[a] ?? 0));
  }

  /** Splits edge e at a point on it; returns the new node. */
  splitEdge(e: number, x: number, y: number): number {
    const a = this.a[e] ?? 0;
    const b = this.b[e] ?? 0;
    const kind = this.kind[e] ?? 0;
    const flags = this.flags[e] ?? 0;
    this.removeEdge(e);
    const n = this.addNode(x, y);
    this.addEdge(a, n, kind, flags);
    this.addEdge(n, b, kind, flags);
    return n;
  }

  /** Moves a node (used by cleanup); re-indexes its edges. */
  moveNode(n: number, x: number, y: number): void {
    this.x[n] = x;
    this.y[n] = y;
    this.nodeCells[this.cellIndex(x, y)]?.push(n);
    for (const e of this.adj[n] ?? []) {
      this.forEdgeCells(e, (c) => this.edgeCells[c]?.push(e));
    }
  }

  private forEdgeCells(e: number, visit: (cell: number) => void): void {
    const a = this.a[e] ?? 0;
    const b = this.b[e] ?? 0;
    const x0 = Math.min(this.x[a] ?? 0, this.x[b] ?? 0);
    const x1 = Math.max(this.x[a] ?? 0, this.x[b] ?? 0);
    const y0 = Math.min(this.y[a] ?? 0, this.y[b] ?? 0);
    const y1 = Math.max(this.y[a] ?? 0, this.y[b] ?? 0);
    const i0 = Math.max(Math.floor(x0 / this.cell) + 1, 0);
    const i1 = Math.min(Math.floor(x1 / this.cell) + 1, this.cols - 1);
    const j0 = Math.max(Math.floor(y0 / this.cell) + 1, 0);
    const j1 = Math.min(Math.floor(y1 / this.cell) + 1, this.cols - 1);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        visit(j * this.cols + i);
      }
    }
  }

  /** Calls visit once for each live edge whose cells touch the box. */
  edgesNear(x0: number, y0: number, x1: number, y1: number, visit: (e: number) => void): void {
    this.stamp++;
    const i0 = Math.max(Math.floor(Math.min(x0, x1) / this.cell) + 1, 0);
    const i1 = Math.min(Math.floor(Math.max(x0, x1) / this.cell) + 1, this.cols - 1);
    const j0 = Math.max(Math.floor(Math.min(y0, y1) / this.cell) + 1, 0);
    const j1 = Math.min(Math.floor(Math.max(y0, y1) / this.cell) + 1, this.cols - 1);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (const e of this.edgeCells[j * this.cols + i] ?? []) {
          if (this.alive[e] !== true || this.seen[e] === this.stamp) {
            continue;
          }
          this.seen[e] = this.stamp;
          visit(e);
        }
      }
    }
  }

  /** Nearest node with at least one edge within radius r, or -1. */
  nearestNode(x: number, y: number, r: number, skip?: (n: number) => boolean): number {
    let best = -1;
    let bestD = r * r;
    const i0 = Math.max(Math.floor((x - r) / this.cell) + 1, 0);
    const i1 = Math.min(Math.floor((x + r) / this.cell) + 1, this.cols - 1);
    const j0 = Math.max(Math.floor((y - r) / this.cell) + 1, 0);
    const j1 = Math.min(Math.floor((y + r) / this.cell) + 1, this.cols - 1);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (const n of this.nodeCells[j * this.cols + i] ?? []) {
          if (this.degree(n) === 0 || skip?.(n) === true) {
            continue;
          }
          const d = ((this.x[n] ?? 0) - x) ** 2 + ((this.y[n] ?? 0) - y) ** 2;
          if (d < bestD) {
            bestD = d;
            best = n;
          }
        }
      }
    }
    return best;
  }

  /** Nearest point on a live edge within radius r. */
  nearestEdge(
    x: number,
    y: number,
    r: number,
    skip?: (e: number) => boolean,
  ): { edge: number; x: number; y: number; t: number; d: number } | undefined {
    let found: { edge: number; x: number; y: number; t: number; d: number } | undefined;
    let bestD = r * r;
    this.edgesNear(x - r, y - r, x + r, y + r, (e) => {
      if (skip?.(e) === true) {
        return;
      }
      const a = this.a[e] ?? 0;
      const b = this.b[e] ?? 0;
      const p = projectToSegment(
        x,
        y,
        this.x[a] ?? 0,
        this.y[a] ?? 0,
        this.x[b] ?? 0,
        this.y[b] ?? 0,
      );
      if (p.d2 < bestD) {
        bestD = p.d2;
        found = { edge: e, x: p.x, y: p.y, t: p.t, d: Math.sqrt(p.d2) };
      }
    });
    return found;
  }

  /**
   * The first live edge crossed by segment (ax, ay)-(bx, by), ignoring edges
   * at node `from` (and `to` when given): parameter t along the segment.
   */
  firstCrossing(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    from: number,
    to = -1,
    skip?: (e: number) => boolean,
  ): { edge: number; t: number; u: number } | undefined {
    let found: { edge: number; t: number; u: number } | undefined;
    this.edgesNear(ax, ay, bx, by, (e) => {
      const a = this.a[e] ?? 0;
      const b = this.b[e] ?? 0;
      if (skip?.(e) === true) {
        return;
      }
      // An end of the other edge lying on this segment is a hit too: it
      // catches edges that run along each other, which never intersect.
      for (const v of [a, b]) {
        if (v === from || v === to) {
          continue;
        }
        const t = onSegment(ax, ay, bx, by, this.x[v] ?? 0, this.y[v] ?? 0);
        if (t !== undefined && (found === undefined || t < found.t)) {
          found = { edge: e, t, u: v === a ? 0 : 1 };
        }
      }
      if (a === from || b === from || a === to || b === to) {
        return;
      }
      const hit = segmentIntersection(
        ax,
        ay,
        bx,
        by,
        this.x[a] ?? 0,
        this.y[a] ?? 0,
        this.x[b] ?? 0,
        this.y[b] ?? 0,
      );
      if (hit !== undefined && (found === undefined || hit.t < found.t)) {
        found = { edge: e, t: hit.t, u: hit.u };
      }
    });
    return found;
  }

  /** Smallest angle in radians between direction (dx, dy) and edges at node n. */
  minAngleAt(n: number, dx: number, dy: number, skipEdge = -1): number {
    let best = Math.PI;
    const len = Math.hypot(dx, dy) || 1;
    for (const e of this.adj[n] ?? []) {
      if (e === skipEdge) {
        continue;
      }
      const m = this.other(e, n);
      const ex = (this.x[m] ?? 0) - (this.x[n] ?? 0);
      const ey = (this.y[m] ?? 0) - (this.y[n] ?? 0);
      const el = Math.hypot(ex, ey) || 1;
      const cos = Math.min(Math.max((dx * ex + dy * ey) / (len * el), -1), 1);
      best = Math.min(best, PortableMath.acos(cos));
    }
    return best;
  }
}

/** Where (px, py) lies on the open segment a-b (as t in 0..1), within 5 cm; else undefined. */
function onSegment(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): number | undefined {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) {
    return undefined;
  }
  const t = ((px - ax) * dx + (py - ay) * dy) / len2;
  if (t <= 1e-6 || t >= 1 - 1e-6) {
    return undefined;
  }
  return Math.hypot(ax + dx * t - px, ay + dy * t - py) <= 0.05 ? t : undefined;
}
