/**
 * Roof helpers for the building generators: the tone of a flat roof, solar
 * arrays that keep clear of the parapet and the plant, and banks of
 * condensers. From play height a roof is most of what a building shows, so
 * these are what tell 2 neighbours apart from above.
 */
import { acUnit } from './components.ts';
import type { AssetBuild } from './kit/build.ts';
import { AssetBuilder, place } from './kit/build.ts';
import { LOW_CONTRAST, shows } from './kit/detail.ts';
import type { Paint, Vec3 } from './kit/mesh.ts';
import { MeshData } from './kit/mesh.ts';
import type { Polygon } from './kit/polygon.ts';
import { ccw, edgeLength, edgeNormal, inset, shortestEdge, signedArea } from './kit/polygon.ts';
import { box } from './kit/shapes.ts';
import { HEX, scale, srgb } from './palette.ts';
import type { Random } from './random.ts';

/**
 * Flat roof finishes, darkest first: tar, dark and grey membrane, warm
 * gravel, green-grey and pale pavers. All well under the 30% albedo cap;
 * the spread is what lets adjoining roofs read as 2 roofs from above.
 */
export const ROOF_TONES = [0x101115, 0x17181c, 0x1f2125, 0x272522, 0x2b2e2c, 0x33353a] as const;

/**
 * A roof finish near `base` on the ROOF_TONES ladder: a quarter shares a
 * base, and each building steps up to 2 rungs off it.
 */
export function roofTone(random: Random, base: number): Paint {
  const i = Math.max(0, Math.min(ROOF_TONES.length - 1, base + random.int(-2, 2)));
  return { color: scale(srgb(ROOF_TONES[i] ?? ROOF_TONES[0]), random.range(0.9, 1.1)) };
}

/** A spot kept clear on a roof: x, y and radius, metres. */
export type RoofSpot = readonly [number, number, number];

/** Solar cells: a light aluminium frame round blue-black glass, as a window grid. */
const PANEL_FRAME = srgb(0x4a5058);
/** Panels standing in a row, along the row, metres. */
const PANEL_W = 1.05;

export interface SolarOptions {
  /** Clear walkway inside the roof edge, metres (fire access and the parapet). */
  readonly clearance?: number;
  /** Extra room round each kept spot, metres. */
  readonly margin?: number;
}

/**
 * Rows of tilted solar panels on a flat roof at height z: facing the roof
 * edge that looks most south (-y), set back `clearance` from the edge, kept
 * `margin` off every spot in `keep` (plant, huts, a billboard's frame), and
 * spaced so one row doesn't shade the next. Runs too short for 3 panels are
 * left out. Each run is a single quad with the cells drawn by the facade
 * shader, plus a back skirt near the camera, so a full roof costs tens of
 * triangles. Returns how many runs it laid.
 *
 * Every random draw happens up front, so detail levels lay the same rows.
 */
