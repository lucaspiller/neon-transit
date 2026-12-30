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
import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from './kit/build.ts';
import { AssetBuilder } from './kit/build.ts';
import type { Paint, Vec3 } from './kit/mesh.ts';
import { faceNormal, MeshData } from './kit/mesh.ts';
import { light, scale, srgb } from './palette.ts';
import { Random } from './random.ts';

// ---------------------------------------------------------------------------
// Brands

export const SECTORS = [
  'courier',
  'dairy',
  'grocery',
  'frozen',
  'cement',
  'construction',
  'water',
  'power',
  'lighting',
  'roads',
  'refuse',
  'transit',
  'telecom',
  'cafe',
  'pharmacy',
  'bank',
  'charging',
] as const;
export type Sector = (typeof SECTORS)[number];

/** Groups of sectors, for pickers that don't care which. */
export const SECTOR_GROUPS = {
  food: ['dairy', 'grocery', 'frozen'],
  building: ['cement', 'construction'],
  municipal: ['water', 'power', 'lighting', 'roads', 'refuse'],
  retail: ['cafe', 'pharmacy', 'bank', 'grocery'],
  advertiser: ['telecom', 'cafe', 'pharmacy', 'bank', 'charging', 'dairy', 'grocery', 'frozen'],
} as const satisfies Record<string, readonly Sector[]>;
export type SectorGroup = keyof typeof SECTOR_GROUPS;

export const MARK_KINDS = [
  'chevrons',
  'bars',
  'diamond',
  'ring',
  'sun',
  'crystal',
  'peaks',
  'blocks',
  'drop',
  'bolt',
  'sunburst',
  'road',
  'trefoil',
  'arch',
  'arcs',
  'cup',
  'cross',
  'pillars',
  'plug',
] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export type LiveryStyle = 'band' | 'stripe' | 'diagonal' | 'chevrons' | 'full';

export interface BrandPalette {
  /** Linear RGB colours. */
  readonly primary: Vec3;
  readonly secondary: Vec3;
  /** A neon-ish pick, used sparingly (edges, small marks). */
  readonly accent: Vec3;
  readonly ink: Vec3;
  /** Off-white, never pure white. */
  readonly paper: Vec3;
}

export interface Brand {
  readonly id: string;
  readonly name: string;
  readonly sector: Sector;
  readonly palette: BrandPalette;
  /** The same colours as sRGB hex (primary, secondary, accent). */
  readonly hex: readonly [number, number, number];
  readonly mark: MarkKind;
  readonly livery: { readonly style: LiveryStyle };
  /** What a slab side is painted before the livery goes on. */
  readonly bodyColor: Vec3;
}

interface BrandSpec {
  id: string;
  name: string;
  sector: Sector;
  colors: readonly [number, number, number];
  mark: MarkKind;
  style: LiveryStyle;
  ink?: number;
  paper?: number;
}

