import type { Vec3 } from './kit/mesh.ts';
import { scale } from './palette.ts';
import type { Brand } from './brand-data.ts';
import type { AnyDetail, DecalOptions, DecalSink, Group, Placement, Vec2 } from './brand-decals.ts';
import { Decals, block, tierOf, tones } from './brand-decals.ts';
import { rect } from './brand-marks.ts';

export const GLYPHS: Record<string, readonly string[]> = {
  A: ['.XXX.', 'X...X', 'X...X', 'XXXXX', 'X...X', 'X...X', 'X...X'],
  B: ['XXXX.', 'X...X', 'X...X', 'XXXX.', 'X...X', 'X...X', 'XXXX.'],
  C: ['.XXXX', 'X....', 'X....', 'X....', 'X....', 'X....', '.XXXX'],
  D: ['XXXX.', 'X...X', 'X...X', 'X...X', 'X...X', 'X...X', 'XXXX.'],
  E: ['XXXXX', 'X....', 'X....', 'XXXX.', 'X....', 'X....', 'XXXXX'],
  F: ['XXXXX', 'X....', 'X....', 'XXXX.', 'X....', 'X....', 'X....'],
  G: ['.XXXX', 'X....', 'X....', 'X.XXX', 'X...X', 'X...X', '.XXXX'],
  H: ['X...X', 'X...X', 'X...X', 'XXXXX', 'X...X', 'X...X', 'X...X'],
  I: ['XXX', '.X.', '.X.', '.X.', '.X.', '.X.', 'XXX'],
  J: ['..XXX', '....X', '....X', '....X', '....X', 'X...X', '.XXX.'],
  K: ['X...X', 'X..X.', 'X.X..', 'XX...', 'X.X..', 'X..X.', 'X...X'],
  L: ['X....', 'X....', 'X....', 'X....', 'X....', 'X....', 'XXXXX'],
  M: ['X...X', 'XX.XX', 'X.X.X', 'X.X.X', 'X...X', 'X...X', 'X...X'],
  N: ['X...X', 'XX..X', 'XX..X', 'X.X.X', 'X..XX', 'X..XX', 'X...X'],
  O: ['.XXX.', 'X...X', 'X...X', 'X...X', 'X...X', 'X...X', '.XXX.'],
  P: ['XXXX.', 'X...X', 'X...X', 'XXXX.', 'X....', 'X....', 'X....'],
  Q: ['.XXX.', 'X...X', 'X...X', 'X...X', 'X.X.X', 'X..X.', '.XX.X'],
  R: ['XXXX.', 'X...X', 'X...X', 'XXXX.', 'X.X..', 'X..X.', 'X...X'],
  S: ['.XXXX', 'X....', 'X....', '.XXX.', '....X', '....X', 'XXXX.'],
  T: ['XXXXX', '..X..', '..X..', '..X..', '..X..', '..X..', '..X..'],
  U: ['X...X', 'X...X', 'X...X', 'X...X', 'X...X', 'X...X', '.XXX.'],
  V: ['X...X', 'X...X', 'X...X', 'X...X', '.X.X.', '.X.X.', '..X..'],
  W: ['X...X', 'X...X', 'X...X', 'X.X.X', 'X.X.X', 'XX.XX', 'X...X'],
  X: ['X...X', 'X...X', '.X.X.', '..X..', '.X.X.', 'X...X', 'X...X'],
  Y: ['X...X', 'X...X', '.X.X.', '..X..', '..X..', '..X..', '..X..'],
  Z: ['XXXXX', '....X', '...X.', '..X..', '.X...', 'X....', 'XXXXX'],
};

