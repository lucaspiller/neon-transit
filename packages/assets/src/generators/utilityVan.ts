import { Matrix4, ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { cylinder } from '../kit/shapes.ts';
import type { Brand } from '../brands.ts';
import { brandFor, liveryBand, logoMark, onSide, wordmark, wordmarkWidth } from '../brands.ts';
import { srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import {
  brightSilver,
  color,
  dark,
  glass,
  head,
  indicator,
  lamp,
  plastic,
  polygon,
  quad,
  reverse,
  silver,
  steel,
  tail,
  tyre,
} from './vektor.ts';

/*
 * Utility van: a crew-cab dropside pickup for the city's maintenance crews,
 * facing +X. A tapered cab on a flat working deck with low dropsides, a
 * ladder rack over the cab, an amber beacon bar, work lights, and a rear
 * tailgate in chevrons. Seeds vary the municipal livery, the rack, the beacon
 * and what rides in the bed (cones and toolboxes, a small crane, a cable reel).
 */

// ---------------------------------------------------------------------------
// Looks. The municipal brand (water, power, street lighting or roads) comes
// from the shared brands library; the rest is this van's own.
// ---------------------------------------------------------------------------

type Bed = 'cones' | 'crane' | 'reel' | 'tools';
type Rack = 'none' | 'rails' | 'ladder';
type Beacon = 'bar' | 'pods';

interface Look {
  readonly brand: Brand;
  readonly paint: Paint;
  readonly seam: Paint;
  readonly roof: Paint;
  readonly chevron: Paint;
  readonly bed: Bed;
  readonly rack: Rack;
  readonly beacon: Beacon;
  readonly toolbox: Paint;
  readonly bold: boolean;
  readonly gate: Paint;
}

const vinyl = (hex: number): Paint => {
  // Vinyl sits on the trim material, which darkens by 0.7.
  const c = srgb(hex);
  return { color: [c[0] / 0.7, c[1] / 0.7, c[2] / 0.7] };
};
const YELLOW = srgb(0xd1a91f);
const orange = color(0xc4561a);
const coneWhite = color(0xc9c6b8);
const alloy = color(0x7d868a);
const cable = color(0x1d2024);
const beaconAmber = lamp(0xffa21c, 2.4);
const beaconDim = lamp(0xff9a10, 1.2);
const flood = lamp(0xf2f4ff, 1.8);

function lookFor(seed: number): Look {
  const random = new Random(seed);
  const brand = brandFor(['water', 'power', 'lighting', 'roads'], seed);
  const shade = random.range(0.86, 1.1) + (seed % 11) * 0.004;
  // Fleets are colour-coded: most seeds wear the brand's colour with a white roof.
  const bold = seed % 3 !== 0;
  const base = bold ? brand.palette.primary : brand.bodyColor;
  const warm: Vec3 = bold ? [1, 1, 1] : [0.9, 0.87, 0.78];
  const body: Vec3 = [
    base[0] * shade * warm[0],
    base[1] * shade * warm[1],
    base[2] * shade * warm[2],
  ];
  const paper = brand.palette.paper;
  // Yellow and orange fleets get a red and white tailgate, so the chevrons do not blend in.
  const warmBody = bold && base[0] > 0.5 && base[2] < 0.15;
  const beds: readonly Bed[] = ['cones', 'crane', 'reel', 'tools'];
  const rackRoll = random.float();
  return {
    brand,
    paint: { color: body },
    seam: { color: [body[0] * 0.55, body[1] * 0.55, body[2] * 0.55] },
    roof: {
      color: bold
        ? [paper[0] * 0.9, paper[1] * 0.9, paper[2] * 0.9]
        : [body[0] * 1.12, body[1] * 1.12, body[2] * 1.12],
    },
    bold,
    chevron: warmBody || random.chance(0.5) ? vinyl(0xa62a22) : vinyl(0x15171a),
    gate: warmBody ? { color: [0.62, 0.6, 0.55] } : { color: YELLOW },
    bed: beds[seed % beds.length] ?? 'cones',
    rack: rackRoll < 0.25 ? 'none' : rackRoll < 0.6 ? 'rails' : 'ladder',
    beacon: random.chance(0.35) ? 'pods' : 'bar',
    toolbox: random.chance(0.5) ? color(0x6b7276) : color(0x9b4a1c),
  };
}

// ---------------------------------------------------------------------------
// Proportions: 5.4 m long, 1.86 m wide, a flat deck behind a crew cab.
// ---------------------------------------------------------------------------
const NOSE = 2.62;
const TAIL = -2.78;
const W = 0.93;
const SILL = 0.36;
const DECK = 1.04;
const BOARD = 0.4;
const CAB_REAR = -1.03;
const ROOF = 1.83;
const AXLES = [-1.68, 1.52] as const;
const WR = 0.37;

type P = readonly [number, number];

const BELT = 1.2;
const TUMBLE = 0.11;
const CROWN = 0.03;

const PROFILE_FULL: readonly P[] = [
  [TAIL, SILL],
  [TAIL, DECK],
  [CAB_REAR, DECK],
  [CAB_REAR, BELT],
  [CAB_REAR, 1.64],
  [-0.93, 1.78],
  [-0.3, ROOF],
  [0.7, ROOF],
  [1.04, 1.79],
  [1.42, 1.55],
  [1.66, 1.37],
  [1.84, BELT],
  [2.2, 1.16],
  [2.45, 1.11],
  [2.57, 1.06],
  [2.61, 0.99],
  [NOSE, 0.9],
  [NOSE, SILL],
];
const PROFILE_HIGH: readonly P[] = [
  [TAIL, SILL],
  [TAIL, DECK],
  [CAB_REAR, DECK],
  [CAB_REAR, BELT],
  [CAB_REAR, 1.64],
  [-0.9, 1.8],
  [0.95, ROOF],
  [1.5, 1.52],
  [1.84, BELT],
  [2.45, 1.09],
  [NOSE, 0.92],
  [NOSE, SILL],
];
const PROFILE_STANDARD: readonly P[] = [
  [TAIL, SILL],
  [TAIL, DECK],
  [CAB_REAR, DECK],
  [CAB_REAR, 1.68],
  [0.95, ROOF],
  [1.84, BELT],
  [2.3, 1.13],
  [NOSE, 0.92],
  [NOSE, SILL],
];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function at<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) throw new Error(`utilityVan: no item ${String(i)}`);
  return value;
}

