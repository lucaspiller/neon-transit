/**
 * Brands: fictional companies and their visual identity, shared by vehicle
 * liveries and city surfaces (billboards, shop signs, shelter posters,
 * rooftop signs). Everything here is flat decals a few mm proud of a surface.
 *
 * ## API summary
 *
 * ```ts
 * import { brandFor, brandById, BRANDS, logoMark, wordmark, livery, liveryBand,
 *   liveryStripe, liveryDiagonal, liveryChevrons, brandSign, onSide, onWall,
 *   onTop, onRear, onFront, facing } from './brands.ts';
 *
 * const brand = brandFor('courier', seed);           // or brandFor(['dairy','frozen'], seed)
 * brand.bodyColor;    // Vec3 linear: paint the slab sides this (primary for 'full' liveries, else off-white)
 * brand.palette;      // { primary, secondary, accent, ink, paper }  linear Vec3 colours
 * brand.livery.style; // 'band' | 'stripe' | 'diagonal' | 'chevrons' | 'full'
 *
 * // Where a decal goes: a Placement = origin (CENTRE of the decal), right, up.
 * const s = onSide(+1, halfWidth, x, z);  // on a +y or -y body side of a vehicle facing +x;
 *                                         // reads left to right for someone standing outside
 * // also onRear(x, y, z), onFront(x, y, z), onTop(x, y, z) (reads toward +x),
 * // onWall(x, y, z) (faces +y, for billboards/shop fronts), facing(origin, normal, up?)
 *
 * // `sink`: an AssetBuilder, or { paint, rubber, glow } MeshData (a vehicle's own groups).
 * // `detail`: 'ultra' | 'high' | 'standard' | 'low' | 'lowest' (city 'full'/'medium' map to high/standard).
 *
 * logoMark(brand, sink, place, size, detail, opts?)       // mark in a plate, `size` m square
 * wordmark(brand, sink, place, height, detail, opts?)     // name in a 5x7 dot-matrix face, centred
 * wordmarkWidth(brand, height)                            // its width in m
 * livery(brand, sink, place, length, height, detail)      // brand's own style over a length x height rectangle
 * liveryBand / liveryStripe / liveryDiagonal / liveryChevrons / liveryFull   // one style each
 * brandSign(brand, sink, place, width, height, detail, opts?)  // a lit sign face: panel + mark + wordmark
 * opts: { plate?: boolean (logoMark, default true when not lit), lit?: boolean (emissive 'glow', for signs),
 *         intensity?: number (lit brightness multiplier), neon?: boolean (paint mode: accent in glow, high+) }
 * ```
 *
 * ## Triangle cost (measured over all 19 brands)
 *
 * Decals are one-sided flat polygons. `low` and `lowest` are colour blocks only.
 * Ultra = high plus a thin keyline (inside the mark plate, and inside a sign panel).
 *
 * | helper                      | ultra | high | standard | low | lowest |
 * | --------------------------- | ----: | ---: | -------: | --: | -----: |
 * | logoMark (with plate)       | 14-44 | 6-36 |     4-22 |   4 |      2 |
 * | wordmark, 5-6 letters       | 36-66 | 36-66 |    8-12 |   2 |      0 |
 * | liveryBand / liveryStripe   |     6 |    6 |        4 |   2 |      2 |
 * | liveryDiagonal              |     4 |    4 |        4 |   2 |      2 |
 * | liveryChevrons (5 x 1.2 m)  |    20 |   20 |       20 |   2 |      2 |
 * | liveryFull (waistline)      |     4 |    4 |        2 |   0 |      0 |
 * | brandSign (12 x 4 m)        | 72-110 | 56-94 |   18-34 |   8 |      2 |
 *
 * `logoMarkCost`, `wordmarkCost` and `liveryCost` count a given brand.
 *
 * Vehicle recipe, per side: `const p = onSide(side, half, x, z)`, then
 * `livery(brand, sink, onSide(side, half, xMid, zMid), len, h, detail)` and
 * `logoMark(brand, sink, onSide(side, half, xLogo, zLogo), size, detail)`.
 * Paint the slab with `brand.bodyColor` first. Add `wordmark` only at
 * ultra/high/standard; on cabs and tiny panels use `logoMark` alone.
 */
import type { AssetBuild } from './kit/build.ts';
import { AssetBuilder } from './kit/build.ts';
import type { Vec3 } from './kit/mesh.ts';
import { light, scale } from './palette.ts';
export { logoMark } from './brand-marks.ts';
export {
  wordmarkWidth,
  wordmark,
  liveryBand,
  liveryStripe,
  liveryDiagonal,
  liveryChevrons,
  liveryFull,
  livery,
} from './brand-livery.ts';
export { facing, onSide, onRear, onFront, onTop, onWall } from './brand-decals.ts';
export {
  SECTORS,
  SECTOR_GROUPS,
  MARK_KINDS,
  BRANDS,
  brandById,
  brandsIn,
  brandFor,
} from './brand-data.ts';
export type { Placement, BrandDetail, DecalOptions, DecalSink } from './brand-decals.ts';
export type {
  Sector,
  SectorGroup,
  MarkKind,
  LiveryStyle,
  BrandPalette,
  Brand,
} from './brand-data.ts';

