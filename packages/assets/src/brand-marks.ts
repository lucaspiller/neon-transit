import type { Vec3 } from './kit/mesh.ts';
import type { Brand, MarkKind } from './brand-data.ts';
import type { AnyDetail, DecalOptions, DecalSink, Placement, Tones, Vec2 } from './brand-decals.ts';
import { Decals, block, tierOf, tones } from './brand-decals.ts';

export type Role = 'p' | 's' | 'a';

export interface Piece {
  readonly role: Role;
  readonly pts: readonly Vec2[];
}

export const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

export const polar = (cx: number, cy: number, r: number, a: number): Vec2 => [
  cx + r * Math.cos(a),
  cy + r * Math.sin(a),
];

export const disc = (cx: number, cy: number, r: number, n: number, a0 = 0): Vec2[] =>
  Array.from({ length: n }, (_, i) => polar(cx, cy, r, a0 + (2 * Math.PI * i) / n));

/** A thick line from a to b. */
export const stroke = (a: Vec2, b: Vec2, w: number): Vec2[] => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  const nx = (-dy / l) * (w / 2);
  const ny = (dx / l) * (w / 2);
  return [
    [a[0] + nx, a[1] + ny],
    [b[0] + nx, b[1] + ny],
    [b[0] - nx, b[1] - ny],
    [a[0] - nx, a[1] - ny],
  ];
};

/** An annulus sector as n quads. */
export const arcBand = (
  cx: number,
  cy: number,
  r0: number,
  r1: number,
  a0: number,
  a1: number,
  n: number,
): Vec2[][] =>
  Array.from({ length: n }, (_, i) => {
    const s = a0 + ((a1 - a0) * i) / n;
    const e = a0 + ((a1 - a0) * (i + 1)) / n;
    return [polar(cx, cy, r1, s), polar(cx, cy, r1, e), polar(cx, cy, r0, e), polar(cx, cy, r0, s)];
  });

export const P = (role: Role, pts: readonly Vec2[]): Piece => ({ role, pts });

export const PI = Math.PI;