/** The side profile swept across the width, chamfered along its edges by c. */
class Shell {
  readonly inset: P[] = [];
  readonly profile: readonly P[];
  readonly c: number;
  readonly tumble: number;
  readonly crown: number;
  constructor(profile: readonly P[], c: number, tumble = 0, crown = 0) {
    this.profile = profile;
    this.c = c;
    this.tumble = tumble;
    this.crown = crown;
    const segment = (i: number): P => {
      const [ax, az] = at(profile, i),
        [bx, bz] = at(profile, i + 1);
      const l = Math.hypot(bx - ax, bz - az);
      return [-(bz - az) / l, (bx - ax) / l];
    };
    for (let i = 0; i < profile.length; i++) {
      const n1 = i > 0 ? segment(i - 1) : segment(i);
      const n2 = i + 1 < profile.length ? segment(i) : n1;
      const mx = n1[0] + n2[0],
        mz = n1[1] + n2[1];
      const l = Math.hypot(mx, mz);
      const m: P = [mx / l, mz / l];
      const d = c / (m[0] * n1[0] + m[1] * n1[1]);
      const [px, pz] = at(profile, i);
      this.inset.push([px - m[0] * d, pz - m[1] * d]);
    }
  }
  /** Half the body's width at height z: full below the belt line, leaning in above it. */
  half(z: number): number {
    return W - this.tumble * clamp01((z - BELT) / (ROOF - BELT));
  }
  crownAt(z: number): number {
    return this.crown * clamp01((z - 1.7) / 0.1);
  }
  /** x on the windscreen's outline at height z. */
  xAtZ(z: number, segs: readonly number[]): number {
    for (const i of segs) {
      const [ax, az] = at(this.inset, i),
        [bx, bz] = at(this.inset, i + 1);
      if (z <= az && z >= bz) return ax + ((bx - ax) * (z - az)) / (bz - az);
    }
    return 0;
  }
  normal(i: number): P {
    const [ax, az] = at(this.profile, i),
      [bx, bz] = at(this.profile, i + 1);
    const l = Math.hypot(bx - ax, bz - az);
    return [-(bz - az) / l, (bx - ax) / l];
  }
  pt(i: number, t: number, y: number, out = 0): Vec3 {
    const [ax, az] = at(this.profile, i),
      [bx, bz] = at(this.profile, i + 1);
    const [nx, nz] = this.normal(i);
    return [ax + (bx - ax) * t + nx * out, y, az + (bz - az) * t + nz * out];
  }
  find(test: (a: P, b: P) => boolean): number {
    for (let i = 0; i + 1 < this.profile.length; i++)
      if (test(at(this.profile, i), at(this.profile, i + 1))) return i;
    return 0;
  }
  xAt(i: number, z: number): number {
    const [ax, az] = at(this.inset, i),
      [bx, bz] = at(this.inset, i + 1);
    return ax + ((bx - ax) * (z - az)) / (bz - az);
  }
  sweep(paint: (i: number) => [MeshData, Paint], body: MeshData): void {
    const c = this.c;
    const rib = (i: number): Vec3[] => {
      const [px, pz] = at(this.profile, i),
        [ix, iz] = at(this.inset, i);
      const h = this.half(pz),
        hi = this.half(iz);
      if (c <= 0)
        return [
          [px, -h, pz],
          [px, h, pz],
        ];
      const r: Vec3[] = [
        [ix, -hi, iz],
        [px, -h + c, pz],
      ];
      if (this.crown > 0) r.push([px, 0, pz + this.crownAt(pz)]);
      r.push([px, h - c, pz], [ix, hi, iz]);
      return r;
    };
    for (let i = 0; i + 1 < this.profile.length; i++) {
      const a = rib(i),
        b = rib(i + 1);
      const [mesh, p] = paint(i);
      for (let j = 0; j + 1 < a.length; j++) {
        const main = c === 0 || j === 1 || (this.crown > 0 && j === 2);
        quad(
          main ? mesh : body,
          [at(a, j), at(a, j + 1), at(b, j + 1), at(b, j)],
          p,
          [0.2, 0, 0.9],
        );
      }
    }
  }
  /** The flat side panels, with the wheel openings cut when `arch` is given. */
  sides(body: MeshData, paint: Paint, arch?: { r: number; n: number }): void {
    const belts: number[] = [];
    this.profile.forEach(([, z], i) => {
      if (z === BELT) belts.push(i);
    });
    const [iR = -1, iE = -1] = belts;
    const split = this.tumble > 0 && iR >= 0 && iE > iR;
    const outline: P[] = split
      ? [...this.inset.slice(0, iR + 1), ...this.inset.slice(iE)]
      : [...this.inset];
    if (arch)
      for (const x of [...AXLES].reverse()) {
        outline.push([x + arch.r, SILL]);
        for (let i = 0; i <= arch.n; i++) {
          const a = (i * Math.PI) / arch.n;
          outline.push([x + arch.r * Math.cos(a), WR + arch.r * Math.sin(a)]);
        }
        outline.push([x - arch.r, SILL]);
      }
    const panels = split ? [outline, this.inset.slice(iR, iE + 1)] : [outline];
    for (const panel of panels) {
      const tris = ShapeUtils.triangulateShape(
        panel.map(([x, z]) => new Vector2(x, z)),
        [],
      );
      for (const side of [-1, 1] as const)
        for (const tri of tris)
          polygon(
            body,
            tri.map((i): Vec3 => {
              const [x, z] = at(panel, i);
              return [x, side * this.half(z), z];
            }),
            paint,
            [0, 0, 0.9],
          );
    }
  }
}

// ---------------------------------------------------------------------------
// Small drawing helpers.
// ---------------------------------------------------------------------------

/** A plane facing along x (dir +1 forward, -1 back) at x. */
function face(
  mesh: MeshData,
  x: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
  dir = Math.sign(x),
): void {
  quad(
    mesh,
    [
      [x, y0, z0],
      [x, y1, z0],
      [x, y1, z1],
      [x, y0, z1],
    ],
    p,
    [x - dir, 0.0, (z0 + z1) / 2],
  );
}
/** A plane on side s (outward when `dir` is left at s), at W + out. */
function flank(
  mesh: MeshData,
  s: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  p: Paint,
  out = 0.004,
  y = W,
  dir = s,
): void {
  const yy = s * (y + out);
  quad(
    mesh,
    [
      [x0, yy, z0],
      [x1, yy, z0],
      [x1, yy, z1],
      [x0, yy, z1],
    ],
    p,
    [(x0 + x1) / 2, yy - dir, (z0 + z1) / 2],
  );
}
/** A plane on the cab's side, leaning in with the tumblehome: y follows `half(z)`. */
function cabFlank(
  mesh: MeshData,
  s: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  p: Paint,
  half: (z: number) => number,
  out = 0.004,
): void {
  const ya = s * (half(z0) + out),
    yb = s * (half(z1) + out);
  quad(
    mesh,
    [
      [x0, ya, z0],
      [x1, ya, z0],
      [x1, yb, z1],
      [x0, yb, z1],
    ],
    p,
    [(x0 + x1) / 2, 0, (z0 + z1) / 2],
  );
}
/** A horizontal plane facing up. */
function topFace(
  mesh: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: number,
  p: Paint,
): void {
  quad(
    mesh,
    [
      [x0, y0, z],
      [x1, y0, z],
      [x1, y1, z],
      [x0, y1, z],
    ],
    p,
    [(x0 + x1) / 2, (y0 + y1) / 2, z - 1],
  );
}
/** A closed-on-top tapered block: a bottom rectangle and a top one, no underside. */
function block(
  mesh: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
  inset = 0,
  underside = false,
): void {
  const lo = (x: number, y: number): Vec3 => [x, y, z0];
  const hi = (x: number, y: number): Vec3 => [
    x + (x === x0 ? inset : -inset),
    y + (y === y0 ? inset : -inset),
    z1,
  ];
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const centre: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = at(corners, i),
      [bx, by] = at(corners, (i + 1) % 4);
    quad(mesh, [lo(ax, ay), lo(bx, by), hi(bx, by), hi(ax, ay)], p, centre);
  }
  quad(
    mesh,
    corners.map(([x, y]) => hi(x, y)),
    p,
    centre,
  );
  if (underside)
    quad(
      mesh,
      corners.map(([x, y]) => lo(x, y)),
      p,
      centre,
    );
}

