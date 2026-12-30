import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import {
  brightSilver,
  color,
  curveGlassNormals,
  dark,
  glass,
  head,
  indicator,
  led,
  ledRing,
  pale,
  plastic,
  polygon,
  quad,
  red,
  reverse,
  silver,
  slat,
  smoothSurface,
  steel,
  tail,
  ultraWheel,
  wheel,
  wheelFar,
  WHEEL_R,
} from './vektor.ts';

/**
 * The Vektor van's paints: fleet colours for the city's delivery vans, kept
 * muted for the style bible's dark streets. sRGB hex.
 */
const PAINT_HEX = [
  0xc8c6bc, // fleet white
  0xc99a22, // post yellow
  0x7b7f82, // mid grey
  0x3e6a4b, // municipal green
  0x26395a, // dark blue
  0xa9aba5, // light grey
  0x4d5a63, // slate
  0xbdb8a6, // putty
] as const;
/** Livery colours for light paints, then for dark ones. */
const MARK_ON_LIGHT = [0x22345a, 0x2f5a3c, 0xb8401c] as const;
const MARK_ON_DARK = [0xd8d4c4, 0xc99a22, 0xd8d4c4] as const;
const orange = color(0xc0581c);

/** The palette's base colours, linear, before each seed's small shade shift. */
export function vektorVanPaints(): readonly Vec3[] {
  return PAINT_HEX.map((hex) => srgb(hex));
}

type Livery = 'plain' | 'stripe' | 'logo' | 'both';
type Logo = 'ring' | 'triangle' | 'bars' | 'diamond';

interface Look {
  readonly paint: Paint;
  readonly seam: Paint;
  readonly livery: Livery;
  readonly mark: Paint;
  readonly logo: Logo;
  readonly rack: 'none' | 'rails' | 'ladder';
  readonly rearWindows: boolean;
  /** Pale aero covers instead of silver ones. */
  readonly paleCovers: boolean;
}

function lookFor(seed: number, override?: Vec3): Look {
  const random = new Random(seed);
  const index = (((Math.trunc(seed) - 1) % PAINT_HEX.length) + PAINT_HEX.length) % PAINT_HEX.length;
  const hex = PAINT_HEX[index] ?? 0xc8c6bc;
  const base = srgb(hex);
  const shade = random.range(0.88, 1.1);
  const warm = random.range(-0.01, 0.01);
  const own: Vec3 = [base[0] * shade + warm, base[1] * shade, base[2] * shade - warm];
  const light = base[0] + base[1] + base[2] > 0.6;
  const liveries: readonly Livery[] = ['plain', 'stripe', 'logo', 'both'];
  const logos: readonly Logo[] = ['ring', 'triangle', 'bars', 'diamond'];
  const marks = light ? MARK_ON_LIGHT : MARK_ON_DARK;
  const livery = random.pick(liveries);
  const mark = random.pick(marks);
  const logo = random.pick(logos);
  const rackRoll = random.float();
  const vinyl = srgb(mark);
  const body: Vec3 = override ? [override[0], override[1], override[2]] : own;
  return {
    paint: { color: body },
    seam: { color: [body[0] * 0.6, body[1] * 0.6, body[2] * 0.6] },
    livery,
    // Vinyl on the trim material, which darkens by 0.7, so per-car paint tints never reach it.
    mark: { color: [vinyl[0] / 0.7, vinyl[1] / 0.7, vinyl[2] / 0.7] },
    logo,
    rack: rackRoll < 0.4 ? 'none' : rackRoll < 0.7 ? 'rails' : 'ladder',
    rearWindows: random.chance(0.55),
    paleCovers: random.chance(0.5),
  };
}

// Proportions: a 4.5 m short-bonnet panel van, facing +X.
const NOSE = 2.24;
const TAIL = -2.22;
const W = 0.9;
const SILL = 0.34;
const ROOF = 1.9;
const AXLES = [-1.42, 1.44] as const;
/** Wheels sit this much further out than on the hatch. */
const TRACK = 0.075;

type P = readonly [number, number];
/** Side profiles in (x, z), from the bottom of the rear doors over the roof to the bottom of the nose. */
const PROFILE_NEAR: readonly P[] = [
  [TAIL, SILL],
  [TAIL, 1.8],
  [TAIL + 0.06, 1.88],
  [1.04, ROOF],
  [1.17, 1.83],
  [1.78, 1.06],
  [1.87, 1.03],
  [2.2, 0.96],
  [NOSE, 0.9],
  [NOSE, SILL],
];
const PROFILE_STANDARD: readonly P[] = [
  [TAIL, SILL],
  [TAIL, 1.84],
  [1.1, ROOF],
  [1.78, 1.06],
  [2.2, 0.96],
  [NOSE, 0.9],
  [NOSE, SILL],
];
const PROFILE_FAR: readonly P[] = [
  [TAIL, SILL],
  [TAIL, ROOF],
  [1.12, ROOF],
  [1.8, 1.05],
  [NOSE, 0.93],
  [NOSE, SILL],
];

