import type { City, RngState } from '@neon-transit/core';
import { streetWidth, StreetKind, fromRoadLab, nextRange } from '@neon-transit/core';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import type { Face } from './blocks.ts';
import type { Fields } from './fields.ts';
import { MAX_BUILD_SLOPE } from './fields.ts';
import type { Ring } from './geometry.ts';
import {
  centroid,
  clipHalfPlane,
  convexOverlap,
  projectToSegment,
  ringBounds,
  signedArea,
} from './geometry.ts';

/**
 * Lots: convex plots cut along each street side of a block, front on the
 * back of the pavement, depth into the block. Each candidate is clipped
 * against Road Lab's pavements (streets, bends, transitions and junctions,
 * split into convex pieces) and against lots already placed, keeping the
 * side its front is on, so no lot overlaps a road or another lot. Major
 * streets are cut first and get the corners.
 */

export interface LotDraft {
  ring: Ring;
  block: number;
  frontEdge: number;
}

const MIN_AREA = 60;
const MIN_WIDTH = 5;
/** How far a lot may sit from the pavement of the street it fronts. */
const FRONT_REACH = 1;

/** A convex piece of a Road Lab pavement and what it belongs to. */
export interface PavementPiece {
  readonly ring: Ring;
  /** The road (street edge) whose strip it is, or -1. */
  readonly road: number;
  /** The node whose junction, bend or transition it is, or -1. */
  readonly node: number;
}

/** Convex obstacles in a bucket grid. */
class Obstacles {
  private readonly cell = 40;
  private readonly cols: number;
  private readonly cells: number[][];
  readonly rings: Ring[] = [];
  /** The pavement piece behind each ring; undefined for lots. */
  readonly pieces: (PavementPiece | undefined)[] = [];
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