const SPECS: readonly BrandSpec[] = [
  // Couriers
  {
    id: 'karvo',
    name: 'KARVO',
    sector: 'courier',
    colors: [0xb8412f, 0x2b2f3a, 0xffb02e],
    mark: 'chevrons',
    style: 'chevrons',
  },
  {
    id: 'sparna',
    name: 'SPARNA',
    sector: 'courier',
    colors: [0x2d5b8a, 0xe3dfcf, 0x24e1ff],
    mark: 'bars',
    style: 'diagonal',
  },
  {
    id: 'zilvik',
    name: 'ZILVIK',
    sector: 'courier',
    colors: [0xd0662a, 0x2b2f3a, 0xffe08a],
    mark: 'diamond',
    style: 'full',
  },
  // Food
  {
    id: 'pienra',
    name: 'PIENRA',
    sector: 'dairy',
    colors: [0x3f78b5, 0xf2efe6, 0xb4ff2b],
    mark: 'ring',
    style: 'band',
  },
  {
    id: 'rudava',
    name: 'RUDAVA',
    sector: 'grocery',
    colors: [0x7a9a2e, 0xe7c14a, 0xff4a1c],
    mark: 'sun',
    style: 'stripe',
  },
  {
    id: 'ledura',
    name: 'LEDURA',
    sector: 'frozen',
    colors: [0x59a6c9, 0x1d3a5a, 0xff2bd6],
    mark: 'crystal',
    style: 'diagonal',
  },
  // Building
  {
    id: 'kalvex',
    name: 'KALVEX',
    sector: 'cement',
    colors: [0x6e7b88, 0xe0792b, 0xffb02e],
    mark: 'peaks',
    style: 'full',
  },
  {
    id: 'brukas',
    name: 'BRUKAS',
    sector: 'construction',
    colors: [0xa88f62, 0x2a2d31, 0xff9a3c],
    mark: 'blocks',
    style: 'chevrons',
  },
  // Municipal
  {
    id: 'vandra',
    name: 'VANDRA',
    sector: 'water',
    colors: [0x2f8fa3, 0xe6efec, 0x24e1ff],
    mark: 'drop',
    style: 'band',
  },
  {
    id: 'elkra',
    name: 'ELKRA',
    sector: 'power',
    colors: [0x3c4a8c, 0xe0c43c, 0xcfe6ff],
    mark: 'bolt',
    style: 'stripe',
  },
  {
    id: 'lukta',
    name: 'LUKTA',
    sector: 'lighting',
    colors: [0xe08a3a, 0x2a2624, 0xffd9a0],
    mark: 'sunburst',
    style: 'band',
  },
  {
    id: 'trasa',
    name: 'TRASA',
    sector: 'roads',
    colors: [0xe0b030, 0x23272b, 0xff4a1c],
    mark: 'road',
    style: 'chevrons',
  },
  {
    id: 'saubra',
    name: 'SAUBRA',
    sector: 'refuse',
    colors: [0x299e94, 0xbcbba7, 0xb4ff2b],
    mark: 'trefoil',
    style: 'full',
  },
  // Others
  {
    id: 'kursa',
    name: 'KURSA',
    sector: 'transit',
    colors: [0x9c2f5c, 0xf0efe8, 0xff5ab0],
    mark: 'arch',
    style: 'band',
  },
  {
    id: 'raida',
    name: 'RAIDA',
    sector: 'telecom',
    colors: [0x5b47b5, 0xd2c4ff, 0x24e1ff],
    mark: 'arcs',
    style: 'diagonal',
  },
  {
    id: 'ryta',
    name: 'RYTA',
    sector: 'cafe',
    colors: [0x7a4a32, 0xf0dcc0, 0xffa63d],
    mark: 'cup',
    style: 'stripe',
  },
  {
    id: 'medra',
    name: 'MEDRA',
    sector: 'pharmacy',
    colors: [0x2a8f4e, 0xe4eee4, 0xb4ff2b],
    mark: 'cross',
    style: 'band',
  },
  {
    id: 'verta',
    name: 'VERTA',
    sector: 'bank',
    colors: [0x2b2f3a, 0xc9a45c, 0xffd23c],
    mark: 'pillars',
    style: 'stripe',
  },
  {
    id: 'zapra',
    name: 'ZAPRA',
    sector: 'charging',
    colors: [0x2b2f3a, 0x24e1ff, 0xb4ff2b],
    mark: 'plug',
    style: 'diagonal',
  },
];

function makeBrand(spec: BrandSpec): Brand {
  const [p, s, a] = spec.colors;
  const palette: BrandPalette = {
    primary: srgb(p),
    secondary: srgb(s),
    accent: srgb(a),
    ink: srgb(spec.ink ?? 0x14161c),
    paper: srgb(spec.paper ?? 0xe6e2d3),
  };
  return {
    id: spec.id,
    name: spec.name,
    sector: spec.sector,
    palette,
    hex: spec.colors,
    mark: spec.mark,
    livery: { style: spec.style },
    bodyColor: spec.style === 'full' ? palette.primary : palette.paper,
  };
}

export const BRANDS: readonly Brand[] = SPECS.map(makeBrand);

export function brandById(id: string): Brand | undefined {
  return BRANDS.find((b) => b.id === id);
}

/** Every brand in a sector or group (or any of several). */
export function brandsIn(
  sectors: Sector | SectorGroup | readonly (Sector | SectorGroup)[],
): readonly Brand[] {
  const wanted = new Set<string>();
  for (const s of typeof sectors === 'string' ? [sectors] : sectors) {
    const group = (SECTOR_GROUPS as Record<string, readonly string[]>)[s];
    for (const g of group ?? [s]) {
      wanted.add(g);
    }
  }
  return BRANDS.filter((b) => wanted.has(b.sector));
}

/** A brand of the sector(s), chosen by the seed (same seed, same brand). Any brand if none match. */
export function brandFor(
  sectors: Sector | SectorGroup | readonly (Sector | SectorGroup)[],
  seed: number,
): Brand {
  const pool = brandsIn(sectors);
  const from = pool.length > 0 ? pool : BRANDS;
  const brand = from[new Random(seed).int(0, from.length - 1)];
  if (brand === undefined) {
    throw new Error('no brands');
  }
  return brand;
}