function at<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) throw new Error(`vektorVan: no item ${String(i)}`);
  return value;
}

/**
 * The van's shell: its side profile swept across the width, with a chamfer of
 * c along every edge where the sides meet the roof, screen, bonnet and ends.
 */
class Shell {
  readonly normals: P[] = [];
  readonly inset: P[] = [];
  readonly profile: readonly P[];
  readonly c: number;
  constructor(profile: readonly P[], c: number) {
    this.profile = profile;
    this.c = c;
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
      this.normals.push(m);
      this.inset.push([px - m[0] * d, pz - m[1] * d]);
    }
  }
  segmentNormal(i: number): P {
    const [ax, az] = at(this.profile, i),
      [bx, bz] = at(this.profile, i + 1);
    const l = Math.hypot(bx - ax, bz - az);
    return [-(bz - az) / l, (bx - ax) / l];
  }
  /** A point on segment i's main surface: t along it, at width y, pushed out by `out`. */
  pt(i: number, t: number, y: number, out = 0): Vec3 {
    const [ax, az] = at(this.profile, i),
      [bx, bz] = at(this.profile, i + 1);
    const [nx, nz] = this.segmentNormal(i);
    return [ax + (bx - ax) * t + nx * out, y, az + (bz - az) * t + nz * out];
  }
  /** The segment index where the profile runs from z0 or above down below z1. */
  find(test: (a: P, b: P) => boolean): number {
    for (let i = 0; i + 1 < this.profile.length; i++)
      if (test(at(this.profile, i), at(this.profile, i + 1))) return i;
    return 0;
  }
  /** x on the side panel's outline along segment i at height z. */
  xAt(i: number, z: number): number {
    const [ax, az] = at(this.inset, i),
      [bx, bz] = at(this.inset, i + 1);
    return ax + ((bx - ax) * (z - az)) / (bz - az);
  }
  sweep(body: MeshData, paint: (i: number) => [MeshData, Paint]): void {
    const c = this.c;
    const rib = (i: number): Vec3[] => {
      const [px, pz] = at(this.profile, i),
        [ix, iz] = at(this.inset, i);
      return c > 0
        ? [
            [ix, -W, iz],
            [px, -W + c, pz],
            [px, W - c, pz],
            [ix, W, iz],
          ]
        : [
            [px, -W, pz],
            [px, W, pz],
          ];
    };
    for (let i = 0; i + 1 < this.profile.length; i++) {
      const a = rib(i),
        b = rib(i + 1);
      const [mesh, p] = paint(i);
      for (let j = 0; j + 1 < a.length; j++) {
        const main = c === 0 || j === 1;
        quad(
          main ? mesh : body,
          [at(a, j), at(a, j + 1), at(b, j + 1), at(b, j)],
          p,
          [0.2, 0, 0.9],
        );
      }
    }
  }
  /** The flat side panels, cut around the wheels when `arches` is given. */
  sides(body: MeshData, paint: Paint, arches?: { r: number; n: number }): void {
    const outline: P[] = [...this.inset];
    if (arches)
      for (const x of [...AXLES].reverse()) {
        outline.push([x + arches.r, SILL]);
        for (let i = 0; i <= arches.n; i++) {
          const a = (i * Math.PI) / arches.n;
          outline.push([x + arches.r * Math.cos(a), WHEEL_R + arches.r * Math.sin(a)]);
        }
        outline.push([x - arches.r, SILL]);
      }
    const tris = ShapeUtils.triangulateShape(
      outline.map(([x, z]) => new Vector2(x, z)),
      [],
    );
    for (const side of [-1, 1] as const)
      for (const tri of tris)
        polygon(
          body,
          tri.map((i): Vec3 => {
            const [x, z] = at(outline, i);
            return [x, side * W, z];
          }),
          paint,
          [0, 0, 0.9],
        );
  }
}

/**
 * Vektor van: the brand's short-bonnet panel van for city deliveries, facing +X.
 * `override` replaces the body paint's vertex colour (the game passes white and
 * tints per car); trim, glass, lamps and the trade livery keep theirs.
 */