export function solarArray(
  b: AssetBuilder,
  random: Random,
  ring: Polygon,
  z: number,
  keep: readonly RoofSpot[],
  options: SolarOptions = {},
): number {
  const tilt = random.range(0.2, 0.35);
  // One panel up the slope (landscape) or 2 (portrait pairs).
  const up = random.chance(0.55) ? 1 : 2;
  const seed = random.seed();
  const clearance = options.clearance ?? 1.3;
  const margin = options.margin ?? 0.8;

  const shape = ccw(ring);
  const inner = inset(shape, clearance);
  if (signedArea(inner) < 12 || shortestEdge(inner) < 0.5) {
    return 0;
  }
  const [nx, ny] = edgeNormal(shape, sunnyEdge(shape));
  // u along the sunny edge, n out of it, so (u, n, z) is right-handed; t runs inward.
  const ux = ny;
  const uy = -nx;
  const L = up * 1.1;
  const depth = L * Math.cos(tilt);
  const rise = L * Math.sin(tilt);
  // About 2.5 times the rise between rows: low winter sun still clears the row in front.
  const pitch = depth + Math.max(0.6, rise * 2.5);
  const ts = inner.map(([x, y]) => -(x * nx + y * ny));
  const tMin = Math.min(...ts);
  const tMax = Math.max(...ts);
  const at = (s: number, t: number, h: number): Vec3 => [s * ux - t * nx, s * uy - t * ny, h];

  const panel: Paint = {
    color: PANEL_FRAME,
    facade: [PANEL_W, 1.1, 0, seed],
    windows: [0.93, 0.9, 0, 0],
  };
  const skirt: Paint = { color: scale(srgb(HEX.metal), 1.4) };
  const cells = new MeshData();
  const backs = new MeshData();
  let runs = 0;
  for (let t0 = tMin + 0.1; t0 + depth <= tMax - 0.1; t0 += pitch) {
    const t1 = t0 + depth;
    let spans = intersect(crossings(inner, nx, ny, t0), crossings(inner, nx, ny, t1));
    for (const [x, y, r] of keep) {
      const cs = x * ux + y * uy;
      const ct = -(x * nx + y * ny);
      const reach = r + margin;
      if (ct + reach > t0 && ct - reach < t1) {
        spans = subtract(spans, cs - reach, cs + reach);
      }
    }
    for (const [a, c] of spans) {
      const count = Math.floor((c - a) / PANEL_W);
      if (count < 3) {
        continue;
      }
      runs++;
      // Too small to see: the row is laid out (so levels agree) but not drawn.
      if (!shows(L)) {
        continue;
      }
      const length = count * PANEL_W;
      const s0 = (a + c - length) / 2;
      const s1 = s0 + length;
      const low = z + 0.3;
      const high = low + rise;
      cells.quad(at(s0, t0, low), at(s0, t1, high), at(s1, t1, high), at(s1, t0, low), panel, [
        [0, 0],
        [0, L],
        [length, L],
        [length, 0],
      ]);
      if (shows(0.4)) {
        backs.quad(at(s0, t1, z), at(s1, t1, z), at(s1, t1, high), at(s0, t1, high), skirt);
      }
    }
  }
  b.add('facade', cells);
  b.add('metal', backs);
  return runs;
}

/** The edge whose outward side looks most south (-y), longer edges preferred. */
function sunnyEdge(shape: Polygon): number {
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < shape.length; i++) {
    const [, ny] = edgeNormal(shape, i);
    const score = -ny * 2 + Math.min(1, edgeLength(shape, i) / 10);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Where the line of points p with -p . n = t crosses the polygon, as spans
 * of s = p . u (u = (ny, -nx)), in pairs: the inside runs of a possibly
 * concave roof.
 */
function crossings(polygon: Polygon, nx: number, ny: number, t: number): [number, number][] {
  const hits: number[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i] ?? [0, 0];
    const q = polygon[(i + 1) % polygon.length] ?? [0, 0];
    const tp = -(p[0] * nx + p[1] * ny) - t;
    const tq = -(q[0] * nx + q[1] * ny) - t;
    if (tp < 0 === tq < 0) {
      continue;
    }
    const k = tp / (tp - tq);
    const x = p[0] + (q[0] - p[0]) * k;
    const y = p[1] + (q[1] - p[1]) * k;
    hits.push(x * ny - y * nx);
  }
  hits.sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    spans.push([hits[i] ?? 0, hits[i + 1] ?? 0]);
  }
  return spans;
}

/** Where 2 sets of spans overlap. */
function intersect(a: [number, number][], b: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      const lo = Math.max(a0, b0);
      const hi = Math.min(a1, b1);
      if (hi > lo) {
        out.push([lo, hi]);
      }
    }
  }
  return out;
}

/** Spans with lo to hi cut out of them. */
function subtract(spans: [number, number][], lo: number, hi: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, c] of spans) {
    if (hi <= a || lo >= c) {
      out.push([a, c]);
      continue;
    }
    if (lo > a) {
      out.push([a, lo]);
    }
    if (hi < c) {
      out.push([hi, c]);
    }
  }
  return out;
}

/**
 * A bank of condensers in a grid on a low plinth, `cols` by `rows`, centred
 * on the origin: the neat rows of plant that big roofs carry. From far off,
 * one block the size of the bank.
 */