/** A tube from point to point as a thin cylinder. */
function rod(a: Vec3, b: Vec3, r: number, p: Paint, n: number): MeshData {
  return solidTube([a, b], r, p, n);
}

function mat(x: number, y: number, z: number, rx = 0, rz = 0): Matrix4 {
  const m = new Matrix4().makeTranslation(x, y, z);
  if (rz) m.multiply(new Matrix4().makeRotationZ(rz));
  if (rx) m.multiply(new Matrix4().makeRotationX(rx));
  return m;
}

// ---------------------------------------------------------------------------
// Wheels.
// ---------------------------------------------------------------------------

/** A wheel standing at x on side s, its outer face on the plane y = s * plane. */
function wheel(
  rubber: MeshData,
  metal: MeshData,
  x: number,
  s: number,
  plane: number,
  n: number,
  lv: number,
  treadWidth: number,
): void {
  const y = s * plane;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, WR + r * Math.sin(a)];
  const ring = (r: number, yy: number, count = n): Vec3[] =>
    Array.from({ length: count }, (_, i) => p(r, -Math.PI / 2 + (i * 2 * Math.PI) / count, yy));
  polygon(rubber, ring(WR, y), tyre, [x, 0, WR]);
  if (lv <= 3 && lv !== 3) {
    if (lv <= 1) polygon(metal, ring(0.23, y + s * 0.004), steel, [x, 0, WR]);
  }
  if (lv <= 1) polygon(metal, ring(0.12, y + s * 0.008, 6), brightSilver, [x, 0, WR]);
  if (treadWidth > 0)
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const c = -Math.PI / 2 + ((i + 1) * 2 * Math.PI) / n;
      quad(
        rubber,
        [
          p(WR, a),
          p(WR, c),
          p(WR, c, s * (plane - treadWidth)),
          p(WR, a, s * (plane - treadWidth)),
        ],
        tyre,
        [x, 0, WR],
      );
    }
}

/** Close-up wheel: tyre with a sidewall, a lipped steel rim, bolts and a hub. */
function ultraWheel(rubber: MeshData, metal: MeshData, x: number, s: number, plane: number): void {
  const n = 18;
  const y = s * plane;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, WR + r * Math.sin(a)];
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      rubber,
      [p(WR, a), p(WR, c), p(WR, c, s * (plane - 0.3)), p(WR, a, s * (plane - 0.3))],
      tyre,
      [x, 0, WR],
    );
    quad(rubber, [p(WR, a), p(WR, c), p(0.24, c, y + s * 0.012), p(0.24, a, y + s * 0.012)], tyre, [
      x,
      0,
      WR,
    ]);
    quad(
      metal,
      [
        p(0.24, a, y + s * 0.012),
        p(0.24, c, y + s * 0.012),
        p(0.2, c, y - s * 0.03),
        p(0.2, a, y - s * 0.03),
      ],
      silver,
      [x, 0, WR],
    );
    quad(
      metal,
      [
        p(0.2, a, y - s * 0.03),
        p(0.2, c, y - s * 0.03),
        p(0.09, c, y - s * 0.015),
        p(0.09, a, y - s * 0.015),
      ],
      steel,
      [x, 0, WR],
    );
  }
  const hub = Array.from({ length: 8 }, (_, i) => p(0.09, (i * 2 * Math.PI) / 8, y - s * 0.015));
  polygon(metal, hub, brightSilver, [x, 0, WR]);
  for (let i = 0; i < 6; i++) {
    const a = (i * 2 * Math.PI) / 6 + 0.3;
    const c = p(0.15, a, y - s * 0.034);
    polygon(
      rubber,
      [0, 1, 2].map((k): Vec3 => [
        c[0] + 0.022 * Math.cos(a + k * 2.1),
        c[1],
        c[2] + 0.022 * Math.sin(a + k * 2.1),
      ]),
      dark,
      [x, 0, WR],
    );
  }
}

// ---------------------------------------------------------------------------
// The van.
// ---------------------------------------------------------------------------

/**
 * Utility van: a crew-cab dropside pickup for the city's maintenance crews,
 * facing +X. Levels: ultra, high, standard, low, lowest.
 */