export function vektorVan(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  const look = lookFor(seed, override);
  if (detail === 'ultra') return vanUltra(look);
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const low = detail === 'low';
  const lowest = detail === 'lowest';
  const sides = [-1, 1] as const;
  const shell = new Shell(
    high ? PROFILE_NEAR : near ? PROFILE_STANDARD : PROFILE_FAR,
    near ? 0.04 : 0,
  );
  const last = shell.profile.length - 2;
  const screen = shell.find(([, az], [, bz]) => az > 1.5 && bz < 1.2);
  // The far levels' nose is the black grille itself.
  shell.sweep(body, (i) => (lowest && i === last ? [rubber, dark] : [body, look.paint]));
  shell.sides(body, look.paint);

  const face = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
      p,
      [x - Math.sign(x), 0, 0.9],
    );
  };
  const side = (
    mesh: MeshData,
    s: number,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    p: Paint,
    out = 0.004,
  ): void => {
    quad(
      mesh,
      [
        [x0, s * (W + out), z0],
        [x1, s * (W + out), z0],
        [x1, s * (W + out), z1],
        [x0, s * (W + out), z1],
      ],
      p,
      [0.5 * (x0 + x1), 0, 0.9],
    );
  };

  // Windscreen, cab windows, and the small rear-door windows.
  const inner = W - shell.c - 0.05;
  if (high)
    quad(
      rubber,
      [
        shell.pt(screen, 0.03, -inner - 0.025, 0.002),
        shell.pt(screen, 0.03, inner + 0.025, 0.002),
        shell.pt(screen, 0.97, inner + 0.025, 0.002),
        shell.pt(screen, 0.97, -inner - 0.025, 0.002),
      ],
      dark,
      [0.2, 0, 0.9],
    );
  quad(
    windows,
    [
      shell.pt(screen, 0.06, -inner, 0.004),
      shell.pt(screen, 0.06, inner, 0.004),
      shell.pt(screen, 0.94, inner, 0.004),
      shell.pt(screen, 0.94, -inner, 0.004),
    ],
    glass,
    [0.2, 0, 0.9],
  );
  for (const s of sides) {
    const outline: Vec3[] = [
      [0.7, s * (W + 0.006), 1.12],
      [shell.xAt(screen, 1.12) - 0.08, s * (W + 0.006), 1.12],
      [shell.xAt(screen, 1.7) - 0.08, s * (W + 0.006), 1.7],
      [0.7, s * (W + 0.006), 1.7],
    ];
    if (high)
      polygon(
        rubber,
        outline.map(([x, , z]): Vec3 => [
          x + (x > 1 ? 0.02 : -0.02),
          s * (W + 0.003),
          z + (z > 1.4 ? 0.02 : -0.02),
        ]),
        dark,
        [0, 0, 0.9],
      );
    polygon(windows, outline, glass, [0, 0, 0.9]);
  }
  if (near && look.rearWindows)
    for (const s of sides) face(windows, TAIL - 0.004, s * 0.1, s * 0.6, 1.28, 1.72, glass);

  // Wheels with aero covers.
  for (const s of sides)
    for (const x of AXLES) {
      if (near) wheel(rubber, metal, x, s, high ? 10 : 8, high, true, TRACK);
      else wheelFar(rubber, x, s, low ? 6 : 4, TRACK);
    }

  // Face: the brand's black grille with square lamps at its ends.
  const gx = NOSE + 0.004;
  if (!lowest) face(rubber, gx, -0.74, 0.74, 0.58, 0.9, dark);
  for (const s of sides) {
    if (high) face(metal, gx + 0.004, s * 0.425, s * 0.695, 0.635, 0.845, brightSilver);
    face(glow, gx + 0.008, s * 0.45, s * 0.67, 0.655, 0.825, head);
    if (near) face(glow, gx + 0.006, s * 0.705, s * 0.735, 0.66, 0.82, indicator(s));
  }
  if (high) {
    for (const z of [0.67, 0.74, 0.81])
      face(metal, gx + 0.006, -0.39, 0.39, z - 0.012, z + 0.012, slat);
    polygon(
      metal,
      [
        [gx + 0.01, -0.055, 0.795],
        [gx + 0.01, 0.055, 0.795],
        [gx + 0.01, 0, 0.7],
      ],
      brightSilver,
      [gx - 1, 0, 0.75],
    );
  }
  if (!lowest) face(glow, gx + 0.01, -0.68, 0.68, 0.545, 0.56, led);

  // Black box bumpers; high wraps them back to the arches.
  if (!lowest) {
    face(rubber, NOSE + 0.04, -0.93, 0.93, 0.33, 0.53, plastic);
    face(rubber, TAIL - 0.05, -0.93, 0.93, 0.33, 0.53, plastic);
  }
  if (high)
    for (const s of sides) {
      side(rubber, s, 1.86, NOSE + 0.04, 0.33, 0.53, plastic, 0.03);
      side(rubber, s, TAIL - 0.05, -1.84, 0.33, 0.53, plastic, 0.03);
    }
  if (near) {
    face(metal, NOSE + 0.045, -0.2, 0.2, 0.39, 0.47, pale);
    face(metal, TAIL - 0.007, 0.15, 0.55, 0.6, 0.7, pale);
  }

  // Rear: vertical lamp clusters in the corners, the door split and hinges.
  // The last level's tail lamps are one red band across the doors.
  if (lowest) face(glow, TAIL - 0.004, -0.84, 0.84, 0.8, 0.98, tail);
  else
    for (const s of sides) {
      face(glow, TAIL - 0.005, s * 0.66, s * 0.84, 0.8, 0.99, tail);
      if (near) {
        face(rubber, TAIL - 0.003, s * 0.64, s * 0.86, 0.56, 1.01, dark);
        face(glow, TAIL - 0.005, s * 0.66, s * 0.84, 0.7, 0.78, indicator(s));
        face(glow, TAIL - 0.005, s * 0.66, s * 0.84, 0.59, 0.67, reverse);
      }
      if (high)
        for (const z of [1.25, 1.62])
          face(rubber, TAIL - 0.006, s * 0.78, s * 0.86, z - 0.05, z + 0.05, dark);
    }
  if (near) face(rubber, TAIL - 0.004, -0.006, 0.006, SILL + 0.03, 1.84, dark);

  if (near) {
    // Sliding door on the kerb side and its rail; cab door seams.
    side(body, -1, -0.83, -0.82, SILL + 0.03, 1.78, look.seam);
    side(rubber, -1, -2.05, -0.86, 1.14, 1.17, dark);
    if (high) {
      side(body, -1, 0.55, 0.56, SILL + 0.03, 1.78, look.seam);
      for (const s of sides) side(body, s, 0.66, 0.67, SILL + 0.03, 1.78, look.seam);
      // Charge ring on the near-side quarter, and the battery skid's flank.
      side(glow, 1, 0.3, 0.42, 0.94, 1.06, ledRing, 0.012);
      for (const s of sides) side(rubber, s, -0.95, 0.95, 0.17, SILL, dark, -0.28);
      for (const s of sides) {
        side(rubber, s, 1.55, 1.63, 1.15, 1.42, plastic, 0.1);
      }
    }
    livery(rubber, look, high);
    if (look.rack !== 'none')
      for (const s of sides)
        quad(
          metal,
          [
            [-1.9, s * 0.66, ROOF + 0.07],
            [0.85, s * 0.66, ROOF + 0.07],
            [0.85, s * 0.72, ROOF + 0.07],
            [-1.9, s * 0.72, ROOF + 0.07],
          ],
          silver,
          [0, 0, 0],
        );
    if (high && look.rack === 'ladder')
      for (const x of [-1.6, -0.5, 0.6])
        quad(
          metal,
          [
            [x - 0.02, -0.72, ROOF + 0.075],
            [x + 0.02, -0.72, ROOF + 0.075],
            [x + 0.02, 0.72, ROOF + 0.075],
            [x - 0.02, 0.72, ROOF + 0.075],
          ],
          silver,
          [x, 0, 0],
        );
  }
  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