/** The pieces of a mark; `fine` (ultra, high) has the full drawing, else a simpler one. */
export function markPieces(kind: MarkKind, fine: boolean): Piece[] {
  const out: Piece[] = [];
  switch (kind) {
    case 'chevrons': {
      const n = fine ? 3 : 2;
      for (let i = 0; i < n; i++) {
        const x = fine ? -0.9 + i * 0.62 : -0.65 + i * 0.75;
        const role: Role = i === n - 1 ? 'a' : i === 0 ? 'p' : 's';
        out.push(
          P(role, stroke([x, 0.85], [x + 0.55, 0], 0.36)),
          P(role, stroke([x, -0.85], [x + 0.55, 0], 0.36)),
        );
      }
      break;
    }
    case 'bars': {
      const n = fine ? 4 : 3;
      const h = 1.8 / (2 * n - 1);
      for (let i = 0; i < n; i++) {
        const y = 0.9 - h * (2 * i + 1);
        out.push(
          P(i === n - 1 ? 'a' : 'p', rect(-0.9, y, -0.9 + 0.7 + (i * 1.1) / (n - 1), y + h)),
        );
      }
      break;
    }
    case 'diamond':
      out.push(
        P('p', [
          [0, 1],
          [1, 0],
          [0, -1],
          [-1, 0],
        ]),
        P('s', [
          [0, 0.55],
          [0.55, 0],
          [0, -0.55],
          [-0.55, 0],
        ]),
      );
      if (fine) {
        out.push(
          P('a', [
            [0, 0.22],
            [0.22, 0],
            [0, -0.22],
            [-0.22, 0],
          ]),
        );
      }
      break;
    case 'ring':
      for (const q of arcBand(0, 0, 0.62, 1, 0, 2 * PI, fine ? 14 : 8)) {
        out.push(P('p', q));
      }
      out.push(P('a', disc(0, 0, 0.32, fine ? 8 : 4, PI / 4)));
      break;
    case 'sun': {
      const n = fine ? 10 : 6;
      out.push(
        P(
          'p',
          Array.from({ length: n + 1 }, (_, i) => polar(0, -0.25, 0.7, (PI * i) / n)),
        ),
      );
      out.push(P('s', rect(-1, -0.55, 1, -0.35)));
      const rays = fine ? 5 : 3;
      for (let i = 0; i < rays; i++) {
        const a = PI * (0.12 + (0.76 * i) / (rays - 1));
        out.push(P('a', stroke(polar(0, -0.25, 0.85, a), polar(0, -0.25, 1.1, a), 0.16)));
      }
      break;
    }
    case 'crystal':
      for (let i = 0; i < 3; i++) {
        const a = (PI * i) / 3 + PI / 6;
        out.push(P(i === 0 ? 'p' : 's', stroke(polar(0, 0, -1, a), polar(0, 0, 1, a), 0.28)));
      }
      if (fine) {
        out.push(P('a', disc(0, 0, 0.2, 6)));
      }
      break;
    case 'peaks':
      out.push(
        P('p', [
          [-1, -0.7],
          [0.1, 0.9],
          [0.8, -0.7],
        ]),
        P('s', [
          [0.15, -0.7],
          [0.75, 0.25],
          [1, -0.7],
        ]),
      );
      if (fine) {
        out.push(P('a', rect(-1, -0.95, 1, -0.78)));
      }
      break;
    case 'blocks':
      out.push(P('p', rect(-1, 0.1, -0.05, 0.9)), P('s', rect(0.05, 0.1, 1, 0.9)));
      if (fine) {
        out.push(
          P('s', rect(-1, -0.9, -0.55, -0.1)),
          P('p', rect(-0.45, -0.9, 0.45, -0.1)),
          P('a', rect(0.55, -0.9, 1, -0.1)),
        );
      } else {
        out.push(P('p', rect(-1, -0.9, 1, -0.1)));
      }
      break;
    case 'drop':
      out.push(
        P('p', disc(0, -0.25, 0.65, fine ? 12 : 8)),
        P('p', [
          [-0.56, -0.05],
          [0, 1],
          [0.56, -0.05],
        ]),
      );
      if (fine) {
        out.push(P('s', disc(-0.22, -0.35, 0.17, 6)));
      }
      break;
    case 'bolt':
      out.push(
        P('p', [
          [0.15, 1],
          [-0.6, -0.1],
          [-0.05, -0.1],
          [-0.2, -1],
          [0.6, 0.15],
          [0.05, 0.15],
        ]),
      );
      break;
    case 'sunburst': {
      out.push(P('p', disc(0, 0, 0.42, fine ? 10 : 6)));
      const rays = fine ? 8 : 4;
      for (let i = 0; i < rays; i++) {
        const a = (2 * PI * i) / rays + PI / rays;
        out.push(P('s', stroke(polar(0, 0, 0.62, a), polar(0, 0, 1, a), fine ? 0.16 : 0.24)));
      }
      break;
    }
    case 'road':
      out.push(
        P('p', [
          [-0.9, -1],
          [0.9, -1],
          [0.18, 1],
          [-0.18, 1],
        ]),
      );
      out.push(P('a', rect(-0.06, -0.8, 0.06, -0.45)), P('a', rect(-0.045, -0.2, 0.045, 0.1)));
      if (fine) {
        out.push(P('a', rect(-0.03, 0.4, 0.03, 0.62)));
      }
      break;
    case 'trefoil':
      for (let k = 0; k < 3; k++) {
        const a = PI / 2 + (2 * PI * k) / 3;
        out.push(
          P((['p', 's', 'a'] as const)[k] ?? 'p', [
            [0, 0],
            polar(0, 0, 0.9, a - 0.55),
            polar(0, 0, 1, a),
            polar(0, 0, 0.9, a + 0.55),
          ]),
        );
      }
      break;
    case 'arch': {
      for (const q of arcBand(0, -0.35, 0.55, 1, 0, PI, fine ? 10 : 6)) {
        out.push(P('p', q));
      }
      out.push(P('p', rect(-1, -0.9, -0.55, -0.35)), P('p', rect(0.55, -0.9, 1, -0.35)));
      if (fine) {
        out.push(
          P('a', [
            [-0.14, 0.52],
            [0.14, 0.52],
            [0.18, 0.95],
            [-0.18, 0.95],
          ]),
        );
      }
      break;
    }
    case 'arcs': {
      const n = fine ? 4 : 3;
      for (let i = 0; i < 3; i++) {
        for (const q of arcBand(
          -0.85,
          -0.85,
          0.5 + i * 0.5,
          0.75 + i * 0.5,
          0.09,
          PI / 2 - 0.09,
          n,
        )) {
          out.push(P(i === 2 ? 's' : 'p', q));
        }
      }
      out.push(P('a', disc(-0.85, -0.85, 0.28, fine ? 6 : 4)));
      break;
    }
    case 'cup': {
      const n = fine ? 8 : 5;
      out.push(
        P(
          'p',
          Array.from({ length: n + 1 }, (_, i) => polar(-0.1, 0.3, 0.75, PI + (PI * i) / n)),
        ),
      );
      out.push(P('s', rect(-0.95, -0.72, 0.75, -0.52)));
      if (fine) {
        for (const q of arcBand(0.68, -0.05, 0.3, 0.5, -1.4, 1.4, 4)) {
          out.push(P('p', q));
        }
        out.push(
          P('a', stroke([-0.4, 0.5], [-0.4, 0.95], 0.12)),
          P('a', stroke([0.15, 0.5], [0.15, 0.95], 0.12)),
        );
      } else {
        out.push(P('p', rect(0.65, -0.3, 0.95, 0.2)));
      }
      break;
    }
    case 'cross':
      out.push(
        P('p', rect(-0.3, -1, 0.3, 1)),
        P('s', rect(-1, -0.3, -0.3, 0.3)),
        P('s', rect(0.3, -0.3, 1, 0.3)),
      );
      if (fine) {
        out.push(P('a', rect(-0.15, -0.15, 0.15, 0.15)));
      }
      break;
    case 'pillars': {
      out.push(
        P('p', [
          [-1, 0.45],
          [0, 1],
          [1, 0.45],
        ]),
        P('s', rect(-1, 0.3, 1, 0.42)),
      );
      const n = fine ? 4 : 3;
      const w = fine ? 0.28 : 0.36;
      for (let i = 0; i < n; i++) {
        const x = -0.75 + (1.5 * i) / (n - 1);
        out.push(P('p', rect(x - w / 2, -0.75, x + w / 2, 0.2)));
      }
      out.push(P('s', rect(-1, -0.95, 1, -0.78)));
      break;
    }
    case 'plug':
      out.push(
        P(
          'p',
          fine
            ? [
                [-0.5, -0.3],
                [0.5, -0.3],
                [0.6, -0.1],
                [0.6, 0.7],
                [-0.6, 0.7],
                [-0.6, -0.1],
              ]
            : rect(-0.6, -0.3, 0.6, 0.7),
        ),
      );
      out.push(P('s', rect(-0.38, 0.7, -0.18, 1)), P('s', rect(0.18, 0.7, 0.38, 1)));
      out.push(P('a', rect(-0.14, -1, 0.14, -0.3)));
      break;
    case 'wolf':
      out.push(
        P('p', [
          [-0.9, 1],
          [-0.2, 0.55],
          [-0.85, 0.1],
        ]),
        P('p', [
          [0.9, 1],
          [0.85, 0.1],
          [0.2, 0.55],
        ]),
        P('p', [
          [-0.85, 0.1],
          [-0.2, 0.55],
          [0.2, 0.55],
          [0.85, 0.1],
          [0.55, -0.4],
          [0, -0.95],
          [-0.55, -0.4],
        ]),
        P('a', stroke([-0.55, 0.02], [-0.15, -0.14], 0.16)),
        P('a', stroke([0.55, 0.02], [0.15, -0.14], 0.16)),
        P('s', [
          [-0.15, -0.58],
          [0.15, -0.58],
          [0, -0.78],
        ]),
      );
      break;
    case 'star': {
      const star = (r0: number, r1: number): Vec2[] =>
        Array.from({ length: 10 }, (_, i) =>
          polar(0, 0, i % 2 === 0 ? r1 : r0, PI / 2 + (PI * i) / 5),
        );
      out.push(P('p', star(0.42, 1)));
      if (fine) {
        out.push(P('s', star(0.2, 0.5)), P('a', disc(0, 0, 0.12, 6)));
      }
      break;
    }
    case 'bubbles':
      out.push(P('p', disc(-0.2, -0.25, 0.6, fine ? 12 : 8)));
      out.push(P('s', disc(0.5, 0.4, 0.34, fine ? 10 : 6)));
      out.push(P('a', disc(-0.55, 0.62, 0.22, fine ? 8 : 5)));
      if (fine) {
        out.push(P('s', disc(0.62, -0.6, 0.16, 6)));
      }
      break;
  }
  return out;
}