// ---------------------------------------------------------------------------
// Placement

/** Where a decal sits: `origin` is its centre; it reads along `right`, with `up` up; it faces right x up. */
export interface Placement {
  readonly origin: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  /** Which way along `right` a vehicle's front lies (1 or -1); chevrons and sweeps point that way. Default 1. */
  readonly forward?: 1 | -1;
}

const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** A decal at `origin` facing along `normal`, with `up` as its up (z by default). */
export function facing(origin: Vec3, normal: Vec3, up: Vec3 = [0, 0, 1]): Placement {
  return { origin, right: cross3(up, normal), up };
}

/** On a flank of a vehicle facing +x: `side` +1 is the +y flank (reads toward -x), -1 the -y flank. */
export function onSide(side: 1 | -1, halfWidth: number, x: number, z: number): Placement {
  return { ...facing([x, side * halfWidth, z], [0, side, 0]), forward: side > 0 ? -1 : 1 };
}

/** On the rear of a vehicle facing +x, at x (the rear face), y, z. */
export function onRear(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [-1, 0, 0]);
}

/** On the front of a vehicle facing +x. */
export function onFront(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [1, 0, 0]);
}

/** On a roof, reading toward +x (so it reads right from the vehicle's right-hand side). */
export function onTop(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [0, 0, 1], [1, 0, 0]);
}

/** On a wall or board facing +y, reading left to right for someone looking at it (billboards, shop fronts). */
export function onWall(x: number, y: number, z: number): Placement {
  return facing([x, y, z], [0, 1, 0]);
}

// ---------------------------------------------------------------------------
// Detail

export type BrandDetail = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';
type AnyDetail = BrandDetail | 'full' | 'medium';

/** 0 ultra, 1 high, 2 standard, 3 low, 4 lowest. */
function tierOf(detail: AnyDetail): number {
  switch (detail) {
    case 'ultra':
      return 0;
    case 'high':
    case 'full':
      return 1;
    case 'standard':
    case 'medium':
      return 2;
    case 'low':
      return 3;
    case 'lowest':
      return 4;
  }
}

/** Distance a decal stands proud of its surface, metres: more at range so it doesn't z-fight. */
const LIFT = [0.004, 0.004, 0.005, 0.008, 0.012] as const;

export interface DecalOptions {
  /** Mark: put it on a pale plate (default true unless lit). */
  readonly plate?: boolean;
  /** Emissive sign colours ('glow') instead of paint. */
  readonly lit?: boolean;
  /** Lit brightness multiplier (default 1: marks 4x, panels 1.5x). */
  readonly intensity?: number;
  /** Paint mode, high and up: the accent is a small glow. */
  readonly neon?: boolean;
  /** Wordmark colour (default ink, or paper when lit or on a full-colour body). */
  readonly color?: 'ink' | 'primary' | 'secondary' | 'accent' | 'paper';
}

/** Where decals go: an AssetBuilder, or a vehicle's own paint, rubber and glow meshes. */
export type DecalSink =
  AssetBuilder | { readonly paint: MeshData; readonly rubber: MeshData; readonly glow: MeshData };

type Group = 'paint' | 'rubber' | 'glow';
type Vec2 = readonly [number, number];

class Decals {
  readonly meshes: Record<Group, MeshData> = {
    paint: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };
  private layer = 0;

  private readonly at: Placement;
  private readonly tier: number;

  constructor(at: Placement, tier: number) {
    this.at = at;
    this.tier = tier;
  }