/** The trade livery, as vinyl: a band along the sides and a simple geometric mark on the cargo panel. */
function livery(body: MeshData, look: Look, detailed: boolean): void {
  const out = 0.005;
  for (const s of [-1, 1] as const) {
    const y = s * (W + out);
    const flat = (pts: readonly P[], p: Paint): void => {
      polygon(
        body,
        pts.map(([x, z]): Vec3 => [x, y, z]),
        p,
        [0, 0, 0.9],
      );
    };
    if (look.livery === 'stripe' || look.livery === 'both') {
      flat(
        [
          [TAIL + 0.07, 0.86],
          [1.75, 0.86],
          [1.75, 0.96],
          [TAIL + 0.07, 0.96],
        ],
        look.mark,
      );
      if (detailed)
        flat(
          [
            [TAIL + 0.07, 0.99],
            [1.7, 0.99],
            [1.7, 1.005],
            [TAIL + 0.07, 1.005],
          ],
          look.mark,
        );
    }
    if (look.livery === 'logo' || look.livery === 'both') {
      const cx = -1.12,
        cz = 1.46,
        r = 0.19;
      if (look.logo === 'ring' && detailed) {
        const n = 8;
        for (let i = 0; i < n; i++) {
          const a = (i * 2 * Math.PI) / n + Math.PI / 8,
            c = ((i + 1) * 2 * Math.PI) / n + Math.PI / 8;
          flat(
            [
              [cx + r * Math.cos(a), cz + r * Math.sin(a)],
              [cx + r * Math.cos(c), cz + r * Math.sin(c)],
              [cx + 0.6 * r * Math.cos(c), cz + 0.6 * r * Math.sin(c)],
              [cx + 0.6 * r * Math.cos(a), cz + 0.6 * r * Math.sin(a)],
            ],
            look.mark,
          );
        }
      } else if (look.logo === 'triangle')
        flat(
          [
            [cx - r, cz - 0.8 * r],
            [cx + r, cz - 0.8 * r],
            [cx, cz + r],
          ],
          look.mark,
        );
      else if (look.logo === 'bars' && detailed)
        for (let i = 0; i < 3; i++)
          flat(
            [
              [cx - r + 0.13 * i, cz - r],
              [cx - r + 0.13 * i + 0.09, cz - r],
              [cx - r + 0.13 * i + 0.09, cz - r + 0.15 + 0.11 * i],
              [cx - r + 0.13 * i, cz - r + 0.15 + 0.11 * i],
            ],
            look.mark,
          );
      else
        flat(
          [
            [cx, cz - r],
            [cx + r, cz],
            [cx, cz + r],
            [cx - r, cz],
          ],
          look.mark,
        );
    }
  }
}