import type { Brand } from './brand-data.ts';
import type { AnyDetail, DecalOptions, DecalSink, Group, Placement } from './brand-decals.ts';
import { Decals, onWall, tierOf } from './brand-decals.ts';
import { logoMark, rect } from './brand-marks.ts';
import { drawRect, livery, nameCells, wordmark, wordmarkWidth } from './brand-livery.ts';

// ---------------------------------------------------------------------------
// Brands

// ---------------------------------------------------------------------------
// Placement

// ---------------------------------------------------------------------------
// Detail

// ---------------------------------------------------------------------------
// Marks: pieces in a [-1, 1] square, drawn in the order given.

// ---------------------------------------------------------------------------
// Wordmark: a 5x7 dot-matrix face (the same layout at every detail; standard draws a block per letter), merged into rectangles.

// ---------------------------------------------------------------------------
// Livery: the brand's style over a length x height rectangle centred on the placement.

// ---------------------------------------------------------------------------
// Signs

/**
 * A lit sign face: a dim brand-coloured panel, the mark and the name.
 * Landscape faces put the mark left of the name; tall ones stack them.
 * Triangles: ultra 72-110, high 56-94, standard 18-34, low 8, lowest 2.
 * Lit by default (billboards, shop fascias, posters); pass `lit: false` for painted.
 */
export function brandSign(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  width: number,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const o: DecalOptions = { lit: true, ...opts };
  const k = o.intensity ?? 1;
  const d = new Decals(at, tier);
  const panel = o.lit === false ? brand.palette.primary : scale(brand.palette.primary, 0.9 * k);
  const group: Group = o.lit === false ? 'paint' : 'glow';
  drawRect(
    d,
    -width / 2,
    -height / 2,
    width / 2,
    height / 2,
    o.lit === false ? panel : scale(panel, 0.7),
    group,
  );
  if (tier === 0) {
    // Ultra: a thin accent keyline just inside the panel edge.
    const line = o.lit === false ? brand.palette.accent : scale(brand.palette.accent, 2.5 * k);
    const m = Math.min(width, height) * 0.04;
    const w = Math.min(width, height) * 0.015;
    const [x0, x1, y0, y1] = [-width / 2 + m, width / 2 - m, -height / 2 + m, height / 2 - m];
    d.poly(rect(x0, y1 - w, x1, y1), line, group);
    d.poly(rect(x0, y0, x1, y0 + w), line, group);
    d.poly(rect(x0, y0 + w, x0 + w, y1 - w), line, group);
    d.poly(rect(x1 - w, y0 + w, x1, y1 - w), line, group);
  }
  d.flush(sink);
  const shift = (u: number, v: number): Placement => ({
    origin: [
      at.origin[0] + at.right[0] * u + at.up[0] * v,
      at.origin[1] + at.right[1] * u + at.up[1] * v,
      at.origin[2] + at.right[2] * u + at.up[2] * v,
    ],
    right: at.right,
    up: at.up,
  });
  const tall = height > width * 0.7;
  if (tier >= 4) {
    return;
  }
  const markOpts: DecalOptions = { ...o, plate: true };
  if (tall) {
    const m = Math.min(width * 0.62, height * 0.5);
    logoMark(brand, sink, shift(0, height * 0.17), m, detail, markOpts);
    const th = Math.min(height * 0.12, (width * 0.85 * 7) / nameCells(brand.name));
    wordmark(brand, sink, shift(0, -height * 0.28), th, detail, { ...o, color: 'paper' });
  } else {
    const m = height * 0.74;
    const room = width - m - height * 0.5;
    const th = Math.min(height * 0.34, (room * 7) / nameCells(brand.name));
    const text = wordmarkWidth(brand, th);
    const total = m + height * 0.2 + text;
    const left = -total / 2;
    logoMark(brand, sink, shift(left + m / 2, 0), m, detail, markOpts);
    wordmark(brand, sink, shift(left + m + height * 0.2 + text / 2, 0), th, detail, {
      ...o,
      color: 'paper',
    });
  }
}

// ---------------------------------------------------------------------------
// Measuring

function count(sink: AssetBuilder): number {
  let n = 0;
  const build: AssetBuild = sink.build();
  for (const mesh of build.parts.values()) {
    n += mesh.triangleCount;
  }
  return n;
}

/** Triangles `logoMark` costs for a brand at a detail (plate included). */
export function logoMarkCost(brand: Brand, detail: AnyDetail, opts: DecalOptions = {}): number {
  const b = new AssetBuilder();
  logoMark(brand, b, onWall(0, 0, 0), 1, detail, opts);
  return count(b);
}

/** Triangles `wordmark` costs for a brand at a detail. */
export function wordmarkCost(brand: Brand, detail: AnyDetail): number {
  const b = new AssetBuilder();
  wordmark(brand, b, onWall(0, 0, 0), 1, detail);
  return count(b);
}

/** Triangles `livery` costs for a brand at a detail on a 5 x 1.2 m side. */
export function liveryCost(brand: Brand, detail: AnyDetail): number {
  const b = new AssetBuilder();
  livery(brand, b, onWall(0, 0, 0), 5, 1.2, detail);
  return count(b);
}

/** The colour a lit decal of this brand has at an intensity, linear (for emissive trims). */
export function brandLight(brand: Brand, intensity = 1): Vec3 {
  return light(brand.hex[2], intensity);
}