export function utilityVan(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const look = lookFor(seed);
  if (detail === 'low' || detail === 'lowest') return simpleVan(look, detail === 'low');
  const lv = detail === 'ultra' ? 0 : detail === 'high' ? 1 : 2;
  const ultra = lv === 0;
  const high = lv <= 1;
  const near = lv <= 2;
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;

  const profile = ultra ? PROFILE_FULL : high ? PROFILE_HIGH : PROFILE_STANDARD;
  const shell = new Shell(
    profile,
    ultra ? 0.1 : high ? 0.06 : 0,
    high ? TUMBLE : 0,
    ultra ? CROWN : 0,
  );
  const screens: number[] = [];
  const roofs: number[] = [];
  profile.forEach(([ax, az], i) => {
    const [, bz] = profile[i + 1] ?? [0, az];
    if (ax > 0.5 && az > BELT && bz < az - 0.1) screens.push(i);
    if (az > 1.77 && bz > 1.77) roofs.push(i);
  });
  const half = (z: number): number => shell.half(z);
  const deckSeg = 1;
  const archR = 0.44;
  const archN = ultra ? 10 : 4;
  const archs = high;
  const deckPaint = color(0x2a2f33);
  shell.sweep((i) => (i === deckSeg ? [rubber, deckPaint] : [body, look.paint]), body);
  shell.sides(body, look.paint, archs ? { r: archR, n: archN } : undefined);

  // Wheels. Arched levels sit inside the openings, the rest stand on the flank.
  const plane = archs ? W - 0.1 : W + 0.01;
  for (const s of sides)
    for (const x of AXLES) {
      if (ultra) ultraWheel(rubber, metal, x, s, plane);
      else if (lv === 1) wheel(rubber, metal, x, s, plane, 10, lv, 0);
      else wheel(rubber, metal, x, s, plane, 6, lv, 0);
      if (archs) {
        // The black wheelhouse liner.
        for (let i = 0; i < archN; i++) {
          const a = Math.PI - (i * Math.PI) / archN,
            c = Math.PI - ((i + 1) * Math.PI) / archN;
          const q = (angle: number, y: number, r = archR): Vec3 => [
            x + r * Math.cos(angle),
            s * y,
            WR + r * Math.sin(angle),
          ];
          quad(rubber, [q(a, W), q(c, W), q(c, W - 0.3), q(a, W - 0.3)], dark, [x, 0, WR]);
        }
      }
    }

  // Glazing: screen, door windows, back window.
  screens.forEach((seg, k) => {
    const t0 = k === 0 ? 0.08 : 0,
      t1 = k === screens.length - 1 ? 0.92 : 1;
    const yAt = (t: number): number => {
      const z = shell.pt(seg, t, 0)[2];
      return half(z) - shell.c - 0.07;
    };
    const y0 = yAt(t0),
      y1 = yAt(t1);
    quad(
      windows,
      [
        shell.pt(seg, t0, -y0, 0.004),
        shell.pt(seg, t0, y0, 0.004),
        shell.pt(seg, t1, y1, 0.004),
        shell.pt(seg, t1, -y1, 0.004),
      ],
      glass,
      [0.2, 0, 0.9],
    );
  });
  const belt = 1.27;
  const topZ = 1.69;
  const frontEdge = (z: number): number => shell.xAtZ(z, screens) - 0.09;
  const rearEdge = CAB_REAR + 0.1;
  const bPillar = 0.06;
  for (const s of sides) {
    const yb = s * (half(belt) + 0.006),
      yt = s * (half(topZ) + 0.006);
    const win = (x0: number, x1: number, x2: number, x3: number): Vec3[] => [
      [x0, yb, belt],
      [x1, yb, belt],
      [x2, yt, topZ],
      [x3, yt, topZ],
    ];
    if (near) {
      polygon(
        windows,
        win(frontEdge(belt), bPillar + 0.05, bPillar + 0.05, frontEdge(topZ)),
        glass,
        [0, 0, 0.9],
      );
      polygon(windows, win(bPillar - 0.05, rearEdge, rearEdge, bPillar - 0.05), glass, [0, 0, 0.9]);
    } else {
      polygon(
        windows,
        win(frontEdge(belt), rearEdge, rearEdge, frontEdge(topZ)),
        glass,
        [0, 0, 0.9],
      );
    }
  }
  if (near) face(windows, CAB_REAR - 0.004, -0.6, 0.6, 1.3, 1.62, glass);

  // Pale roof cap: a lighter panel on the cab roof so the shape reads from above.
  for (const seg of roofs) {
    const first = seg === roofs[0],
      last = seg === roofs[roofs.length - 1];
    const t0 = first ? 0.1 : 0,
      t1 = last ? 0.9 : 1;
    const m = half(ROOF) - 0.2;
    const edge = (t: number, y: number): Vec3 => {
      const [x, , z] = shell.pt(seg, t, 0);
      const up = shell.crownAt(z) * (1 - Math.abs(y) / (half(ROOF) - shell.c));
      return [x, y, z + up + 0.003];
    };
    const row = (t: number): Vec3[] =>
      shell.crown > 0 ? [edge(t, -m), edge(t, 0), edge(t, m)] : [edge(t, -m), edge(t, m)];
    const ra = row(t0),
      rb = row(t1);
    for (let j = 0; j + 1 < ra.length; j++)
      quad(body, [at(ra, j), at(ra, j + 1), at(rb, j + 1), at(rb, j)], look.roof, [0.2, 0, 0.9]);
  }

  // Front: grille set into the nose, recessed lamps, bumper with a dark valance.
  const gx = NOSE + 0.004;
  {
    face(rubber, gx, -0.5, 0.5, 0.58, 0.88, dark);
    if (ultra) {
      // Frame around the grille and a bezel behind each lamp.
      for (const z of [0.575, 0.885])
        face(metal, gx + 0.003, -0.52, 0.52, z - 0.015, z + 0.015, steel);
      for (const y of [-0.515, 0.515])
        face(metal, gx + 0.003, y - 0.015, y + 0.015, 0.58, 0.88, steel);
    }
    for (const s of sides) {
      if (ultra) face(rubber, gx + 0.003, s * 0.52, s * 0.88, 0.7, 0.92, dark);
      face(glow, gx + 0.008, s * 0.55, s * 0.85, 0.73, 0.89, head);
      if (near) face(glow, gx + 0.008, s * 0.55, s * 0.85, 0.6, 0.66, indicator(s));
    }
    if (high)
      for (const z of ultra ? [0.66, 0.74, 0.82] : [])
        face(metal, gx + 0.004, -0.42, 0.42, z - 0.012, z + 0.012, steel);
    const bx = NOSE + 0.045;
    if (high) {
      face(body, bx, -W, W, 0.46, 0.56, look.paint);
      face(rubber, bx, -W, W, SILL, 0.46, dark);
      topFace(body, NOSE, bx, -W, W, 0.56, look.paint);
      for (const s of sides) flank(rubber, s, 2.0, bx, SILL, 0.56, plastic, 0.01, W - 0.04);
    } else face(rubber, bx, -W, W, SILL, 0.52, plastic);
  }

  // Rear: tail lamp clusters, bumper, plate.
  {
    for (const s of sides) {
      face(glow, TAIL - 0.005, s * 0.66, s * 0.88, 0.7, 0.96, tail);
      if (near) {
        face(glow, TAIL - 0.005, s * 0.66, s * 0.88, 0.58, 0.66, indicator(s));
        face(glow, TAIL - 0.005, s * 0.42, s * 0.62, 0.62, 0.7, reverse);
      }
    }
    face(rubber, TAIL - 0.04, -W, W, SILL, 0.54, plastic);
    if (high)
      for (const s of sides)
        flank(rubber, s, TAIL - 0.04, -2.2, SILL, 0.54, plastic, 0.01, W - 0.04);
    if (near) face(metal, TAIL - 0.008, -0.22, 0.22, 0.58, 0.68, color(0xc4c6bc));
  }

  // Door seams and livery.
  if (near) {
    for (const s of sides) {
      cabFlank(body, s, 0.055, 0.075, SILL + 0.05, 1.7, look.seam, half);
      if (high) cabFlank(body, s, -0.97, -0.95, SILL + 0.05, 1.62, look.seam, half);
      if (high) cabFlank(body, s, 1.62, 1.64, 1.0, 1.27, look.seam, half);
      if (high) flank(rubber, s, 1.0, 1.12, 1.17, 1.2, dark, 0.012);
    }
  }
  if (high) {
    for (const s of sides) {
      // Sill step under the doors, and the handles.
      flank(rubber, s, -1.2, 1.05, SILL - 0.02, SILL + 0.1, plastic, 0.05, W);
      if (ultra) topFace(rubber, -1.2, 1.05, s * W, s * (W + 0.05), SILL + 0.1, plastic);
      flank(metal, s, 0.12, 0.3, 1.14, 1.18, brightSilver, 0.012);
      if (ultra) flank(metal, s, -0.2, -0.04, 1.14, 1.18, brightSilver, 0.012);
      // Flared arch lips.
      for (const x of AXLES)
        for (let i = 0; i < archN; i++) {
          const q = (a: number, r: number, y: number): Vec3 => [
            x + r * Math.cos(a),
            s * y,
            WR + r * Math.sin(a),
          ];
          const a = (i * Math.PI) / archN,
            c = ((i + 1) * Math.PI) / archN;
          const o = archR + 0.07,
            t = 0.035;
          quad(
            body,
            [q(a, archR, W + t), q(c, archR, W + t), q(c, o, W + t), q(a, o, W + t)],
            look.paint,
            [x, 0, WR],
          );
          if (ultra) {
            quad(body, [q(a, o, W), q(c, o, W), q(c, o, W + t), q(a, o, W + t)], look.paint, [
              x,
              s * W,
              WR,
            ]);
            quad(
              rubber,
              [q(a, archR, W), q(c, archR, W), q(c, archR, W + t), q(a, archR, W + t)],
              dark,
              [x + 2 * Math.cos((a + c) / 2), s * W, WR + 2 * Math.sin((a + c) / 2)],
            );
          }
        }
    }
  }
  livery(rubber, body, glow, look, lv);

  // Dropsides and tailgate.
  boards(body, rubber, look, lv);

  // Cab fittings: mirrors.
  if (high)
    for (const s of sides) {
      quad(
        metal,
        [
          [1.58, s * (W - 0.03), 1.3],
          [1.58, s * (W + 0.15), 1.34],
          [1.58, s * (W + 0.15), 1.52],
          [1.58, s * (W - 0.03), 1.52],
        ],
        dark,
        [1.9, s * W, 1.4],
      );
      if (ultra)
        quad(
          metal,
          [
            [1.58, s * (W - 0.03), 1.3],
            [1.58, s * (W + 0.15), 1.34],
            [1.58, s * (W + 0.15), 1.52],
            [1.58, s * (W - 0.03), 1.52],
          ],
          dark,
          [1.2, s * W, 1.4],
        );
    }

  roofGear(b, metal, rubber, glow, look, lv);
  bedGear(b, body, metal, rubber, look, lv);

  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

/** Municipal livery from the brands library: band and mark on the doors, mark and name on the dropsides. */
function livery(rubber: MeshData, body: MeshData, glow: MeshData, look: Look, lv: number): void {
  if (lv === 4) return;
  const sink = { paint: body, rubber, glow };
  const d = lv === 0 ? 'ultra' : lv === 1 ? 'high' : lv === 2 ? 'standard' : 'low';
  const { bold } = look;
  const ink = bold ? { color: 'paper' as const } : undefined;
  for (const s of [-1, 1] as const) {
    if (bold) {
      // On a colour body the band is a pale stripe with a thin dark line under it.
      flank(body, s, 0.05, 1.05, 0.6, 0.76, { color: look.brand.palette.paper }, 0.004, W);
      if (lv <= 1) flank(body, s, 0.05, 1.05, 0.55, 0.585, look.seam, 0.004, W);
    } else if (lv <= 3) liveryBand(look.brand, sink, onSide(s, W, 0.55, 0.7), 1.0, 0.22, d);
    if (lv <= 2)
      logoMark(look.brand, sink, onSide(s, W, 0.55, 1.0), 0.28, lv === 1 ? 'standard' : d);
    // Dropside: the name, then the mark, on a clean panel with a margin all round.
    if (lv === 0) {
      const room = 0.82;
      let h = 0.16;
      const w1 = wordmarkWidth(look.brand, h);
      if (w1 > room) h = (h * room) / w1;
      const z = DECK + 0.19;
      if (h >= 0.12) {
        const w = wordmarkWidth(look.brand, h);
        wordmark(look.brand, sink, onSide(s, W - 0.02, -2.55 + w / 2, z), h, d, ink);
        logoMark(look.brand, sink, onSide(s, W - 0.02, -2.55 + w + 0.27, z), 0.26, d);
      } else logoMark(look.brand, sink, onSide(s, W - 0.02, -2.0, z), 0.26, d);
    }
  }
}

/** Dropside boards, headboard cage and the chevron tailgate. */
function boards(body: MeshData, rubber: MeshData, look: Look, lv: number): void {
  const t = 0.05;
  const z0 = DECK,
    z1 = DECK + BOARD;
  const x0 = TAIL + 0.0,
    x1 = CAB_REAR + 0.03;
  const sides = [-1, 1] as const;
  for (const s of sides) {
    // Outer face, then (nearer levels) the top edge and the inner face.
    flank(body, s, x0, x1, z0, z1, look.paint, 0.0, W - 0.02);
    if (lv <= 3) topFace(body, x0, x1, s * (W - 0.02), s * (W - 0.02 - t), z1, look.paint);
    if (lv <= 2) flank(body, s, x0, x1, z0, z1, look.paint, 0.0, W - 0.02 - t, -s);
    if (lv <= 2) face(body, x1, s * (W - 0.02), s * (W - 0.02 - t), z0, z1, look.paint, 1);
    if (lv <= 1) face(body, x0, s * (W - 0.02), s * (W - 0.02 - t), z0, z1, look.paint, -1);
    // Rave rail and stake pockets.
    if (lv === 0) {
      flank(rubber, s, x0 + 0.1, x1 - 0.1, z0 + 0.365, z0 + 0.385, dark, 0.006, W - 0.02);
    }
  }
  // Tailgate (a board across the rear, yellow with chevrons).
  const tg = look.gate;
  const gate = TAIL - 0.004;
  face(body, gate, -(W - 0.02), W - 0.02, z0 + 0.0, z1, tg, -1);
  if (lv <= 3) topFace(body, TAIL, TAIL + t, -(W - 0.02), W - 0.02, z1, tg);
  if (lv <= 1) face(body, TAIL + t, -(W - 0.02), W - 0.02, z0, z1, tg, 1);
  // Headboard: the cab's rear wall with a dark top rail.
  if (lv <= 3)
    face(body, CAB_REAR + 0.03, -W + 0.1, W - 0.1, z0, z1, { color: look.seam.color }, 1);

  // Chevrons: a V of diagonal stripes pointing up on each half.
  if (lv <= 3) {
    const zb = z0 + 0.03,
      zt = z1 - 0.03;
    const lean = 0.17;
    const sw = lv <= 1 ? 0.085 : 0.12;
    const pitch = lv <= 1 ? 0.17 : lv === 2 ? 0.26 : 0.34;
    const maxY = W - 0.08;
    const gx = gate - 0.004;
    for (let y = lean; y + sw <= maxY + 0.0001; y += pitch)
      for (const s of sides) {
        quad(
          rubber,
          [
            [gx, s * y, zb],
            [gx, s * (y + sw), zb],
            [gx, s * (y + sw - lean), zt],
            [gx, s * (y - lean), zt],
          ],
          look.chevron,
          [gx + 1, 0, (zb + zt) / 2],
        );
      }
  }
}

/** The roof: beacon, ladder rack, work lights. */
function roofGear(
  b: AssetBuilder,
  metal: MeshData,
  rubber: MeshData,
  glow: MeshData,
  look: Look,
  lv: number,
): void {
  const sides = [-1, 1] as const;
  const top = ROOF + (lv === 0 ? 0.02 : 0);
  // Rack: two side rails, crossbars, and (for 'ladder') a ladder lying along it.
  const rackX0 = -0.92,
    rackX1 = 0.78;
  if (look.rack !== 'none' && lv <= 3) {
    const rz = top + 0.1;
    for (const s of sides) {
      topFace(metal, rackX0, rackX1, s * 0.6, s * 0.66, rz, alloy);
      if (lv <= 2) flank(metal, s, rackX0, rackX1, top - 0.02, rz, alloy, 0, 0.66, s);
    }
    if (look.rack === 'ladder' && lv <= 2) {
      const rails: number[] = [-0.3, 0.3];
      for (const y of rails)
        topFace(metal, rackX0 - 0.15, rackX1 + 0.55, y - 0.025, y + 0.025, rz + 0.06, silver);
      const rungs = lv <= 1 ? 4 : 3;
      for (let i = 0; i < rungs; i++) {
        const x = rackX0 - 0.1 + (i * (rackX1 - rackX0 + 0.5)) / (rungs - 1);
        topFace(metal, x - 0.02, x + 0.02, -0.3, 0.3, rz + 0.062, silver);
      }
    } else if (look.rack === 'ladder' && lv === 3) {
      topFace(metal, rackX0 - 0.15, rackX1 + 0.55, -0.3, 0.3, rz + 0.06, silver);
    } else if (lv <= 2) {
      for (const x of [rackX0, 0, rackX1])
        topFace(metal, x - 0.025, x + 0.025, -0.66, 0.66, rz, alloy);
    }
    // A long pipe in the rack for some.
    if (lv === 0 && look.rack === 'rails') {
      b.add(
        'metal',
        rod(
          [rackX0 - 0.1, 0.5, rz + 0.06],
          [rackX1 + 0.7, 0.5, rz + 0.06],
          0.05,
          color(0xc4561a),
          8,
        ),
      );
    }
  }

  // Beacon bar on the cab roof's front half.
  const bx = 0.5;
  const bz = top + (look.rack !== 'none' ? 0 : 0);
  if (look.beacon === 'bar') {
    const bw = 0.58;
    if (lv === 0) {
      for (const s of sides)
        b.add('metal', rod([bx, s * 0.3, bz], [bx, s * 0.3, bz + 0.05], 0.025, dark, 6));
      block(rubber, bx - 0.14, bx + 0.14, -bw, bw, bz + 0.05, bz + 0.1, dark, 0.0);
      // Lens segments with a tapered crown, in two amber tones.
      for (let i = 0; i < 6; i++) {
        const y0 = -bw + (i * 2 * bw) / 6 + 0.015,
          y1 = -bw + ((i + 1) * 2 * bw) / 6 - 0.015;
        block(
          glow,
          bx - 0.13,
          bx + 0.13,
          y0,
          y1,
          bz + 0.1,
          bz + 0.19,
          i % 2 ? beaconDim : beaconAmber,
          0.03,
          false,
        );
      }
    } else if (lv <= 3) {
      block(
        glow,
        bx - 0.12,
        bx + 0.12,
        -bw + 0.02,
        bw - 0.02,
        bz,
        bz + 0.13,
        beaconAmber,
        lv <= 1 ? 0.04 : 0.0,
      );
    } else {
      topFace(glow, bx - 0.12, bx + 0.12, -bw, bw, bz + 0.12, beaconAmber);
    }
  } else if (lv <= 4) {
    // Two rotating pods at the cab's corners.
    for (const s of sides) {
      if (lv === 0) {
        b.add(
          'glow',
          cylinder(0.09, 0.14, beaconAmber, 10, 0.06),
          mat(bx + 0.45, s * 0.55, bz + 0.05),
        );
        b.add('rubber', cylinder(0.11, 0.05, dark, 10), mat(bx + 0.45, s * 0.55, bz));
      } else if (lv <= 3) {
        block(
          glow,
          bx + 0.37,
          bx + 0.53,
          s * 0.47,
          s * 0.63,
          bz,
          bz + 0.15,
          beaconAmber,
          lv <= 1 ? 0.03 : 0,
        );
      } else {
        topFace(glow, bx + 0.37, bx + 0.53, s * 0.47, s * 0.63, bz + 0.12, beaconAmber);
      }
    }
  }

  // Work lights: white floods on the cab's rear edge, shining back over the bed.
  if (lv <= 3) {
    for (const s of sides) {
      const y0 = s * 0.4,
        y1 = s * 0.7;
      if (lv === 0) {
        block(
          rubber,
          CAB_REAR - 0.08,
          CAB_REAR + 0.02,
          Math.min(y0, y1),
          Math.max(y0, y1),
          top - 0.1,
          top - 0.02,
          dark,
          0,
          false,
        );
        face(glow, CAB_REAR - 0.082, y0, y1, top - 0.095, top - 0.03, flood, -1);
      } else face(glow, CAB_REAR - 0.04, y0, y1, top - 0.1, top - 0.03, flood, -1);
    }
  }
}

/** What rides in the bed: cones and toolboxes, a crane, or a cable reel. */
function bedGear(
  b: AssetBuilder,
  body: MeshData,
  metal: MeshData,
  rubber: MeshData,
  look: Look,
  lv: number,
): void {
  const z = DECK;
  const hot = look.toolbox;
  if (lv === 4) return;
  if (lv > 0) {
    bedLite(b, body, metal, rubber, look, lv);
    return;
  }
  if (look.bed === 'cones') {
    // A cluster of cones by the tailgate and a lidded toolbox against the headboard.
    const spots: [number, number][] = [
      [-2.45, 0.45],
      [-2.45, 0.0],
      [-2.0, 0.45],
      [-2.0, -0.45],
    ];
    const n = lv === 0 ? 4 : lv === 1 ? 4 : lv === 2 ? 3 : 1;
    spots.slice(0, n).forEach(([x, y]) => {
      if (lv <= 2) {
        b.add('paint', cylinder(0.13, 0.5, orange, lv === 0 ? 10 : 6, 0.035), mat(x, y, z));
        if (lv <= 1)
          b.add('paint', cylinder(0.105, 0.04, coneWhite, 8, 0.095), mat(x, y, z + 0.28));
        if (lv === 0) b.add('rubber', cylinder(0.16, 0.025, dark, 8), mat(x, y, z));
      } else block(body, x - 0.12, x + 0.12, y - 0.12, y + 0.12, z, z + 0.5, orange, 0.1);
    });
    if (lv <= 3) block(body, -1.5, -1.1, -0.38, 0.38, z, z + (lv <= 1 ? 0.3 : 0.28), hot, 0.0);
    if (lv <= 1) block(metal, -1.52, -1.08, -0.4, 0.4, z + 0.3, z + 0.33, alloy);
    if (lv === 0) {
      block(rubber, -1.35, -1.25, -0.08, 0.08, z + 0.33, z + 0.36, dark);
    }
  } else if (look.bed === 'tools') {
    // Two toolboxes along the dropsides, a coil of cable and a drum.
    for (const s of [-1, 1] as const) {
      if (lv <= 3)
        block(
          body,
          -2.2,
          -1.2,
          Math.min(s * 0.36, s * 0.84),
          Math.max(s * 0.36, s * 0.84),
          z,
          z + 0.3,
          hot,
          0.0,
        );
      if (lv <= 1)
        block(
          metal,
          -2.22,
          -1.18,
          Math.min(s * 0.34, s * 0.86),
          Math.max(s * 0.34, s * 0.86),
          z + 0.3,
          z + 0.33,
          alloy,
        );
    }
    if (lv <= 2) b.add('rubber', cylinder(0.2, 0.18, cable, lv === 0 ? 12 : 8), mat(-1.7, 0, z));
    if (lv === 0) {
      b.add('paint', cylinder(0.05, 0.26, orange, 6), mat(-2.35, 0, z));
      b.add('paint', cylinder(0.05, 0.26, orange, 6), mat(-2.5, 0.0, z));
    }
  } else if (look.bed === 'reel') {
    // A cable reel on its side: two flanges, a drum wound with cable, on a cradle.
    const rx = -1.9;
    const spin = Math.PI / 2;
    const rz = z + 0.35;
    if (lv <= 2) {
      const seg = lv === 0 ? 14 : lv === 1 ? 10 : 8;
      for (const s of [-1, 1] as const)
        b.add(
          'paint',
          cylinder(0.36, 0.04, color(0xb49a68), seg),
          mat(rx, s * 0.26, rz, s > 0 ? -spin : spin),
        );
      b.add('rubber', cylinder(0.24, 0.5, cable, seg), mat(rx, 0.25, rz, -spin));
      if (lv <= 1) {
        block(rubber, rx - 0.45, rx + 0.45, -0.38, -0.3, z, z + 0.04, dark);
        block(rubber, rx - 0.45, rx + 0.45, 0.3, 0.38, z, z + 0.04, dark);
      }
    } else if (lv === 3) block(body, rx - 0.36, rx + 0.36, -0.3, 0.3, z, z + 0.72, color(0x6a5a3a));
    if (lv <= 2) block(body, -1.5, -1.1, 0.35, 0.8, z, z + 0.28, hot, 0.0);
    if (lv === 0) block(metal, -1.52, -1.08, 0.33, 0.82, z + 0.28, z + 0.3, alloy);
  } else {
    // A small knuckle crane behind the cab: a column, a boom and a hook.
    const cx = -1.3;
    if (lv <= 3) block(body, cx - 0.22, cx + 0.22, -0.8 + 0.0, -0.3, z, z + 0.55, look.paint, 0.04);
    if (lv <= 1) block(body, cx - 0.22, cx + 0.22, -0.8, -0.3, z + 0.52, z + 0.58, look.seam, 0.0);
    const cy = -0.55;
    const a: Vec3 = [cx, cy, z + 0.6];
    const m: Vec3 = [cx - 0.5, cy + 0.15, z + 0.8];
    const e: Vec3 = [cx - 1.15, cy + 0.3, z + 0.62];
    if (lv <= 1) {
      b.add('metal', rod(a, m, 0.05, alloy, 6));
      b.add('metal', rod(m, e, 0.04, alloy, 6));
      b.add('rubber', rod(e, [e[0], e[1], e[2] - 0.5], 0.012, cable, 4));
      if (lv === 0)
        b.add('metal', cylinder(0.05, 0.08, color(0xc4561a), 6), mat(e[0], e[1], e[2] - 0.58));
      else
        block(
          metal,
          e[0] - 0.04,
          e[0] + 0.04,
          e[1] - 0.04,
          e[1] + 0.04,
          e[2] - 0.56,
          e[2] - 0.5,
          orange,
        );
    } else if (lv === 2) {
      b.add('metal', rod(a, m, 0.05, alloy, 4));
      b.add('metal', rod(m, e, 0.04, alloy, 4));
    } else {
      topFace(metal, cx - 1.1, cx - 0.1, cy - 0.04, cy + 0.34, z + 1.0, alloy);
    }
    // Stabiliser legs and a few cones for balance.
    if (lv <= 2) block(body, -2.5, -2.1, 0.45, 0.8, z, z + 0.28, hot, 0.0);
    if (lv <= 1) b.add('paint', cylinder(0.13, 0.5, orange, 6, 0.035), mat(-2.3, 0.15, z));
  }
}

/** The two far levels: a flat-sided silhouette with the colours and lamps that carry at distance. */
function simpleVan(look: Look, low: boolean): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const bed = 1.2;
  const profile: readonly P[] = low
    ? [
        [TAIL, SILL],
        [TAIL, bed],
        [CAB_REAR, bed],
        [CAB_REAR, 1.7],
        [0.95, ROOF],
        [1.86, 1.15],
        [NOSE, 1.0],
        [NOSE, SILL],
      ]
    : [
        [TAIL, SILL],
        [TAIL, bed],
        [CAB_REAR, bed],
        [-0.9, ROOF],
        [0.95, ROOF],
        [1.86, 1.15],
        [NOSE, SILL],
      ];
  const shell = new Shell(profile, 0);
  const gate = look.gate;
  shell.sweep(
    (i) => (i === 0 ? [body, gate] : i === 1 ? [rubber, color(0x2a2f33)] : [body, look.paint]),
    body,
  );
  shell.sides(body, look.paint);
  const screen = profile.length - 3;
  const inner = W - 0.07;
  quad(
    windows,
    [
      shell.pt(screen, 0.08, -inner, 0.004),
      shell.pt(screen, 0.08, inner, 0.004),
      shell.pt(screen, 0.92, inner, 0.004),
      shell.pt(screen, 0.92, -inner, 0.004),
    ],
    glass,
    [0.2, 0, 0.9],
  );
  const wy = W + 0.006;
  for (const s of [-1, 1] as const)
    quad(
      windows,
      [
        [shell.xAt(screen, 1.25) - 0.08, s * wy, 1.25],
        [-0.9, s * wy, 1.25],
        [-0.9, s * wy, 1.65],
        [shell.xAt(screen, 1.65) - 0.08, s * wy, 1.65],
      ],
      glass,
      [0, 0, 0.9],
    );
  for (const s of [-1, 1] as const) {
    for (const x of AXLES) wheel(rubber, metal, x, s, W + 0.01, low ? 5 : 4, 4, 0);
  }
  face(glow, NOSE + 0.006, -0.86, 0.86, 0.72, 0.9, head);
  face(glow, TAIL - 0.006, -0.88, 0.88, 0.7, 0.96, tail);
  if (low) {
    // Beacon, and a few cones in the bed.
    topFace(glow, 0.38, 0.62, -0.58, 0.58, ROOF + 0.02, beaconAmber);
    topFace(body, -2.5, -1.9, -0.4, 0.4, bed + 0.01, orange);
    const sink = { paint: body, rubber, glow };
    for (const s of [-1, 1] as const)
      liveryBand(look.brand, sink, onSide(s, W, 0.8, 0.84), 1.5, 0.22, 'low');
  }
  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

/** A four-sided cone: a pyramid standing on its base at (x, y, z). */
function pyramid(
  mesh: MeshData,
  x: number,
  y: number,
  z: number,
  h: number,
  r: number,
  p: Paint,
): void {
  const c: [number, number][] = [
    [x - r, y - r],
    [x + r, y - r],
    [x + r, y + r],
    [x - r, y + r],
  ];
  const apex: Vec3 = [x, y, z + h];
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = at(c, i),
      [bx, by] = at(c, (i + 1) % 4);
    polygon(mesh, [[ax, ay, z], [bx, by, z], apex], p, [x, y, z + h * 0.3]);
  }
}