/** Greedy rectangles (x, y from the top, w, h in cells) covering a glyph's lit cells. */
export function glyphRects(rows: readonly string[]): [number, number, number, number][] {
  const done = rows.map((r) => Array.from(r, () => false));
  const out: [number, number, number, number][] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== 'X' || done[y]?.[x] === true) {
        continue;
      }
      let w = 1;
      while (row[x + w] === 'X' && done[y]?.[x + w] !== true) {
        w++;
      }
      let h = 1;
      const full = (yy: number): boolean => {
        for (let i = 0; i < w; i++) {
          if (rows[yy]?.[x + i] !== 'X' || done[yy]?.[x + i] === true) {
            return false;
          }
        }
        return true;
      };
      while (y + h < rows.length && full(y + h)) {
        h++;
      }
      for (let yy = y; yy < y + h; yy++) {
        for (let i = 0; i < w; i++) {
          const row = done[yy];
          if (row !== undefined) {
            row[x + i] = true;
          }
        }
      }
      out.push([x, y, w, h]);
    }
  });
  return out;
}

export const GLYPH_GAP = 1;

/** Cells wide the name is in the 5x7 face (with a one-cell gap between letters). */
export function nameCells(name: string): number {
  let n = 0;
  for (const ch of name) {
    n += (GLYPHS[ch]?.[0]?.length ?? 5) + GLYPH_GAP;
  }
  return n - GLYPH_GAP;
}

/** The width of the brand's wordmark at a letter height, metres. */
export function wordmarkWidth(brand: Brand, height: number): number {
  return (nameCells(brand.name) * height) / 7;
}

/**
 * The brand's name in dot-matrix capitals, centred on the placement.
 * Triangles (6 letters): ultra/high 2 per merged stroke (about 40-70), standard 2
 * per letter (a block), low 2 (one block), lowest 0.
 */
export function wordmark(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  if (tier >= 4) {
    return;
  }
  const t = tones(brand, tier, opts);
  const pick = opts.color ?? (opts.lit === true || brand.livery.style === 'full' ? 'paper' : 'ink');
  const color =
    opts.lit === true ? scale(brand.palette[pick], 4 * (opts.intensity ?? 1)) : brand.palette[pick];
  const d = new Decals(at, tier);
  const cell = height / 7;
  const total = nameCells(brand.name) * cell;
  if (tier === 3) {
    block(d, total, height * 0.6, 0, 0, color);
    d.flush(sink);
    return;
  }
  let x = -total / 2;
  for (const ch of brand.name) {
    const rows = GLYPHS[ch] ?? GLYPHS['O'] ?? [];
    const w = (rows[0]?.length ?? 5) * cell;
    if (tier === 2) {
      block(d, w, height * 0.7, x + w / 2, 0, color);
    } else {
      for (const [gx, gy, gw, gh] of glyphRects(rows)) {
        const u0 = x + gx * cell;
        const v1 = height / 2 - gy * cell;
        d.poly(
          rect(u0, v1 - gh * cell, u0 + gw * cell, v1),
          color,
          t.group === 'glow' ? 'glow' : 'paint',
        );
      }
    }
    x += w + GLYPH_GAP * cell;
  }
  d.flush(sink);
}

export function drawRect(
  d: Decals,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  color: Vec3,
  group: Group = 'paint',
): void {
  d.poly(rect(u0, v0, u1, v1), color, group);
}

/** A full-height colour band with a secondary edge line along the top (ultra/high add an accent line below it). */
export function liveryBand(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const t = tones(brand, tier, opts);
  const d = new Decals(at, tier);
  const [x0, x1, y0, y1] = [-length / 2, length / 2, -height / 2, height / 2];
  drawRect(d, x0, y0, x1, y1, t.p);
  if (tier <= 2) {
    drawRect(d, x0, y1 - height * 0.14, x1, y1, t.s);
  }
  if (tier <= 1) {
    drawRect(d, x0, y1 - height * 0.22, x1, y1 - height * 0.16, t.a, t.accentGroup);
  }
  d.flush(sink);
}

/** A pair of lines `thickness` thick along the length: primary over a thin secondary (ultra/high add an accent). */
export function liveryStripe(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  thickness: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const t = tones(brand, tier, opts);
  const d = new Decals(at, tier);
  const [x0, x1] = [-length / 2, length / 2];
  drawRect(d, x0, 0, x1, thickness / 2, t.p);
  if (tier <= 2) {
    drawRect(d, x0, -thickness * 0.4, x1, -thickness * 0.1, t.s);
  }
  if (tier <= 1) {
    drawRect(d, x0, -thickness * 0.5, x1, -thickness * 0.42, t.a, t.accentGroup);
  }
  d.flush(sink);
}