  add(ring: Ring, piece?: PavementPiece): void {
    const id = this.rings.length;
    const b = ringBounds(ring);
    this.rings.push(ring);
    this.pieces.push(piece);
    this.bounds.push(b);
    const [i0 = 0, i1 = 0, j0 = 0, j1 = 0] = this.range(b);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        this.cells[j * this.cols + i]?.push(id);
      }
    }
  }

  /** Visits the obstacles whose bounds come within `slack` of the ring's. */
  near(ring: Ring, visit: (id: number) => void, slack = 0): void {
    this.stamp++;
    const r = ringBounds(ring);
    const b = {
      minX: r.minX - slack,
      minY: r.minY - slack,
      maxX: r.maxX + slack,
      maxY: r.maxY + slack,
    };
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

/** Half the street's full width: centre line to the back of the pavement. */
function halfWidth(edges: City['edges'], e: number): number {
  return streetWidth(edges.kind[e] ?? 0, edges.flags[e] ?? 0) / 2;
}

/** Twice the signed area of triangle abc in `ring`'s vertices; positive when CCW. */
function turn(ring: Ring, a: number, b: number, c: number): number {
  const ax = ring[a * 2] ?? 0;
  const ay = ring[a * 2 + 1] ?? 0;
  return (
    ((ring[b * 2] ?? 0) - ax) * ((ring[c * 2 + 1] ?? 0) - ay) -
    ((ring[b * 2 + 1] ?? 0) - ay) * ((ring[c * 2] ?? 0) - ax)
  );
}

/**
 * Drops repeated vertices and vertices within 1 cm of the line through their neighbours, one at a
 * time, each judged against the vertices kept so far. Dropping one changes only the judgement of
 * its two neighbours, so the scan goes on from the one before it (from the start when it was the
 * last, whose next is the first) instead of from the start each time.
 */
function trim(ring: Ring): Ring {
  if (ring.length < 6) {
    return ring;
  }
  const out = ring.slice();
  for (let from = 0; out.length >= 6;) {
    const n = out.length / 2;
    let dropped = -1;
    for (let i = from; i < n; i++) {
      const h = (i - 1 + n) % n;
      const j = (i + 1) % n;
      const chord = Math.hypot(
        (out[j * 2] ?? 0) - (out[h * 2] ?? 0),
        (out[j * 2 + 1] ?? 0) - (out[h * 2 + 1] ?? 0),
      );
      const near = Math.hypot(
        (out[i * 2] ?? 0) - (out[h * 2] ?? 0),
        (out[i * 2 + 1] ?? 0) - (out[h * 2 + 1] ?? 0),
      );
      if (near < 0.01 || (chord > 0.01 && Math.abs(turn(out, h, i, j)) / chord < 0.01)) {
        dropped = i;
        break;
      }
    }
    if (dropped < 0) {
      break;
    }
    out.splice(dropped * 2, 2);
    from = dropped === n - 1 ? 0 : Math.max(0, dropped - 1);
  }
  return out;
}

/** True when the index loop `loop` of `ring`'s vertices turns left (or goes straight) at every vertex. */
function convexLoop(ring: Ring, loop: readonly number[]): boolean {
  const n = loop.length;
  for (let k = 0; k < n; k++) {
    if (turn(ring, loop[(k - 1 + n) % n] ?? 0, loop[k] ?? 0, loop[(k + 1) % n] ?? 0) < -1e-6) {
      return false;
    }
  }
  return true;
}

function strictlyInside(ring: Ring, v: number, a: number, b: number, c: number): boolean {
  return turn(ring, a, b, v) > 1e-9 && turn(ring, b, c, v) > 1e-9 && turn(ring, c, a, v) > 1e-9;
}

/** Ear clipping: triangles of a simple CCW ring, as vertex index triples, plus any loop it got stuck on. */
function triangulate(ring: Ring): { triangles: number[][]; rest: number[] } {
  const loop = Array.from({ length: ring.length / 2 }, (_, i) => i);
  const triangles: number[][] = [];
  let k = 0;
  let misses = 0;
  while (loop.length > 3 && misses < loop.length) {
    const m = loop.length;
    k %= m;
    const a = loop[(k - 1 + m) % m] ?? 0;
    const b = loop[k] ?? 0;
    const c = loop[(k + 1) % m] ?? 0;
    const ear =
      turn(ring, a, b, c) > 1e-9 &&
      loop.every((v) => v === a || v === b || v === c || !strictlyInside(ring, v, a, b, c));
    if (ear) {
      triangles.push([a, b, c]);
      loop.splice(k, 1);
      misses = 0;
    } else {
      k++;
      misses++;
    }
  }
  if (loop.length === 3) {
    triangles.push(loop);
    return { triangles, rest: [] };
  }
  return { triangles, rest: loop };
}

/** Points of `ring` at `indices`, as a ring. */
function pick(ring: Ring, indices: readonly number[]): Ring {
  return indices.flatMap((i) => [ring[i * 2] ?? 0, ring[i * 2 + 1] ?? 0]);
}

/** Convex hull of a ring's points, CCW (monotone chain). */
function hull(ring: Ring): Ring {
  const points = Array.from({ length: ring.length / 2 }, (_, i) => i).sort(
    (p, q) =>
      (ring[p * 2] ?? 0) - (ring[q * 2] ?? 0) || (ring[p * 2 + 1] ?? 0) - (ring[q * 2 + 1] ?? 0),
  );
  const chain = (list: number[]): number[] => {
    const out: number[] = [];
    for (const p of list) {
      while (
        out.length >= 2 &&
        turn(ring, out[out.length - 2] ?? 0, out[out.length - 1] ?? 0, p) <= 0
      ) {
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return pick(ring, [...chain(points), ...chain(points.toReversed())]);
}

/**
 * A simple polygon as convex pieces: ear clipping, then neighbouring
 * triangles merged while the union stays convex (Hertel–Mehlhorn). A ring
 * that won't clip (it crosses itself) gives its convex hull for what's left.
 */
export function convexPieces(input: Ring): Ring[] {
  let ring = trim(input);
  if (ring.length < 6) {
    return [];
  }
  if (signedArea(ring) < 0) {
    ring = pick(
      ring,
      Array.from({ length: ring.length / 2 }, (_, i) => ring.length / 2 - 1 - i),
    );
  }
  const n = ring.length / 2;
  const all = Array.from({ length: n }, (_, i) => i);
  if (convexLoop(ring, all)) {
    return [ring];
  }
  const { triangles, rest } = triangulate(ring);
  const pieces = triangles;
  const owner = new Map<number, number>();
  const own = (p: number): void => {
    const loop = pieces[p] ?? [];
    loop.forEach((a, k) => owner.set(a * n + (loop[(k + 1) % loop.length] ?? 0), p));
  };
  pieces.forEach((_, p) => {
    own(p);
  });
  for (let merged = true; merged;) {
    merged = false;
    for (let p = 0; p < pieces.length; p++) {
      const loop = pieces[p] ?? [];
      for (let k = 0; k < loop.length && !merged; k++) {
        const a = loop[k] ?? 0;
        const b = loop[(k + 1) % loop.length] ?? 0;
        const q = owner.get(b * n + a);
        if (q === undefined || q === p) {
          continue;
        }
        const other = pieces[q] ?? [];
        const at = other.indexOf(b);
        // p from b round to a, then q's vertices strictly between a and b.
        const fromB = [...loop.slice(k + 1), ...loop.slice(0, k + 1)];
        const between = [...other.slice(at + 1), ...other.slice(0, at)].slice(1);
        const union = [...fromB, ...between];
        if (convexLoop(ring, union)) {
          pieces[p] = union;
          pieces[q] = [];
          owner.delete(a * n + b);
          owner.delete(b * n + a);
          own(p);
          merged = true;
        }
      }
    }
  }
  const out = pieces.filter((loop) => loop.length >= 3).map((loop) => pick(ring, loop));
  if (rest.length >= 3) {
    out.push(hull(pick(ring, rest)));
  }
  return out;
}

/** Road Lab's pavements (streets, bends, transitions and junctions) as convex pieces in city coordinates. */
export function pavementPieces(roads: Layout): PavementPiece[] {
  const city = (pavement: readonly { x: number; y: number }[]): Ring =>
    pavement.flatMap((p) => {
      const q = fromRoadLab(p);
      return [q.x, q.y];
    });
  return [
    ...roads.streets.flatMap((street, road) =>
      convexPieces(city(street.pavement)).map((ring) => ({ ring, road, node: -1 })),
    ),
    ...[...roads.bends, ...roads.transitions, ...roads.junctions].flatMap(({ node, pavement }) =>
      convexPieces(city(pavement)).map((ring) => ({ ring, road: -1, node })),
    ),
  ];
}

/** Shortest distance between two rings that don't overlap. */
function ringGap(p: Ring, q: Ring): number {
  let d2 = Infinity;
  const one = (a: Ring, b: Ring): void => {
    const n = b.length / 2;
    for (let k = 0; k < a.length; k += 2) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const hit = projectToSegment(
          a[k] ?? 0,
          a[k + 1] ?? 0,
          b[i * 2] ?? 0,
          b[i * 2 + 1] ?? 0,
          b[j * 2] ?? 0,
          b[j * 2 + 1] ?? 0,
        );
        d2 = Math.min(d2, hit.d2);
      }
    }
  };
  one(p, q);
  one(q, p);
  return Math.sqrt(d2);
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
 * Cuts lots for the blocks in `built` (face indices), clear of `pavements`
 * (convex pieces, see pavementPieces). Returns them in a fixed order: by
 * street kind, then edge, then position.
 */
export function cutLots(
  rng: RngState,
  city: Pick<City, 'nodes' | 'edges' | 'size'>,
  pavements: readonly PavementPiece[],
  faces: readonly Face[],
  built: readonly number[],
  f: Fields,
  options: LotOptions,
): LotDraft[] {
  const { nodes, edges } = city;
  const obstacles = new Obstacles(city.size);
  for (const piece of pavements) {
    obstacles.add(piece.ring, piece);
  }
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
    const w = halfWidth(edges, e);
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
      // The front starts past the centre line and the road's pavement cuts
      // it back, so it lands on the pavement wherever a bend or junction
      // moved the road off the straight line.
      const f0x = ax + ux * s0 - nx * w;
      const f0y = ay + uy * s0 - ny * w;
      const f1x = ax + ux * s1 - nx * w;
      const f1y = ay + uy * s1 - ny * w;
      const back = 2 * w + depth;
      let ring: Ring | undefined = [
        f0x,
        f0y,
        f1x,
        f1y,
        f1x + nx * back,
        f1y + ny * back,
        f0x + nx * back,
        f0y + ny * back,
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
      if (!onBuildableLand(ring, f) || !fronts(obstacles, ring, e, a, b)) {
        continue;
      }
      obstacles.add(ring);
      lots.push({ ring, block, frontEdge: e });
    }
  }
  return lots;
}

/**
 * True when the lot comes up to the pavement of edge `e` (from node `a` to
 * `b`): its strip, or what Road Lab built at either end. A lot cut along
 * the straight line near a wide bend can end up behind other lots instead.
 */
function fronts(obstacles: Obstacles, ring: Ring, e: number, a: number, b: number): boolean {
  let found = false;
  obstacles.near(
    ring,
    (id) => {
      const piece = obstacles.pieces[id];
      if (
        !found &&
        piece !== undefined &&
        (piece.road === e || piece.node === a || piece.node === b) &&
        ringGap(ring, piece.ring) <= FRONT_REACH
      ) {
        found = true;
      }
    },
    FRONT_REACH,
  );
  return found;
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