/** An n-sided prism lying along y from y0 to y1, centred at (x, z), as flanges and drums. */
function drum(
  mesh: MeshData,
  x: number,
  y0: number,
  y1: number,
  z: number,
  r: number,
  n: number,
  p: Paint,
): void {
  const ring = (y: number): Vec3[] =>
    Array.from({ length: n }, (_, i): Vec3 => [
      x + r * Math.cos((i * 2 * Math.PI) / n + Math.PI / n),
      y,
      z + r * Math.sin((i * 2 * Math.PI) / n + Math.PI / n),
    ]);
  const a = ring(y0),
    c = ring(y1);
  const mid: Vec3 = [x, (y0 + y1) / 2, z];
  for (let i = 0; i < n; i++)
    quad(mesh, [at(a, i), at(a, (i + 1) % n), at(c, (i + 1) % n), at(c, i)], p, mid);
  polygon(mesh, a, p, mid);
  polygon(mesh, c, p, mid);
}

/** The bed's load at the nearer levels: a few simple shapes in place of the close-up fittings. */
function bedLite(
  b: AssetBuilder,
  body: MeshData,
  metal: MeshData,
  rubber: MeshData,
  look: Look,
  lv: number,
): void {
  const z = DECK;
  const hot = look.toolbox;
  const high = lv === 1;
  if (look.bed === 'cones') {
    const spots: [number, number][] = [
      [-2.5, 0.5],
      [-2.5, 0.0],
      [-2.5, -0.5],
      [-2.1, 0.3],
      [-2.1, -0.3],
    ];
    for (const [x, y] of spots.slice(0, 3)) pyramid(body, x, y, z, 0.5, 0.13, orange);
    block(body, -1.5, -1.1, -0.38, 0.38, z, z + 0.28, hot, 0);
    if (high) topFace(metal, -1.5, -1.1, -0.38, 0.38, z + 0.285, alloy);
  } else if (look.bed === 'tools') {
    for (const s of [-1, 1] as const) {
      block(
        body,
        -2.2,
        -1.2,
        Math.min(s * 0.36, s * 0.84),
        Math.max(s * 0.36, s * 0.84),
        z,
        z + 0.3,
        hot,
        0,
      );
      if (high)
        topFace(
          metal,
          -2.2,
          -1.2,
          Math.min(s * 0.34, s * 0.86),
          Math.max(s * 0.34, s * 0.86),
          z + 0.305,
          alloy,
        );
    }
    if (high) pyramid(body, -2.5, 0, z, 0.5, 0.13, orange);
    drum(rubber, -1.7, -0.2, 0.2, z + 0.2, 0.2, 6, cable);
  } else if (look.bed === 'reel') {
    if (high) {
      for (const s of [-1, 1] as const)
        drum(body, -1.9, s * 0.3, s * 0.34, z + 0.32, 0.32, 6, color(0xb49a68));
      drum(rubber, -1.9, -0.3, 0.3, z + 0.32, 0.22, 6, cable);
    } else drum(body, -1.9, -0.34, 0.34, z + 0.32, 0.31, 6, color(0xb49a68));
    block(body, -2.7, -2.3, 0.4, 0.8, z, z + 0.26, hot, 0);
  } else {
    const cx = -1.3;
    block(body, cx - 0.22, cx + 0.22, -0.8, -0.3, z, z + 0.55, look.paint, 0.04);
    const a: Vec3 = [cx, -0.55, z + 0.6];
    const m: Vec3 = [cx - 0.5, -0.4, z + 0.8];
    const e: Vec3 = [cx - 1.15, -0.25, z + 0.62];
    b.add('metal', rod(a, m, 0.05, alloy, 3));
    b.add('metal', rod(m, e, 0.04, alloy, 3));
    if (high) b.add('rubber', rod(e, [e[0], e[1], e[2] - 0.5], 0.012, cable, 3));
    block(body, -2.5, -2.1, 0.45, 0.8, z, z + 0.26, hot, 0);
  }
}
