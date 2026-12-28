import type { City } from '@neon-transit/core';
import { STREET_WIDTH, StreetKind } from '@neon-transit/core';
import type { Face } from './blocks.ts';
import type { Fields } from './fields.ts';
import { MAX_BUILD_SLOPE } from './fields.ts';
import type { Ring } from './geometry.ts';
import { centroid, clipHalfPlane, convexOverlap, ringBounds, signedArea } from './geometry.ts';
import type { RngState } from '@neon-transit/core';
import { nextRange } from '@neon-transit/core';

/**
 * Lots: convex plots cut along each street side of a block, front on the
 * street at its half width, depth into the block. Each candidate is clipped
 * against the streets (as convex strips and junction caps) and against lots
 * already placed, keeping the side its front is on, so no lot overlaps a
 * street or another lot. Major streets are cut first and get the corners.
 */

export interface LotDraft {
  ring: Ring;
  block: number;
  frontEdge: number;
}

const MIN_AREA = 60;
const MIN_WIDTH = 5;
/** Gap kept between a lot and the street's edge. */
const KERB = 0.4;

/** Convex obstacles in a bucket grid. */
class Obstacles {
  private readonly cell = 40;
  private readonly cols: number;
  private readonly cells: number[][];
  readonly rings: Ring[] = [];
  private readonly bounds: { minX: number; minY: number; maxX: number; maxY: number }[] = [];
  private stamp = 0;
  private readonly seen: number[] = [];

  constructor(size: number) {
    this.cols = Math.ceil(size / this.cell) + 2;
    this.cells = Array.from({ length: this.cols * this.cols }, () => []);
  }

  private range(b: { minX: number; minY: number; maxX: number; maxY: number }): number[] {
    const c = (v: number): number =>
      Math.min(Math.max(Math.floor(v / this.cell) + 1, 0), this.cols - 1);
    return [c(b.minX), c(b.maxX), c(b.minY), c(b.maxY)];
  }

  add(ring: Ring): void {
    const id = this.rings.length;
    const b = ringBounds(ring);
    this.rings.push(ring);
    this.bounds.push(b);
    const [i0 = 0, i1 = 0, j0 = 0, j1 = 0] = this.range(b);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        this.cells[j * this.cols + i]?.push(id);
      }
    }
  }

  near(ring: Ring, visit: (id: number) => void): void {
    this.stamp++;
    const b = ringBounds(ring);
    const [i0 = 0, i1 = 0, j0 = 0, j1 = 0] = this.range(b);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (const id of this.cells[j * this.cols + i] ?? []) {
          if (this.seen[id] === this.stamp) {
            continue;
          }
          this.seen[id] = this.stamp;
          const o = this.bounds[id];
          if (
            o !== undefined &&
            o.maxX > b.minX &&
            o.minX < b.maxX &&
            o.maxY > b.minY &&
            o.minY < b.maxY
          ) {
            visit(id);
          }
        }
      }
    }
  }
}

function halfWidth(edges: City['edges'], e: number): number {
  return STREET_WIDTH[(edges.kind[e] ?? 0) as StreetKind] / 2;
}

/** The streets as convex obstacles: a strip per edge and an octagon cap per node. */
function streetObstacles(nodes: City['nodes'], edges: City['edges'], size: number): Obstacles {
  const obs = new Obstacles(size);
  const cap = new Float64Array(nodes.x.length);
  for (let e = 0; e < edges.from.length; e++) {
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    const w = halfWidth(edges, e) + KERB;
    cap[a] = Math.max(cap[a] ?? 0, w);
    cap[b] = Math.max(cap[b] ?? 0, w);
    const ax = nodes.x[a] ?? 0;
    const ay = nodes.y[a] ?? 0;
    const bx = nodes.x[b] ?? 0;
    const by = nodes.y[b] ?? 0;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = (-(by - ay) / len) * w;
    const ny = ((bx - ax) / len) * w;
    obs.add([ax - nx, ay - ny, bx - nx, by - ny, bx + nx, by + ny, ax + nx, ay + ny]);
  }
  const r = 1 / Math.cos(Math.PI / 8);
  for (let n = 0; n < nodes.x.length; n++) {
    const w = (cap[n] ?? 0) * r;
    if (w === 0) {
      continue;
    }
    const ring: Ring = [];
    for (let k = 0; k < 8; k++) {
      const a = ((k + 0.5) / 8) * Math.PI * 2;
      ring.push((nodes.x[n] ?? 0) + Math.cos(a) * w, (nodes.y[n] ?? 0) + Math.sin(a) * w);
    }
    obs.add(ring);
  }
  return obs;
}

/** Cuts `ring` so it no longer overlaps convex `other`, keeping the anchor's side. */
function cutAway(ring: Ring, other: Ring, ax: number, ay: number): Ring | undefined {
  let best: Ring | undefined;
  let bestArea = 0;
  const n = other.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = other[i * 2] ?? 0;
    const y0 = other[i * 2 + 1] ?? 0;
    const dx = (other[j * 2] ?? 0) - x0;
    const dy = (other[j * 2 + 1] ?? 0) - y0;
    // Outside of a CCW edge is its right; clipHalfPlane keeps the left of
    // the reversed direction.
    if (dx * (ay - y0) - dy * (ax - x0) > 0) {
      continue; // anchor is inside this edge's half-plane
    }
    const cut = clipHalfPlane(ring, x0, y0, -dx, -dy);
    const area = cut.length >= 6 ? signedArea(cut) : 0;
    if (area > bestArea) {
      bestArea = area;
      best = cut;
    }
  }
  return best;
}