/** Close-up van: side panels cut around the wheels, real lamp units and fittings. */
function vanUltra(look: Look): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const paint = look.paint;
  const sides = [-1, 1] as const;
  const shell = new Shell(PROFILE_NEAR, 0.05);
  const screen = shell.find(([, az], [, bz]) => az > 1.5 && bz < 1.2);
  const archR = 0.37,
    archN = 10;
  shell.sweep(body, () => [body, paint]);
  shell.sides(body, paint, { r: archR, n: archN });

  const addBox = (
    material: 'metal' | 'rubber' | 'paint' | 'glow',
    size: Vec3,
    pos: Vec3,
    p: Paint,
    bevel = 0,
  ): void => {
    b.add(material, box(...size, p, bevel), place(pos[0], pos[1], pos[2] - size[2] / 2));
  };
  const face = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
      p,
      [x - Math.sign(x), 0, 0.9],
    );
  };
  const side = (
    mesh: MeshData,
    s: number,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    p: Paint,
    out = 0.004,
  ): void => {
    quad(
      mesh,
      [
        [x0, s * (W + out), z0],
        [x1, s * (W + out), z0],
        [x1, s * (W + out), z1],
        [x0, s * (W + out), z1],
      ],
      p,
      [0.5 * (x0 + x1), 0, 0.9],
    );
  };

  // Wheel arches: black liners, a rolled lip, and the steel wheels under aero covers.
  for (const s of sides)
    for (const x of AXLES) {
      const start = body.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = Math.PI - (i * Math.PI) / archN,
          c = Math.PI - ((i + 1) * Math.PI) / archN;
        const p = (r: number, angle: number, y: number): Vec3 => [
          x + r * Math.cos(angle),
          s * y,
          WHEEL_R + r * Math.sin(angle),
        ];
        quad(
          rubber,
          [p(archR, a, W), p(archR, c, W), p(archR, c, W - 0.22), p(archR, a, W - 0.22)],
          dark,
          [x, 0, WHEEL_R],
        );
        quad(
          body,
          [
            p(archR, a, W + 0.003),
            p(archR, c, W + 0.003),
            p(archR + 0.035, c, W + 0.016),
            p(archR + 0.035, a, W + 0.016),
          ],
          paint,
          [x, 0, WHEEL_R],
        );
      }
      smoothSurface(body, start, body.vertexCount);
      quad(
        rubber,
        [
          [x - 0.47, s * (W - 0.03), SILL],
          [x + 0.47, s * (W - 0.03), SILL],
          [x + 0.47, s * (W - 0.03), 0.72],
          [x - 0.47, s * (W - 0.03), 0.72],
        ],
        dark,
        [x, 0, WHEEL_R],
      );
      ultraWheel(rubber, metal, x, s, look.paleCovers, true, TRACK);
    }

  // Windscreen with its seal and two wipers; cab side windows; rear-door windows.
  const inner = W - shell.c - 0.05;
  const screenQuad = (
    mesh: MeshData,
    y: number,
    t0: number,
    t1: number,
    out: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        shell.pt(screen, t0, -y, out),
        shell.pt(screen, t0, y, out),
        shell.pt(screen, t1, y, out),
        shell.pt(screen, t1, -y, out),
      ],
      p,
      [0.2, 0, 0.9],
    );
  };
  screenQuad(rubber, inner + 0.03, 0.03, 0.97, 0.002, dark);
  screenQuad(windows, inner, 0.065, 0.935, 0.005, glass);
  for (const y0 of [-0.62, 0.04])
    quad(
      rubber,
      [
        shell.pt(screen, 0.9, y0, 0.012),
        shell.pt(screen, 0.88, y0 + 0.5, 0.012),
        shell.pt(screen, 0.86, y0 + 0.5, 0.012),
        shell.pt(screen, 0.875, y0, 0.012),
      ],
      dark,
      [0.2, 0, 0.9],
    );
  for (const s of sides) {
    const win = (grow: number, out: number): Vec3[] => [
      [0.7 - grow, s * (W + out), 1.12 - grow],
      [shell.xAt(screen, 1.12 - grow) - 0.08 + grow, s * (W + out), 1.12 - grow],
      [shell.xAt(screen, 1.7 + grow) - 0.08 + grow, s * (W + out), 1.7 + grow],
      [0.7 - grow, s * (W + out), 1.7 + grow],
    ];
    polygon(rubber, win(0.025, 0.003), dark, [0, 0, 0.9]);
    polygon(windows, win(0, 0.007), glass, [0, 0, 0.9]);
  }
  for (const s of sides) {
    face(rubber, TAIL - 0.003, s * 0.08, s * 0.62, 1.26, 1.74, dark);
    face(
      look.rearWindows ? windows : body,
      TAIL - 0.006,
      s * 0.1,
      s * 0.6,
      1.28,
      1.72,
      look.rearWindows ? glass : paint,
    );
  }
  curveGlassNormals(windows);

  // Face: the bonnet edge over a full-width black grille, square lamps in
  // chamfered bezels at its ends, three bars, the chevron, and the cyan strip.
  const gx = NOSE + 0.004;
  face(rubber, gx, -0.74, 0.74, 0.58, 0.9, dark);
  for (const s of sides) {
    const yc = s * 0.56,
      zc = 0.74;
    const bezel = (hw: number, hh: number, k: number, out: number): Vec3[] =>
      (
        [
          [-hw + k, -hh],
          [hw - k, -hh],
          [hw, -hh + k],
          [hw, hh - k],
          [hw - k, hh],
          [-hw + k, hh],
          [-hw, hh - k],
          [-hw, -hh + k],
        ] as const
      ).map(([dy, dz]): Vec3 => [gx + out, yc + dy, zc + dz]);
    const outer = bezel(0.135, 0.105, 0.025, 0.018),
      lens = bezel(0.112, 0.083, 0.02, 0.01),
      base = bezel(0.135, 0.105, 0.025, 0);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      quad(metal, [at(base, i), at(base, j), at(outer, j), at(outer, i)], silver, [
        gx - 0.3,
        yc,
        zc,
      ]);
      quad(metal, [at(outer, i), at(outer, j), at(lens, j), at(lens, i)], brightSilver, [
        gx - 0.3,
        yc,
        zc,
      ]);
    }
    polygon(glow, bezel(0.112, 0.083, 0.02, 0.008), head, [gx - 1, yc, zc]);
    face(rubber, gx + 0.011, yc - 0.112, yc + 0.112, zc - 0.006, zc + 0.006, slat);
    face(glow, gx + 0.003, s * 0.705, s * 0.735, 0.66, 0.82, indicator(s));
    // The indicator wraps round the corner chamfer.
    const corner = (t: number, z: number): Vec3 => [
      NOSE - shell.c * (1 - t) + 0.003,
      s * (W - shell.c * t + 0.003),
      z,
    ];
    quad(
      glow,
      [corner(0.15, 0.66), corner(0.85, 0.66), corner(0.85, 0.82), corner(0.15, 0.82)],
      indicator(s),
      [1.5, 0, 0.75],
    );
  }
  for (const z of [0.67, 0.74, 0.81]) {
    face(metal, gx + 0.014, -0.39, 0.39, z - 0.012, z + 0.012, slat);
    quad(
      metal,
      [
        [gx, -0.39, z + 0.012],
        [gx + 0.014, -0.39, z + 0.012],
        [gx + 0.014, 0.39, z + 0.012],
        [gx, 0.39, z + 0.012],
      ],
      silver,
      [gx, 0, 0],
    );
  }
  {
    const tri = (k: number, out: number): Vec3[] => [
      [gx + out, -0.055 * k, 0.775 + 0.035 * k],
      [gx + out, 0.055 * k, 0.775 + 0.035 * k],
      [gx + out, 0, 0.775 - 0.06 * k],
    ];
    const outer = tri(1, 0.022),
      inner = tri(0.45, 0.024);
    polygon(rubber, tri(1.15, 0.019), dark, [gx - 1, 0, 0.75]);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      quad(metal, [at(outer, i), at(outer, j), at(inner, j), at(inner, i)], brightSilver, [
        gx - 1,
        0,
        0.75,
      ]);
    }
  }
  addBox('rubber', [0.024, 1.4, 0.03], [gx + 0.012, 0, 0.552], dark);
  face(glow, gx + 0.025, -0.68, 0.68, 0.545, 0.559, led);

  // Black box bumpers, wrapped back to the arches; the rear one has a step.
  const plate = (x: number, y: number, z: number): void => {
    const d = Math.sign(x);
    face(metal, x, y - 0.2, y + 0.2, z - 0.05, z + 0.05, pale);
    for (let i = 0; i < 6; i++) {
      const yy = y - 0.15 + 0.06 * i;
      face(rubber, x + d * 0.003, yy - 0.014, yy + 0.014, z - 0.022, z + 0.022, dark);
    }
  };
  for (const d of [-1, 1] as const) {
    const x = d > 0 ? NOSE + 0.035 : TAIL - 0.04;
    addBox('rubber', [0.13, 1.86, 0.2], [x, 0, 0.43], plastic, 0.025);
    addBox('rubber', [0.03, 1.66, 0.035], [x + d * 0.066, 0, 0.39], dark);
    for (const s of sides) {
      const x0 = d > 0 ? 1.86 : -1.84,
        x1 = d > 0 ? NOSE : TAIL;
      addBox(
        'rubber',
        [Math.abs(x1 - x0), 0.04, 0.19],
        [(x0 + x1) / 2, s * (W + 0.015), 0.43],
        plastic,
      );
      // Side markers: amber at the front, red at the back.
      side(
        glow,
        s,
        (x0 + x1) / 2 - 0.035,
        (x0 + x1) / 2 + 0.035,
        0.44,
        0.465,
        d > 0 ? indicator(s) : tail,
        0.036,
      );
    }
  }
  plate(NOSE + 0.102, 0, 0.45);
  addBox('metal', [0.11, 0.8, 0.014], [TAIL - 0.06, 0, 0.537], silver);

  // Rear doors: a split, hinges, a handle, the plate, corner lamp clusters and a high brake light.
  face(rubber, TAIL - 0.004, -0.006, 0.006, SILL + 0.03, 1.84, dark);
  for (const s of sides) {
    for (const z of [1.2, 1.62]) {
      addBox('rubber', [0.03, 0.09, 0.1], [TAIL - 0.015, s * 0.82, z], dark);
      addBox('metal', [0.034, 0.02, 0.11], [TAIL - 0.017, s * 0.86, z], steel);
    }
    const tx = TAIL - 0.004;
    face(rubber, tx, s * 0.62, s * 0.865, 0.55, 1.02, dark);
    face(metal, tx - 0.002, s * 0.64, s * 0.845, 0.8, 1.0, red);
    for (let i = 0; i < 3; i++)
      face(glow, tx - 0.005, s * 0.65, s * 0.835, 0.81 + 0.064 * i, 0.86 + 0.064 * i, tail);
    face(glow, tx - 0.004, s * 0.64, s * 0.845, 0.69, 0.78, indicator(s));
    face(glow, tx - 0.004, s * 0.64, s * 0.845, 0.58, 0.67, reverse);
  }
  addBox('metal', [0.03, 0.16, 0.03], [TAIL - 0.02, 0.12, 1.06], brightSilver);
  plate(TAIL - 0.006, 0.35, 0.68);
  face(glow, TAIL - 0.005, -0.15, 0.15, 1.79, 1.815, tail);

  // Sides: cab door and sliding door seams, the slide rail, handles, mirrors.
  for (const s of sides) {
    side(body, s, 0.665, 0.675, SILL + 0.04, 1.8, look.seam, 0.002);
    side(
      body,
      s,
      shell.xAt(screen, 1.0) - 0.06,
      shell.xAt(screen, 1.0) - 0.05,
      0.75,
      1.02,
      look.seam,
      0.002,
    );
    side(body, s, 0.665, shell.xAt(screen, 1.0) - 0.05, 0.745, 0.755, look.seam, 0.002);
    addBox('rubber', [0.15, 0.025, 0.035], [0.84, s * (W + 0.008), 1.04], dark);
    addBox('rubber', [0.1, 0.14, 0.035], [1.6, s * (W + 0.06), 1.24], dark);
    addBox('rubber', [0.07, 0.06, 0.26], [1.58, s * (W + 0.14), 1.32], plastic, 0.012);
  }
  side(body, -1, 0.555, 0.565, SILL + 0.04, 1.8, look.seam, 0.002);
  side(body, -1, -0.825, -0.815, SILL + 0.04, 1.8, look.seam, 0.002);
  side(body, -1, -0.825, 0.565, 1.795, 1.805, look.seam, 0.002);
  addBox('rubber', [1.2, 0.03, 0.04], [-1.45, -(W + 0.012), 1.155], dark);
  addBox('rubber', [1.38, 0.025, 0.03], [-0.13, -(W + 0.01), SILL + 0.02], dark);
  addBox('rubber', [0.16, 0.025, 0.035], [0.42, -(W + 0.008), 1.06], dark);
  for (const s of sides) side(body, s, -2.12, -2.11, SILL + 0.04, 1.8, look.seam, 0.002);
  livery(rubber, look, true);

  // Retrofit: a bolt-on charge socket with a lit ring, an orange high-voltage
  // conduit down to the battery skid, and the skid itself under the floor.
  {
    const sx = 0.36,
      sz = 1.0,
      sy = W + 0.032;
    addBox('metal', [0.18, 0.03, 0.16], [sx, W + 0.015, sz], steel, 0.006);
    const ring = (r: number, y: number): Vec3[] =>
      Array.from({ length: 8 }, (_, i): Vec3 => {
        const a = (i * Math.PI) / 4 + Math.PI / 8;
        return [sx + r * Math.cos(a), y, sz + r * Math.sin(a)];
      });
    const o = ring(0.052, sy),
      n = ring(0.037, sy);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      quad(glow, [at(o, i), at(o, j), at(n, j), at(n, i)], ledRing, [sx, 0, sz]);
    }
    polygon(rubber, ring(0.037, sy + 0.001), dark, [sx, 0, sz]);
    addBox('rubber', [0.04, 0.024, 0.58], [sx - 0.04, W + 0.012, 0.62], orange);
  }
  addBox('rubber', [1.9, 1.24, 0.16], [-0.02, 0, 0.255], dark, 0.02);
  for (const x of [-0.75, -0.25, 0.25, 0.75])
    addBox('metal', [0.05, 1.27, 0.03], [x, 0, 0.2], steel);

  // Roof: pressed ribs, then roof rails or a ladder rack with a rear roller.
  for (const x of [-1.5, -0.7, 0.1])
    addBox('paint', [0.06, 1.5, 0.014], [x, 0, ROOF + 0.007], paint);
  if (look.rack === 'rails')
    for (const s of sides)
      b.add(
        'metal',
        solidTube(
          [
            [-1.95, s * 0.7, ROOF + 0.005],
            [-1.85, s * 0.7, ROOF + 0.07],
            [0.8, s * 0.7, ROOF + 0.07],
            [0.9, s * 0.7, ROOF + 0.005],
          ],
          0.02,
          silver,
          5,
        ),
      );
  else if (look.rack === 'ladder') {
    for (const s of sides) {
      addBox('metal', [2.9, 0.045, 0.04], [-0.55, s * 0.74, ROOF + 0.1], silver);
      for (const x of [-1.85, -0.55, 0.75])
        addBox('rubber', [0.06, 0.05, 0.08], [x, s * 0.74, ROOF + 0.04], dark);
    }
    for (const x of [-1.9, -1.25, -0.6, 0.05, 0.7])
      addBox('metal', [0.04, 1.44, 0.03], [x, 0, ROOF + 0.105], steel);
    b.add(
      'metal',
      solidTube(
        [
          [TAIL + 0.04, -0.62, ROOF + 0.14],
          [TAIL + 0.04, 0.62, ROOF + 0.14],
        ],
        0.03,
        dark,
        6,
      ),
    );
  }

  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}