  /** A polygon in the decal's (u right, v up) metres, each one a little above the last. */
  poly(pts: readonly Vec2[], color: Vec3, group: Group = 'paint'): void {
    if (pts.length < 3) {
      return;
    }
    const { origin, right, up } = this.at;
    const normal = cross3(right, up);
    const lift = (LIFT[this.tier] ?? 0.012) * (1 + this.layer++ * 0.5);
    const world = pts.map(([u, v]): Vec3 => [
      origin[0] + right[0] * u + up[0] * v + normal[0] * lift,
      origin[1] + right[1] * u + up[1] * v + normal[1] * lift,
      origin[2] + right[2] * u + up[2] * v + normal[2] * lift,
    ]);
    const paint: Paint = { color };
    const mesh = this.meshes[group];
    const emit = (i: number, j: number, k: number): void => {
      const a = i;
      let b = j;
      let c = k;
      const zero: Vec3 = [0, 0, 0];
      const p = world[a] ?? zero;
      const q = world[b] ?? zero;
      const r = world[c] ?? zero;
      // Wind counter-clockwise seen from the front, whatever order the points came in.
      const n = faceNormal(p, q, r);
      if (n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2] < 0) {
        [b, c] = [c, b];
      }
      const uv = (m: number): readonly [number, number] => pts[m] ?? [0, 0];
      mesh.tri(world[a] ?? zero, world[b] ?? zero, world[c] ?? zero, paint, [uv(a), uv(b), uv(c)]);
    };
    if (pts.length <= 4) {
      for (let i = 1; i + 1 < pts.length; i++) {
        emit(0, i, i + 1);
      }
      return;
    }
    const contour = pts.map(([x, y]) => new Vector2(x, y));
    for (const f of ShapeUtils.triangulateShape(contour, [])) {
      emit(f[0] ?? 0, f[1] ?? 0, f[2] ?? 0);
    }
  }

  flush(sink: DecalSink): void {
    for (const group of ['paint', 'rubber', 'glow'] as const) {
      const mesh = this.meshes[group];
      if (mesh.vertexCount === 0) {
        continue;
      }
      if (sink instanceof AssetBuilder) {
        sink.add(group, mesh);
      } else {
        sink[group].append(mesh);
      }
    }
  }
}

/** A colour block in a colour: used by everything at low detail. */
function block(d: Decals, w: number, h: number, cu: number, cv: number, color: Vec3): void {
  d.poly(
    [
      [cu - w / 2, cv - h / 2],
      [cu + w / 2, cv - h / 2],
      [cu + w / 2, cv + h / 2],
      [cu - w / 2, cv + h / 2],
    ],
    color,
  );
}

/** Colours for a decal: paint, or lit signs. */
interface Tones {
  readonly p: Vec3;
  readonly s: Vec3;
  readonly a: Vec3;
  readonly plate: Vec3;
  readonly group: Group;
  readonly accentGroup: Group;
}

function luma(c: Vec3): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function tones(brand: Brand, tier: number, opts: DecalOptions): Tones {
  const { primary, secondary, accent, paper } = brand.palette;
  if (opts.lit === true) {
    const k = opts.intensity ?? 1;
    const main = luma(primary) > 0.06 ? primary : luma(secondary) > 0.06 ? secondary : accent;
    return {
      p: scale(main, 4 * k),
      s: scale(main === accent ? paper : accent, 4 * k),
      a: scale(paper, 3 * k),
      plate: scale(paper, k),
      group: 'glow',
      accentGroup: 'glow',
    };
  }
  return {
    p: primary,
    s: secondary,
    a: accent,
    plate: paper,
    group: 'paint',
    accentGroup: opts.neon === true && tier <= 1 ? 'glow' : 'paint',
  };
}

// ---------------------------------------------------------------------------
// Marks: pieces in a [-1, 1] square, drawn in the order given.

type Role = 'p' | 's' | 'a';
interface Piece {
  readonly role: Role;
  readonly pts: readonly Vec2[];
}

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const polar = (cx: number, cy: number, r: number, a: number): Vec2 => [
  cx + r * Math.cos(a),
  cy + r * Math.sin(a),
];
const disc = (cx: number, cy: number, r: number, n: number, a0 = 0): Vec2[] =>
  Array.from({ length: n }, (_, i) => polar(cx, cy, r, a0 + (2 * Math.PI * i) / n));
/** A thick line from a to b. */
const stroke = (a: Vec2, b: Vec2, w: number): Vec2[] => {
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
const arcBand = (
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

const P = (role: Role, pts: readonly Vec2[]): Piece => ({ role, pts });
const PI = Math.PI;

/** The pieces of a mark; `fine` (ultra, high) has the full drawing, else a simpler one. */
function markPieces(kind: MarkKind, fine: boolean): Piece[] {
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
  }
  return out;
}

/** The colour of a role in the tones. */
function roleColor(t: Tones, role: Role): Vec3 {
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

// ---------------------------------------------------------------------------
// Wordmark: a 5x7 dot-matrix face (the same layout at every detail; standard draws a block per letter), merged into rectangles.

const GLYPHS: Record<string, readonly string[]> = {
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
function glyphRects(rows: readonly string[]): [number, number, number, number][] {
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

const GLYPH_GAP = 1;

/** Cells wide the name is in the 5x7 face (with a one-cell gap between letters). */
function nameCells(name: string): number {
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

// ---------------------------------------------------------------------------
// Livery: the brand's style over a length x height rectangle centred on the placement.

function drawRect(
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