/** The colour of a role in the tones. */
export function roleColor(t: Tones, role: Role): Vec3 {
  return role === 'p' ? t.p : role === 's' ? t.s : t.a;
}

/**
 * The brand's mark, centred on the placement, fitting a `size` metre square.
 * With a plate (default for paint), it is drawn on an off-white plate with
 * 10% margin. Triangles: ultra/high 8-50, standard 4-26, low 4 (plate and
 * one colour block), lowest 2 (one colour block).
 */
export function logoMark(
  brand: Brand,
  sink: DecalSink,
  at: Placement,
  size: number,
  detail: AnyDetail,
  opts: DecalOptions = {},
): void {
  const tier = tierOf(detail);
  const t = tones(brand, tier, opts);
  const plate = opts.plate ?? opts.lit !== true;
  const d = new Decals(at, tier);
  const h = size / 2;
  if (tier >= 4) {
    block(d, size * 0.7, size * 0.7, 0, 0, t.p);
  } else if (tier === 3) {
    if (plate) {
      block(d, size, size, 0, 0, t.plate);
    }
    block(d, size * 0.55, size * 0.55, 0, 0, t.p);
  } else {
    if (plate) {
      block(d, size, size, 0, 0, t.plate);
      if (tier === 0) {
        // Ultra: a thin keyline inside the plate edge.
        const o = size * 0.46;
        const w = size * 0.02;
        const line = t.p;
        d.poly(rect(-o, o - w, o, o), line);
        d.poly(rect(-o, -o, o, -o + w), line);
        d.poly(rect(-o, -o + w, -o + w, o - w), line);
        d.poly(rect(o - w, -o + w, o, o - w), line);
      }
    }
    const k = plate ? h * 0.8 : h;
    for (const piece of markPieces(brand.mark, tier <= 1)) {
      d.poly(
        piece.pts.map(([u, v]): Vec2 => [u * k, v * k]),
        roleColor(t, piece.role),
        piece.role === 'a' ? t.accentGroup : t.group,
      );
    }
  }
  d.flush(sink);
}