export function condenserBank(random: Random, cols: number, rows: number): AssetBuild {
  const b = new AssetBuilder();
  const units = Array.from({ length: cols * rows }, () => acUnit(random));
  const w = cols * 1.5;
  const d = rows * 1.2;
  const plinth: Paint = { color: srgb(0x2a2c30) };
  if (!shows(Math.min(w, d) * LOW_CONTRAST)) {
    return b.build();
  }
  if (!shows(0.6 * LOW_CONTRAST)) {
    b.add('metal', box(w, d, 0.9, { color: scale(srgb(HEX.concreteLight), 0.8) }));
    return b.build();
  }
  b.add('stone', box(w + 0.4, d + 0.4, 0.2, plinth));
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (unit === undefined) {
      continue;
    }
    const x = -w / 2 + ((i % cols) + 0.5) * 1.5;
    const y = -d / 2 + (Math.floor(i / cols) + 0.5) * 1.2;
    b.include(unit, place(x, y, 0.2));
  }
  return b.build();
}

/**
 * Solar panels laid flat on a roof slope: the slope given by its 4 corners,
 * eaves first ([eaves start, eaves end, top end, top start], counter-
 * clockwise seen from above), the panels kept off its edges by about a
 * metre (ridge and verges) and 8 cm proud of it. Only on a slope that looks
 * roughly south and is big enough for 2 rows of 3. Returns whether it laid
 * any. One quad, so it costs 2 triangles where it shows.
 */
export function slopePanels(
  b: AssetBuilder,
  corners: readonly [Vec3, Vec3, Vec3, Vec3],
  seed: number,
): boolean {
  const [a, c, d, e] = corners;
  const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  const along = sub(c, a);
  const up = sub(e, a);
  const n: Vec3 = [
    along[1] * up[2] - along[2] * up[1],
    along[2] * up[0] - along[0] * up[2],
    along[0] * up[1] - along[1] * up[0],
  ];
  const nl = Math.hypot(...n) || 1;
  const normal: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
  // Facing south (-y) and upward.
  if (normal[2] <= 0.2 || normal[1] > -0.25) {
    return false;
  }
  const width = Math.min(Math.hypot(...along), Math.hypot(...sub(d, e)));
  const slope = Math.hypot(...up);
  const u0 = Math.min(0.3, 1 / Math.max(width, 1));
  const v0 = Math.min(0.3, 0.6 / Math.max(slope, 1));
  const v1 = 1 - Math.min(0.3, 1 / Math.max(slope, 1));
  const panelsW = Math.floor((width * (1 - 2 * u0)) / PANEL_W);
  const rows = Math.floor((slope * (v1 - v0)) / 1.1);
  if (panelsW < 3 || rows < 2) {
    return false;
  }
  const length = panelsW * PANEL_W;
  const height = rows * 1.1;
  // Bilinear on the slope, then out along the normal.
  const point = (u: number, v: number): Vec3 => {
    const lo: Vec3 = [a[0] + (c[0] - a[0]) * u, a[1] + (c[1] - a[1]) * u, a[2] + (c[2] - a[2]) * u];
    const hi: Vec3 = [e[0] + (d[0] - e[0]) * u, e[1] + (d[1] - e[1]) * u, e[2] + (d[2] - e[2]) * u];
    return [
      lo[0] + (hi[0] - lo[0]) * v + normal[0] * 0.08,
      lo[1] + (hi[1] - lo[1]) * v + normal[1] * 0.08,
      lo[2] + (hi[2] - lo[2]) * v + normal[2] * 0.08,
    ];
  };
  const uMid = 0.5;
  const uHalf = length / width / 2;
  const vb = v0;
  const vt = v0 + height / slope;
  if (!shows(1.1)) {
    return true;
  }
  const panel: Paint = {
    color: PANEL_FRAME,
    facade: [PANEL_W, 1.1, 0, seed],
    windows: [0.93, 0.9, 0, 0],
  };
  const mesh = new MeshData();
  mesh.quad(
    point(uMid - uHalf, vb),
    point(uMid + uHalf, vb),
    point(uMid + uHalf, vt),
    point(uMid - uHalf, vt),
    panel,
    [
      [0, 0],
      [length, 0],
      [length, height],
      [0, height],
    ],
  );
  b.add('facade', mesh);
  return true;
}
