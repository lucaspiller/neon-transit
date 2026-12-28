import type { City } from './city.ts';

/** The nearest point on a street to a query point. */
export interface StreetHit {
  readonly edge: number;
  /** 0 at the edge's `from` node, 1 at its `to` node. */
  readonly t: number;
  /** The point on the centre line, metres. */
  readonly x: number;
  readonly y: number;
  readonly distance: number;
}

/** Grid cell size in metres: about one block, so a query looks at a few dozen edges. */
const CELL = 50;

/**
 * Street edges bucketed on a grid, for "which street is under the cursor"
 * and "which street is this agent on". Built once per city, in about 10 ms
 * for a 5 km city. Shared by the map, the 3D view and the tools, so all of
 * them snap to the same street.
 */
export class StreetIndex {
  private readonly city: Pick<City, 'nodes' | 'edges'>;
  private readonly cols: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;
  private readonly seen: Uint32Array;
  private stamp = 0;

  constructor(city: Pick<City, 'size' | 'nodes' | 'edges'>) {
    this.city = city;
    const cols = Math.max(1, Math.ceil(city.size / CELL));
    this.cols = cols;
    const { from, to } = city.edges;
    const { x, y } = city.nodes;
    const count = new Int32Array(cols * cols + 1);
    const cells: number[][] = [];
    for (let e = 0; e < from.length; e++) {
      const a = from[e] ?? 0;
      const b = to[e] ?? 0;
      const list = this.cellsOf(x[a] ?? 0, y[a] ?? 0, x[b] ?? 0, y[b] ?? 0);
      cells.push(list);
      for (const c of list) {
        count[c + 1] = (count[c + 1] ?? 0) + 1;
      }
    }
    for (let c = 0; c < cols * cols; c++) {
      count[c + 1] = (count[c + 1] ?? 0) + (count[c] ?? 0);
    }
    this.start = count;
    this.items = new Int32Array(count[cols * cols] ?? 0);
    const fill = count.slice(0, cols * cols);
    cells.forEach((list, e) => {
      for (const c of list) {
        this.items[fill[c] ?? 0] = e;
        fill[c] = (fill[c] ?? 0) + 1;
      }
    });
    this.seen = new Uint32Array(from.length);
  }

  /**
   * The street nearest (px, py) within `radius` metres, or undefined. With
   * `accept`, only edges it returns true for count.
   */
  nearest(
    px: number,
    py: number,
    radius: number,
    accept?: (edge: number) => boolean,
  ): StreetHit | undefined {
    const { from, to } = this.city.edges;
    const { x, y } = this.city.nodes;
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.seen.fill(0);
      this.stamp = 1;
    }
    const cols = this.cols;
    const c0 = this.clamp(Math.floor((px - radius) / CELL));
    const c1 = this.clamp(Math.floor((px + radius) / CELL));
    const r0 = this.clamp(Math.floor((py - radius) / CELL));
    const r1 = this.clamp(Math.floor((py + radius) / CELL));
    let best: StreetHit | undefined;
    let bestDistance = radius;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * cols + c;
        for (let i = this.start[cell] ?? 0; i < (this.start[cell + 1] ?? 0); i++) {
          const e = this.items[i] ?? 0;
          if (this.seen[e] === this.stamp) {
            continue;
          }
          this.seen[e] = this.stamp;
          if (accept !== undefined && !accept(e)) {
            continue;
          }
          const ax = x[from[e] ?? 0] ?? 0;
          const ay = y[from[e] ?? 0] ?? 0;
          const dx = (x[to[e] ?? 0] ?? 0) - ax;
          const dy = (y[to[e] ?? 0] ?? 0) - ay;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
          const hx = ax + dx * t;
          const hy = ay + dy * t;
          const distance = Math.hypot(px - hx, py - hy);
          if (distance <= bestDistance) {
            bestDistance = distance;
            best = { edge: e, t, x: hx, y: hy, distance };
          }
        }
      }
    }
    return best;
  }

  private clamp(cell: number): number {
    return Math.min(this.cols - 1, Math.max(0, cell));
  }

  /** Grid cells under a segment's bounding box: a few more than it touches, never fewer. */
  private cellsOf(ax: number, ay: number, bx: number, by: number): number[] {
    const out: number[] = [];
    const c0 = this.clamp(Math.floor(Math.min(ax, bx) / CELL));
    const c1 = this.clamp(Math.floor(Math.max(ax, bx) / CELL));
    const r0 = this.clamp(Math.floor(Math.min(ay, by) / CELL));
    const r1 = this.clamp(Math.floor(Math.max(ay, by) / CELL));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        out.push(r * this.cols + c);
      }
    }
    return out;
  }
}

/**
 * Which kerb of street `edge` a point is on, as a stop's side: 1 right of
 * the edge's from → to (traffic on directed edge 2e drives there, on the
 * right), -1 left (directed edge 2e+1). A point on the centre line counts
 * as left. A third value, 0, is kept for a median stop on an avenue (not
 * built). The tools and the sim share this, so the ghost pole and the stop
 * agree.
 */
export function stopSide(
  city: Pick<City, 'nodes' | 'edges'>,
  edge: number,
  x: number,
  y: number,
): 1 | -1 {
  const a = city.edges.from[edge] ?? 0;
  const b = city.edges.to[edge] ?? 0;
  const ax = city.nodes.x[a] ?? 0;
  const ay = city.nodes.y[a] ?? 0;
  const cross = ((city.nodes.x[b] ?? 0) - ax) * (y - ay) - ((city.nodes.y[b] ?? 0) - ay) * (x - ax);
  // y points north, so a positive cross product is to the left.
  return cross >= 0 ? -1 : 1;
}

/** The directed edge whose kerb a stop on `edge` at `side` stands by: the way buses calling there drive. */
export function stopDirected(edge: number, side: 1 | -1): number {
  return side === 1 ? 2 * edge : 2 * edge + 1;
}

/** Metres before the end of an edge over which a bus moves from its entry lane to its exit lane. */
export const LANE_CHANGE = 30;

/**
 * Metres right of the centre line a bus drives `along` metres into an edge
 * of `length`, given its offsets entering and leaving it (a line's `lanes`):
 * the entry lane, then a straight move to the exit lane over the last
 * LANE_CHANGE metres (or the whole edge when it's shorter). The sim draws
 * buses with this and the 3D route band uses it, so they line up.
 */
export function laneAt(enter: number, leave: number, along: number, length: number): number {
  const change = Math.min(LANE_CHANGE, length);
  const share = change > 0 ? (along - (length - change)) / change : 1;
  return enter + (leave - enter) * Math.min(Math.max(share, 0), 1);
}