function width(ring: Ring): number {
  let longest = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    longest = Math.max(
      longest,
      Math.hypot(
        (ring[j * 2] ?? 0) - (ring[i * 2] ?? 0),
        (ring[j * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0),
      ),
    );
  }
  return longest === 0 ? 0 : signedArea(ring) / longest;
}

/** Drops near-duplicate vertices left by clipping. */
function tidy(ring: Ring): Ring {
  const out: Ring = [];
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2] ?? 0;
    const y = ring[i * 2 + 1] ?? 0;
    const m = out.length;
    if (m >= 2 && Math.hypot(x - (out[m - 2] ?? 0), y - (out[m - 1] ?? 0)) < 0.05) {
      continue;
    }
    out.push(x, y);
  }
  if (
    out.length >= 4 &&
    Math.hypot(
      (out[0] ?? 0) - (out[out.length - 2] ?? 0),
      (out[1] ?? 0) - (out[out.length - 1] ?? 0),
    ) < 0.05
  ) {
    out.splice(-2, 2);
  }
  return out;
}

export interface LotOptions {
  /** Frontage and depth for a lot at this point of this block, in metres. */
  readonly shape: (x: number, y: number, block: number) => { frontage: number; depth: number };
}

/**
 * Cuts lots for the blocks in `built` (face indices). Returns them in a
 * fixed order: by street kind, then edge, then position.
 */
export function cutLots(
  rng: RngState,
  city: Pick<City, 'nodes' | 'edges' | 'size'>,
  faces: readonly Face[],
  built: readonly number[],
  f: Fields,
  options: LotOptions,
): LotDraft[] {
  const { nodes, edges } = city;
  const obstacles = streetObstacles(nodes, edges, city.size);
  const sides: { h: number; block: number }[] = [];
  for (const b of built) {
    for (const h of faces[b]?.halfEdges ?? []) {
      sides.push({ h, block: b });
    }
  }
  sides.sort((p, q) => (edges.kind[q.h >> 1] ?? 0) - (edges.kind[p.h >> 1] ?? 0) || p.h - q.h);

  const lots: LotDraft[] = [];
  for (const { h, block } of sides) {
    const e = h >> 1;
    const forward = (h & 1) === 0;
    const a = (forward ? edges.from[e] : edges.to[e]) ?? 0;
    const b = (forward ? edges.to[e] : edges.from[e]) ?? 0;
    const ax = nodes.x[a] ?? 0;
    const ay = nodes.y[a] ?? 0;
    const bx = nodes.x[b] ?? 0;
    const by = nodes.y[b] ?? 0;
    const len = Math.hypot(bx - ax, by - ay);
    if (len < MIN_WIDTH * 2) {
      continue;
    }
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    // The block is on the left of the half-edge.
    const nx = -uy;
    const ny = ux;
    const w = halfWidth(edges, e) + KERB;
    const mid = options.shape(ax + (bx - ax) / 2, ay + (by - ay) / 2, block);
    const count = Math.max(1, Math.round(len / mid.frontage));
    // Uneven cuts so a street isn't a row of equal plots.
    const cuts = [0];
    for (let k = 1; k < count; k++) {
      cuts.push(((k + nextRange(rng, -0.25, 0.25)) / count) * len);
    }
    cuts.push(len);
    for (let k = 0; k < count; k++) {
      const s0 = cuts[k] ?? 0;
      const s1 = cuts[k + 1] ?? 0;
      const sm = (s0 + s1) / 2;
      const px = ax + ux * sm;
      const py = ay + uy * sm;
      const depth = options.shape(px, py, block).depth * nextRange(rng, 0.85, 1.15);
      const f0x = ax + ux * s0 + nx * w;
      const f0y = ay + uy * s0 + ny * w;
      const f1x = ax + ux * s1 + nx * w;
      const f1y = ay + uy * s1 + ny * w;
      let ring: Ring | undefined = [
        f0x,
        f0y,
        f1x,
        f1y,
        f1x + nx * depth,
        f1y + ny * depth,
        f0x + nx * depth,
        f0y + ny * depth,
      ];
      const anchorX = px + nx * (w + 0.6);
      const anchorY = py + ny * (w + 0.6);
      const near: number[] = [];
      obstacles.near(ring, (id) => near.push(id));
      for (const id of near) {
        const other = obstacles.rings[id] ?? [];
        if (ring !== undefined && convexOverlap(ring, other, 0.01)) {
          ring = cutAway(ring, other, anchorX, anchorY);
        }
      }
      if (ring === undefined) {
        continue;
      }
      ring = tidy(ring);
      if (ring.length < 6 || signedArea(ring) < MIN_AREA || width(ring) < MIN_WIDTH) {
        continue;
      }
      if (!onBuildableLand(ring, f)) {
        continue;
      }
      obstacles.add(ring);
      lots.push({ ring, block, frontEdge: e });
    }
  }
  return lots;
}

function onBuildableLand(ring: Ring, f: Fields): boolean {
  for (let k = 0; k < ring.length; k += 2) {
    if (f.water(ring[k] ?? 0, ring[k + 1] ?? 0)) {
      return false;
    }
  }
  const c = centroid(ring);
  return !f.water(c.x, c.y) && f.slope(c.x, c.y) <= MAX_BUILD_SLOPE * 1.5;
}

/** Kind of street to treat as "on a main road" for frontage. */
export const MAIN_FRONT = StreetKind.avenue;