/**
 * A diagonal sweep: the rear fifth to third of the rectangle in primary with
 * a slanted front edge, and a secondary slash ahead of it. The tail is at
 * the rear (see `Placement.forward`).
 */
export function liveryDiagonal(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const t = tones(brand, tier, opts);
  const d = new Decals(at, tier);
  const f = at.forward ?? 1;
  const [x0, y0, y1] = [-length / 2, -height / 2, height / 2];
  const body = Math.min(length * 0.45, length - height * 1.2);
  const lean = Math.min(height * 0.9, body * 0.5);
  // Built with the tail at -u and the front at +u, then mirrored for a flank that reads the other way.
  const m = (u: number, v: number): Vec2 => [u * f, v];
  d.poly([m(x0, y0), m(x0 + body, y0), m(x0 + body + lean, y1), m(x0, y1)], t.p);
  if (tier <= 2) {
    const gap = height * 0.12;
    const w = height * 0.14;
    const e = x0 + body + gap;
    d.poly([m(e, y0), m(e + w, y0), m(e + w + lean, y1), m(e + lean, y1)], t.s);
  }
  d.flush(sink);
}

/** A row of forward chevrons (each as high as the rectangle) filling the length; fewer when far. */
export function liveryChevrons(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const t = tones(brand, tier, opts);
  const d = new Decals(at, tier);
  const [x0, y0, y1] = [-length / 2, -height / 2, height / 2];
  if (tier >= 3) {
    drawRect(d, x0, y0, x0 + length, y1, t.p);
    d.flush(sink);
    return;
  }
  const f = at.forward ?? 1;
  const a = height * 0.3;
  const w = height * 0.28;
  const pitch = height * 0.72;
  const n = Math.max(1, Math.min(tier <= 1 ? 8 : 5, Math.floor((length - a) / pitch)));
  const start = -(n * pitch - (pitch - w) + a) / 2;
  const m = (u: number): number => u * f;
  for (let i = 0; i < n; i++) {
    const x = start + i * pitch;
    const color = i % 2 === 0 ? t.p : t.s;
    d.poly(
      [
        [m(x), y1],
        [m(x + w), y1],
        [m(x + w + a), 0],
        [m(x + a), 0],
      ],
      color,
    );
    d.poly(
      [
        [m(x + a), 0],
        [m(x + w + a), 0],
        [m(x + w), y0],
        [m(x), y0],
      ],
      color,
    );
  }
  d.flush(sink);
}

/** A full-colour body's only decal: a thin secondary waistline (nothing at low and lowest). */
export function liveryFull(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  thickness: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  if (tier >= 3) {
    return;
  }
  const t = tones(brand, tier, opts);
  const d = new Decals(at, tier);
  drawRect(d, -length / 2, -thickness / 2, length / 2, thickness / 2, t.s);
  if (tier <= 1) {
    drawRect(
      d,
      -length / 2,
      thickness / 2,
      length / 2,
      thickness / 2 + thickness * 0.2,
      t.a,
      t.accentGroup,
    );
  }
  d.flush(sink);
}

/** The brand's own livery style over the rectangle (for 'full', the rectangle's height is the waistline's). */
export function livery(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  length: number,
  height: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  switch (brand.livery.style) {
    case 'band':
      liveryBand(brand, sink, at, length, height, detail, opts);
      return;
    case 'stripe':
      liveryStripe(brand, sink, at, length, height, detail, opts);
      return;
    case 'diagonal':
      liveryDiagonal(brand, sink, at, length, height, detail, opts);
      return;
    case 'chevrons':
      liveryChevrons(brand, sink, at, length, height, detail, opts);
      return;
    case 'full':
      liveryFull(brand, sink, at, length, Math.min(height, 0.25), detail, opts);
      return;
  }
}
