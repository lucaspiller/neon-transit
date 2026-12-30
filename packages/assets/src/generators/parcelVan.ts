import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import type { Brand } from '../brands.ts';
import type { Placement } from '../brands.ts';
import { brandFor, brandsIn, facing, livery, logoMark, onRear, wordmark } from '../brands.ts';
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
  plastic,
  polygon,
  quad,
  reverse,
  silver,
  smoothSurface,
  steel,
  tail,
  tyre,
} from './vektor.ts';

/**
 * Parcel van: a tall, walk-in, forward-control step van for courier fleets,
 * facing +X. A smooth box with rounded corners, an upright split windscreen,
 * a sliding door on the kerb side (-y, right-hand traffic), a rear roller
 * shutter and a bolt-on charge socket in the nose.
 */

// ---------------------------------------------------------------------------
// Livery: a courier brand from the shared brands library, plus a few seeded
// proportions. Swapping brand sources only touches `liveryFor`.
// ---------------------------------------------------------------------------

interface Look {
  readonly brand: Brand;
  /** The brand's body colour with a small per-seed shade shift. */
  readonly primary: Vec3;
  readonly roofVent: number;
  readonly red: boolean;
}

function liveryFor(seed: number): Look {
  const random = new Random(seed);
  const couriers = brandsIn('courier');
  const base = couriers[(seed - 1) % couriers.length] ?? brandFor('courier', seed);
  // Every other lap through the couriers, KARVO swaps to a red body with white chevrons.
  const redKarvo = base.id === 'karvo' && Math.floor((seed - 1) / couriers.length) % 2 === 1;
  const brand: Brand = redKarvo
    ? {
        ...base,
        bodyColor: base.palette.primary,
        palette: { ...base.palette, primary: base.palette.paper, secondary: base.palette.paper },
      }
    : base;
  const shade = random.range(0.94, 1.05);
  const c = brand.bodyColor;
  return {
    brand,
    primary: [c[0] * shade, c[1] * shade, c[2] * shade],
    roofVent: random.range(-1.4, -0.4),
    red: redKarvo,
  };
}

// ---------------------------------------------------------------------------
// Proportions: about 5.9 m long, 2.1 m wide, 2.8 m tall.
// ---------------------------------------------------------------------------

const TAIL = -2.9;
const NOSE = 2.965;
const W = 1.05;
const SILL = 0.42;
const ROOF = 2.8;
const WR = 0.38;
const AXLES = [-1.6, 2.1] as const;
const ARCH = 0.47;
/** Tyre outer face, and tyre width. */
const TYRE_Y = 0.985;
const TYRE_W = 0.24;
/** Cab door: x range of the sliding door and its glass. */
const DOOR0 = 0.58;
const DOOR1 = 1.56;

/** The side wall leans in as it rises: half-width at height z. */
const TUMBLE = 0.028;
const wallY = (z: number): number => W - TUMBLE * Math.max(0, z - SILL);

type P = readonly [number, number];
const LEVELS = { lowest: 0, low: 1, standard: 2, high: 3, ultra: 4 } as const;

function at<T>(list: readonly T[], i: number): T {
  const value = list[i];
  if (value === undefined) throw new Error(`parcelVan: no item ${String(i)}`);
  return value;
}

/** A profile corner, rounded by a quadratic curve that starts `setback` before it. */
function rounded(
  corners: readonly (readonly [number, number, number])[],
  big: number,
  small: number,
): P[] {
  const out: P[] = [];
  corners.forEach(([x, z, setback], i) => {
    const prev = corners[i - 1];
    const next = corners[i + 1];
    const n = setback >= 0.15 ? big : small;
    if (prev === undefined || next === undefined || setback === 0 || n === 0) {
      out.push([x, z]);
      return;
    }
    const toward = (o: readonly number[]): P => {
      const dx = (o[0] ?? 0) - x,
        dz = (o[1] ?? 0) - z;
      const l = Math.hypot(dx, dz);
      return [dx / l, dz / l];
    };
    const a = toward(prev),
      b = toward(next);
    const p0: P = [x + a[0] * setback, z + a[1] * setback];
    const p1: P = [x + b[0] * setback, z + b[1] * setback];
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const u = 1 - t;
      out.push([
        u * u * p0[0] + 2 * u * t * x + t * t * p1[0],
        u * u * p0[1] + 2 * u * t * z + t * t * p1[1],
      ]);
    }
  });
  return out;
}

/** Side profile in (x, z): rear bottom, up and over the roof, down the windscreen and nose. */
function profileFor(big: number, small: number): P[] {
  return rounded(
    [
      [TAIL, SILL, 0],
      [TAIL, ROOF, 0.2],
      [2.74, ROOF, 0.36],
      [2.83, 1.3, 0.06],
      [NOSE, 0.92, 0.1],
      [NOSE, SILL, 0],
    ],
    big,
    small,
  );
}

/** The far levels' profile: the same silhouette in as few points as will do. */
const PROFILE_LOW: readonly P[] = [
  [TAIL, SILL],
  [TAIL, ROOF - 0.12],
  [TAIL + 0.12, ROOF],
  [2.5, ROOF],
  [2.78, 2.5],
  [2.83, 1.3],
  [NOSE, 0.92],
  [NOSE, SILL],
];
const PROFILE_LOWEST: readonly P[] = [
  [TAIL, SILL],
  [TAIL, ROOF],
  [2.55, ROOF],
  [2.83, 1.3],
  [NOSE, 0.92],
  [NOSE, SILL],
];

/**
 * The van's shell: the side profile swept across the width, every edge where
 * the sides meet the roof, screen and ends rolled with a quarter-round of
 * radius c in `k` steps.
 */
class Shell {
  readonly inset: P[] = [];
  readonly profile: readonly P[];
  readonly c: number;
  readonly k: number;
  constructor(profile: readonly P[], c: number, k: number) {
    this.profile = profile;
    this.c = c;
    this.k = k;
    const segment = (i: number): P => this.segmentNormal(i);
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
  /** The segment (from the front) whose z range holds z. */
  segAt(z: number): number {
    for (let i = this.profile.length - 2; i >= 0; i--) {
      const [, az] = at(this.profile, i),
        [, bz] = at(this.profile, i + 1);
      if (Math.min(az, bz) <= z && z <= Math.max(az, bz) && Math.abs(az - bz) > 0.05) return i;
    }
    return 0;
  }
  /** x on the side panel's outline along the front segments at height z. */
  xAt(z: number): number {
    for (let i = this.inset.length - 2; i >= 0; i--) {
      const [ax, az] = at(this.inset, i),
        [bx, bz] = at(this.inset, i + 1);
      if (Math.abs(az - bz) > 0.05 && z <= Math.max(az, bz) && z >= Math.min(az, bz))
        return ax + ((bx - ax) * (z - az)) / (bz - az);
    }
    return 0;
  }
  rib(i: number): Vec3[] {
    const { c, k } = this;
    const [px, pz] = at(this.profile, i),
      [ix, iz] = at(this.inset, i);
    const arc = (s: number): Vec3[] =>
      Array.from({ length: k + 1 }, (_, j): Vec3 => {
        const t = j / k;
        const u = 1 - t;
        const y = s * (u * u * wallY(iz) + 2 * u * t * wallY(pz) + t * t * (wallY(pz) - c));
        return [
          u * u * ix + 2 * u * t * px + t * t * px,
          y,
          u * u * iz + 2 * u * t * pz + t * t * pz,
        ];
      });
    if (c === 0)
      return [
        [px, -wallY(pz), pz],
        [px, wallY(pz), pz],
      ];
    return [...arc(-1), ...arc(1).reverse()];
  }
  sweep(body: MeshData, paint: (i: number) => [MeshData, Paint]): MeshData {
    const start = body.vertexCount;
    for (let i = 0; i + 1 < this.profile.length; i++) {
      const a = this.rib(i),
        b = this.rib(i + 1);
      const [mesh, p] = paint(i);
      for (let j = 0; j + 1 < a.length; j++)
        quad(mesh, [at(a, j), at(a, j + 1), at(b, j + 1), at(b, j)], p, [0, 0, 1.5]);
    }
    return Object.assign(body, { sweptFrom: start });
  }
  /** The flat side panels, cut around the wheels. */
  sides(body: MeshData, paint: Paint, arches: boolean, n: number): void {
    const outline: P[] = [...this.inset];
    if (arches) {
      const a0 = Math.asin((SILL - WR) / ARCH);
      for (const x of [...AXLES].reverse())
        for (let i = 0; i <= n; i++) {
          const a = a0 + (i * (Math.PI - 2 * a0)) / n;
          outline.push([x + ARCH * Math.cos(a), WR + ARCH * Math.sin(a)]);
        }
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
            return [x, side * wallY(z), z];
          }),
          paint,
          [0, 0, 1.5],
        );
  }
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

/** One parcel van, at any level of detail. */
export function parcelVan(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const L = LEVELS[detail];
  const look = liveryFor(seed);
  const paint: Paint = { color: look.primary };
  const seam: Paint = {
    color: [look.primary[0] * 0.55, look.primary[1] * 0.55, look.primary[2] * 0.55],
  };
  const aluminium = color(0xa9adab);
  const groove = color(0x30343a);

  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;

  const shellC = L >= 2 ? 0.2 : 0;
  const shell = new Shell(
    L === 4
      ? profileFor(6, 3)
      : L === 3
        ? profileFor(2, 1)
        : L === 2
          ? profileFor(2, 1)
          : L === 1
            ? PROFILE_LOW
            : PROFILE_LOWEST,
    shellC,
    L === 4 ? 4 : 1,
  );
  const lastSeg = shell.profile.length - 2;
  shell.sweep(body, (i) => (L === 0 && i === lastSeg ? [rubber, dark] : [body, paint]));
  const sweptEnd = body.vertexCount;
  shell.sides(body, paint, L >= 2, L === 4 ? 12 : L === 3 ? 8 : 5);
  if (L >= 3) smoothSurface(body, 0, sweptEnd);

  const screen = shell.segAt(2.0);
  const inner = W - shellC - 0.035;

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
      [0, 0, 1.5],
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
        [x0, s * (wallY(z0) + out), z0],
        [x1, s * (wallY(z0) + out), z0],
        [x1, s * (wallY(z1) + out), z1],
        [x0, s * (wallY(z1) + out), z1],
      ],
      p,
      [0, 0, 1.5],
    );
  };
  const addBox = (
    material: 'metal' | 'rubber' | 'paint' | 'glow',
    size: Vec3,
    pos: Vec3,
    p: Paint,
    bevel = 0,
  ): void => {
    b.add(material, box(...size, p, bevel), place(pos[0], pos[1], pos[2] - size[2] / 2));
  };

  // ------------------------------------------------------------ wheels ----
  for (const s of sides)
    for (const x of AXLES) {
      const y0 = s * TYRE_Y;
      const y1 = s * (TYRE_Y - TYRE_W);
      const rim = (r: number, a: number, y = y0): Vec3 => [
        x + r * Math.cos(a),
        y,
        WR + r * Math.sin(a),
      ];
      const ring = (r: number, y: number, n: number, phase = 0): Vec3[] =>
        Array.from({ length: n }, (_, i) =>
          rim(r, -Math.PI / 2 + phase + (i * 2 * Math.PI) / n, y),
        );
      if (L === 0) {
        polygon(rubber, ring(WR, y0 + s * 0.01, 4), tyre, [x, 0, WR]);
        continue;
      }
      if (L === 1) {
        polygon(rubber, ring(WR, y0 + s * 0.01, 5), tyre, [x, 0, WR]);
        continue;
      }
      const n = L === 2 ? 6 : L === 3 ? 10 : 20;
      polygon(rubber, ring(WR, y0, n), tyre, [x, 0, WR]);
      if (L === 2) {
        polygon(metal, ring(0.2, y0 + s * 0.004, 6), steel, [x, 0, WR]);
        continue;
      }
      // Tread: only the lower half shows under the arch on the high level.
      const treadStart = rubber.vertexCount;
      for (let i = 0; i < n; i++) {
        if (L === 3 && Math.sin(-Math.PI / 2 + ((i + 0.5) * 2 * Math.PI) / n) > 0.3) continue;
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n,
          c = -Math.PI / 2 + ((i + 1) * 2 * Math.PI) / n;
        quad(rubber, [rim(WR, a, y0), rim(WR, c, y0), rim(WR, c, y1), rim(WR, a, y1)], tyre, [
          x,
          0,
          WR,
        ]);
      }
      if (L === 3) {
        polygon(metal, ring(0.2, y0 + s * 0.004, 8), steel, [x, 0, WR]);
        polygon(metal, ring(0.09, y0 + s * 0.008, 6), brightSilver, [x, 0, WR]);
        continue;
      }
      smoothSurface(rubber, treadStart, rubber.vertexCount);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n,
          c = -Math.PI / 2 + ((i + 1) * 2 * Math.PI) / n;
        const lip = y0 + s * 0.003,
          well = y0 - s * 0.012;
        quad(
          metal,
          [rim(0.215, a, lip), rim(0.215, c, lip), rim(0.19, c, well), rim(0.19, a, well)],
          silver,
          [x, 0, WR],
        );
        quad(
          metal,
          [
            rim(0.19, a, well),
            rim(0.19, c, well),
            rim(0.1, c, well - s * 0.01),
            rim(0.1, a, well - s * 0.01),
          ],
          steel,
          [x, 0, WR],
        );
      }
      polygon(metal, ring(0.1, y0 - s * 0.022, 10), brightSilver, [x, 0, WR]);
      polygon(rubber, ring(0.045, y0 - s * 0.024, 6), dark, [x, 0, WR]);
    }
  // Black wheel-house liners behind each wheel.
  if (L >= 3)
    for (const s of sides)
      for (const x of AXLES)
        polygon(
          rubber,
          Array.from({ length: L === 4 ? 9 : 5 }, (_, i): Vec3 => {
            const n = L === 4 ? 8 : 4;
            const a0 = Math.asin((SILL - WR) / ARCH);
            const a = a0 + (i * (Math.PI - 2 * a0)) / n;
            return [
              x + (ARCH - 0.01) * Math.cos(a),
              s * (W - 0.01),
              WR + (ARCH - 0.01) * Math.sin(a),
            ];
          }),
          dark,
          [x, 0, 1.5],
        );
  if (L >= 4) {
    for (const s of sides)
      for (const x of AXLES) {
        // Flared lip: a raised paint ring round each arch with a shoulder back to the wall.
        const a0 = Math.asin((SILL - WR) / ARCH);
        const start = body.vertexCount;
        const N = 12;
        for (let i = 0; i < N; i++) {
          const a = a0 + (i * (Math.PI - 2 * a0)) / N,
            c = a0 + ((i + 1) * (Math.PI - 2 * a0)) / N;
          const p = (r: number, ang: number, y: number): Vec3 => {
            const z = WR + r * Math.sin(ang);
            return [x + r * Math.cos(ang), s * (wallY(z) + y), z];
          };
          const am = (a + c) / 2;
          quad(
            body,
            [p(ARCH, a, 0.05), p(ARCH, c, 0.05), p(ARCH + 0.06, c, 0.05), p(ARCH + 0.06, a, 0.05)],
            paint,
            [x, 0, 1.5],
          );
          quad(
            body,
            [
              p(ARCH + 0.06, a, 0.05),
              p(ARCH + 0.06, c, 0.05),
              p(ARCH + 0.11, c, 0.004),
              p(ARCH + 0.11, a, 0.004),
            ],
            paint,
            [x, 0, 1.5],
          );
          quad(
            rubber,
            [p(ARCH, a, 0.004), p(ARCH, c, 0.004), p(ARCH, c, 0.05), p(ARCH, a, 0.05)],
            dark,
            [x + 3 * Math.cos(am), 0, WR + 3 * Math.sin(am)],
          );
        }
        smoothSurface(body, start, body.vertexCount);
      }
  }
  // Dark chassis between the wheels, so the body floats on a visible underside.
  // A slim recessed valance between the wheels and on the overhangs, not a bar.
  if (L >= 2)
    for (const s of sides)
      for (const [x0, x1] of [
        [-2.82, -1.62 - ARCH],
        [-1.6 + ARCH, 2.1 - ARCH],
        [2.1 + ARCH, 2.9],
      ] as const)
        side(rubber, s, x0, x1, 0.24, SILL + 0.02, dark, -0.1);
  if (L >= 4) {
    addBox('rubber', [3.6, 1.4, 0.2], [0.1, 0, 0.32], dark, 0.02);
    for (const x of [-1.2, -0.4, 0.4, 1.2])
      addBox('metal', [0.05, 1.42, 0.035], [x, 0, 0.24], steel);
  }

  // ------------------------------------------------------- windscreen ----
  const wy = inner;
  const glassPane = (
    y0: number,
    y1: number,
    t0: number,
    t1: number,
    out: number,
    mesh: MeshData,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        shell.pt(screen, t0, y0, out),
        shell.pt(screen, t0, y1, out),
        shell.pt(screen, t1, y1, out),
        shell.pt(screen, t1, y0, out),
      ],
      p,
      [0, 0, 1.5],
    );
  };
  const [, sz0] = at(shell.profile, screen);
  const [, sz1] = at(shell.profile, screen + 1);
  const tAt = (z: number): number => (sz0 - z) / (sz0 - sz1);
  const tTop = Math.max(0.02, tAt(2.42)),
    tBot = Math.min(0.98, tAt(1.48));
  if (L >= 3) glassPane(-wy - 0.03, wy + 0.03, tTop - 0.03, tBot + 0.025, 0.002, rubber, dark);
  if (L >= 2) {
    // Upright split screen: two panes either side of a centre pillar.
    glassPane(-wy, -0.035, tTop, tBot, 0.005, windows, glass);
    glassPane(0.035, wy, tTop, tBot, 0.005, windows, glass);
    if (L === 2) glassPane(-0.035, 0.035, tTop, tBot, 0.004, body, seam);
  } else glassPane(-wy, wy, tTop, tBot, 0.005, windows, glass);
  if (L >= 4) {
    glassPane(-0.035, 0.035, tTop, tBot, 0.004, body, paint);
    for (const y0 of [-0.78, 0.0]) {
      quad(
        rubber,
        [
          shell.pt(screen, 0.86, y0, 0.012),
          shell.pt(screen, 0.84, y0 + 0.74, 0.012),
          shell.pt(screen, 0.82, y0 + 0.74, 0.012),
          shell.pt(screen, 0.845, y0, 0.012),
        ],
        dark,
        [0, 0, 1.5],
      );
    }
  }

  // ----------------------------------------------------- side windows ----
  for (const s of sides) {
    const xs = (z: number): number => shell.xAt(z) - 0.06;
    const door: Vec3[] = [
      [DOOR0 + 0.1, s * (wallY(1.3) + 0.006), 1.3],
      [DOOR1 - 0.06, s * (wallY(1.3) + 0.006), 1.3],
      [DOOR1 - 0.06, s * (wallY(2.42) + 0.006), 2.42],
      [DOOR0 + 0.1, s * (wallY(2.42) + 0.006), 2.42],
    ];
    const front: Vec3[] = [
      [DOOR1 + 0.04, s * (wallY(1.55) + 0.006), 1.55],
      [xs(1.55), s * (wallY(1.55) + 0.006), 1.55],
      [xs(2.42), s * (wallY(2.42) + 0.006), 2.42],
      [DOOR1 + 0.04, s * (wallY(2.42) + 0.006), 2.42],
    ];
    if (L >= 2) {
      polygon(windows, door, glass, [0, 0, 1.5]);
      polygon(windows, front, glass, [0, 0, 1.5]);
      if (L >= 3) {
        const frame = (pts: Vec3[]): Vec3[] =>
          pts.map(([x, , z]): Vec3 => {
            const zz = z + (z === pts[0]?.[2] ? -0.02 : 0.02);
            return [x + (x === pts[0]?.[0] ? -0.02 : 0.02), s * (wallY(zz) + 0.003), zz];
          });
        polygon(rubber, frame(door), dark, [0, 0, 1.5]);
        polygon(rubber, frame(front), dark, [0, 0, 1.5]);
      }
    } else {
      polygon(
        windows,
        [
          [DOOR0 + 0.1, s * (wallY(1.3) + 0.006), 1.3],
          [xs(1.55), s * (wallY(1.55) + 0.006), 1.55],
          [xs(2.42), s * (wallY(2.42) + 0.006), 2.42],
          [DOOR0 + 0.1, s * (wallY(2.42) + 0.006), 2.42],
        ],
        glass,
        [0, 0, 1.5],
      );
    }
  }
  curveGlassNormals(windows);

  // ------------------------------------------------------------ doors ----
  if (L >= 2) {
    for (const s of sides) {
      side(body, s, DOOR0 - 0.005, DOOR0 + 0.005, SILL + 0.1, 2.58, seam, 0.002);
      side(body, s, DOOR1 - 0.005, DOOR1 + 0.005, SILL + 0.1, 2.58, seam, 0.002);
    }
    if (L >= 3) {
      for (const s of sides) {
        side(body, s, DOOR0, DOOR1, 2.575, 2.585, seam, 0.002);
        // Door handle.
        side(rubber, s, DOOR1 - 0.17, DOOR1 - 0.04, 1.2, 1.24, dark, 0.012);
      }
      // The kerb-side door slides back on a rail along the box.
      side(rubber, -1, -1.2, DOOR0, 2.62, 2.66, dark, 0.01);
      side(rubber, -1, -1.2, DOOR0, 0.78, 0.81, dark, 0.01);
      side(body, -1, DOOR1, DOOR1 + 0.01, SILL + 0.1, 2.58, seam, 0.002);
      // Cab steps.
      for (const s of sides) {
        side(rubber, s, DOOR0 + 0.02, DOOR1 - 0.02, SILL - 0.02, SILL + 0.11, dark, 0.02);
        side(metal, s, DOOR0 + 0.05, DOOR1 - 0.05, SILL + 0.08, SILL + 0.1, silver, 0.025);
      }
    }
    if (L >= 4) {
      for (const s of sides) {
        addBox('rubber', [0.1, 0.04, 0.03], [DOOR1 - 0.1, s * (W + 0.012), 1.22], dark);
        addBox(
          'metal',
          [0.94, 0.07, 0.03],
          [(DOOR0 + DOOR1) / 2, s * (W + 0.03), SILL + 0.09],
          steel,
          0.006,
        );
      }
      // Rub rail along the cargo box and the cargo corner trims.
      for (const s of sides) {
        addBox('rubber', [3.3, 0.03, 0.05], [-1.2, s * (W + 0.012), 0.97], dark);
        side(body, s, -2.5, -2.49, SILL + 0.1, 2.58, seam, 0.002);
      }
    }
  }

  // ------------------------------------------------------------- face ----
  const fx = NOSE + 0.004;
  if (L >= 1) {
    // Dark intake between the lamps, and the lamps themselves.
    face(rubber, fx, -0.36, 0.36, 0.56, 0.8, dark);
    for (const s of sides) {
      const y0 = s * 0.42,
        y1 = s * 0.86;
      face(glow, fx + 0.006, Math.min(y0, y1), Math.max(y0, y1), 0.6, 0.82, head);
      if (L >= 2) face(glow, fx + 0.004, s * 0.87, s * 0.91, 0.62, 0.8, indicator(s));
    }
  } else {
    face(glow, fx + 0.006, -0.86, 0.86, 0.62, 0.8, head);
  }
  if (L >= 2) face(glow, fx + 0.008, -0.31, 0.31, 0.545, 0.56, led);
  // Front bumper.
  if (L === 4) {
    addBox('rubber', [0.14, 1.96, 0.24], [NOSE + 0.04, 0, 0.42], plastic, 0.03);
    addBox('rubber', [0.04, 1.6, 0.04], [NOSE + 0.105, 0, 0.36], dark);
    for (const s of sides) {
      addBox('rubber', [0.9, 0.05, 0.22], [2.45, s * (W + 0.018), 0.43], plastic, 0.01);
    }
  } else if (L >= 2) {
    face(rubber, fx + 0.002, -0.95, 0.95, 0.3, 0.54, plastic);
    if (L === 3) {
      quad(
        rubber,
        [
          [NOSE, -0.95, 0.54],
          [NOSE + 0.06, -0.95, 0.54],
          [NOSE + 0.06, 0.95, 0.54],
          [NOSE, 0.95, 0.54],
        ],
        plastic,
        [0, 0, 1.5],
      );
      face(rubber, NOSE + 0.06, -0.95, 0.95, 0.3, 0.54, plastic);
    }
  }
  // Charge socket on the cowl: a flap with a lit ring.
  {
    const cowl = lastSeg - 1 >= 0 ? lastSeg - 1 : 0;
    const [cx0, cz0] = at(shell.profile, cowl),
      [cx1, cz1] = at(shell.profile, cowl + 1);
    const l = Math.hypot(cx1 - cx0, cz1 - cz0);
    const ux = (cx1 - cx0) / l,
      uz = (cz1 - cz0) / l;
    const nx = -uz,
      nz = ux;
    const mid = shell.pt(cowl, 0.5, 0, 0.01);
    const sy = -0.5;
    const around = (r: number, n: number, out: number, phase = 0): Vec3[] =>
      Array.from({ length: n }, (_, i): Vec3 => {
        const a = phase + (i * 2 * Math.PI) / n;
        return [
          mid[0] + ux * r * Math.cos(a) + nx * out,
          sy + r * Math.sin(a),
          mid[2] + uz * r * Math.cos(a) + nz * out,
        ];
      });
    if (L >= 3) {
      const n = L === 4 ? 8 : 6;
      const o = around(0.056, n, 0.006, Math.PI / n),
        i = around(0.038, n, 0.008, Math.PI / n);
      polygon(metal, around(0.085, 4, 0.003, Math.PI / 4), steel, [0, 0, 1.5]);
      for (let k = 0; k < n; k++) {
        const j = (k + 1) % n;
        quad(glow, [at(o, k), at(o, j), at(i, j), at(i, k)], ledRing, [0, 0, 1.5]);
      }
      polygon(rubber, around(0.038, 4, 0.009, Math.PI / 4), dark, [0, 0, 1.5]);
    } else if (L === 2) {
      polygon(glow, around(0.05, 4, 0.006, Math.PI / 4), ledRing, [0, 0, 1.5]);
    }
  }
  // Wipers.
  if (L >= 3 && L < 4)
    for (const y0 of [-0.7, 0.05])
      quad(
        rubber,
        [
          shell.pt(screen, 0.88, y0, 0.01),
          shell.pt(screen, 0.86, y0 + 0.66, 0.01),
          shell.pt(screen, 0.84, y0 + 0.66, 0.01),
          shell.pt(screen, 0.865, y0, 0.01),
        ],
        dark,
        [0, 0, 1.5],
      );

  // ------------------------------------------------------------- roof ----
  // Amber roof markers over the screen.
  if (L >= 3) {
    const marker = (y: number): void => {
      const seg = shell.segAt(2.66);
      const [m0x, m0z] = at(shell.profile, seg),
        [m1x, m1z] = at(shell.profile, seg + 1);
      const p = (t: number, yy: number): Vec3 => {
        const [nx, nz] = shell.segmentNormal(seg);
        return [m0x + (m1x - m0x) * t + nx * 0.006, yy, m0z + (m1z - m0z) * t + nz * 0.006];
      };
      quad(
        glow,
        [p(0.4, y - 0.07), p(0.4, y + 0.07), p(0.65, y + 0.07), p(0.65, y - 0.07)],
        indicator(0),
        [0, 0, 1.5],
      );
    };
    for (const y of [-0.34, 0, 0.34]) marker(y);
  }
  if (L >= 3) {
    // Fixed roof light panel and a vent, placed by seed.
    addBox('metal', [0.7, 0.7, 0.055], [look.roofVent, 0, ROOF + 0.027], color(0x808684), 0.02);
  }
  if (L >= 4) {
    for (const x of [-2.2, 0.4]) addBox('paint', [0.07, 1.6, 0.012], [x, 0, ROOF + 0.005], paint);
    addBox('metal', [0.36, 0.36, 0.1], [look.roofVent + 0.75, 0.3, ROOF + 0.05], silver, 0.02);
    // Rain edge at the rear and roof rails along the sides.
    for (const s of sides)
      b.add(
        'metal',
        solidTube(
          [
            [-2.45, s * 0.78, ROOF + 0.004],
            [-2.4, s * 0.78, ROOF + 0.05],
            [1.5, s * 0.78, ROOF + 0.05],
            [1.55, s * 0.78, ROOF + 0.004],
          ],
          0.018,
          silver,
          5,
        ),
      );
  }

  // ---------------------------------------------------------- mirrors ----
  for (const s of sides) {
    const mx = 2.62;
    if (L === 2) {
      const yy = s * (W + 0.24);
      quad(
        rubber,
        [
          [mx - 0.07, yy, 1.5],
          [mx + 0.07, yy, 1.5],
          [mx + 0.07, yy, 1.95],
          [mx - 0.07, yy, 1.95],
        ],
        plastic,
        [0, 0, 1.5],
      );
    } else if (L === 3) {
      addBox('rubber', [0.08, 0.06, 0.4], [mx, s * (W + 0.26), 1.74], plastic, 0.01);
    } else if (L === 4) {
      b.add(
        'rubber',
        solidTube(
          [
            [mx + 0.02, s * (W - 0.02), 2.0],
            [mx + 0.06, s * (W + 0.14), 1.96],
            [mx + 0.04, s * (W + 0.24), 1.9],
          ],
          0.015,
          dark,
          5,
        ),
      );
      addBox('rubber', [0.09, 0.06, 0.4], [mx + 0.04, s * (W + 0.27), 1.78], plastic, 0.015);
      addBox('rubber', [0.07, 0.05, 0.14], [mx + 0.04, s * (W + 0.22), 1.45], plastic, 0.01);
      quad(
        windows,
        [
          [mx - 0.007, s * (W + 0.235), 1.6],
          [mx - 0.007, s * (W + 0.305), 1.6],
          [mx - 0.007, s * (W + 0.305), 1.95],
          [mx - 0.007, s * (W + 0.235), 1.95],
        ],
        glass,
        [mx + 1, 0, 1.78],
      );
    }
  }

  // ------------------------------------------------------------- rear ----
  const rx = TAIL - 0.004;
  const shutter0 = 0.62,
    shutter1 = 2.42,
    sw = 0.7;
  if (L >= 1) face(metal, rx - 0.003, -sw, sw, shutter0, shutter1, aluminium);
  if (L >= 1) {
    // Tail lamp clusters in the rear corners.
    for (const s of sides) {
      const a = s * 0.73,
        c = s * 0.84;
      const y0 = Math.min(a, c),
        y1 = Math.max(a, c);
      if (L >= 3) {
        face(rubber, rx - 0.001, y0 - 0.01, y1 + 0.01, 0.72, 1.55, dark);
        face(glow, rx - 0.005, y0, y1, 1.07, 1.5, tail);
        face(glow, rx - 0.005, y0, y1, 0.94, 1.03, indicator(s));
        face(glow, rx - 0.005, y0, y1, 0.78, 0.9, reverse);
      } else face(glow, rx - 0.004, y0, y1, 0.78, 1.5, tail);
    }
  } else face(glow, rx - 0.004, -0.84, 0.84, 1.0, 1.1, tail);
  if (L >= 3) {
    // Roller housing above the shutter, guide rails at its sides.
    face(body, rx - 0.004, -sw - 0.05, sw + 0.05, 2.42, 2.62, seam);
    for (const s of sides)
      face(rubber, rx - 0.004, s * sw, s * (sw + 0.035), shutter0, shutter1, dark);
    face(rubber, rx - 0.004, -sw - 0.05, sw + 0.05, 0.55, shutter0, dark);
    const grooves = L === 4 ? 16 : 5;
    for (let i = 1; i <= grooves; i++) {
      const z = shutter0 + ((shutter1 - shutter0) * i) / (grooves + 1);
      face(rubber, rx - 0.006, -sw, sw, z - 0.012, z + 0.012, groove);
    }
    // A bar handle at the foot of the shutter.
    face(rubber, rx - 0.008, -0.2, 0.2, shutter0 + 0.04, shutter0 + 0.1, dark);
  }
  // Rear bumper step.
  if (L === 4) {
    addBox('rubber', [0.2, 1.96, 0.2], [TAIL - 0.06, 0, 0.4], plastic, 0.02);
    addBox('metal', [0.16, 1.0, 0.012], [TAIL - 0.06, 0, 0.502], aluminium);
    addBox('metal', [0.014, 0.4, 0.14], [TAIL - 0.01, 0.35, 0.58], brightSilver);
    for (const s of sides) addBox('rubber', [0.06, 0.1, 0.4], [TAIL - 0.04, s * 0.9, 0.82], dark);
  } else if (L >= 2) {
    face(rubber, TAIL - 0.08, -0.95, 0.95, 0.3, 0.54, plastic);
    if (L === 3) {
      quad(
        metal,
        [
          [TAIL, -0.95, 0.54],
          [TAIL - 0.08, -0.95, 0.54],
          [TAIL - 0.08, 0.95, 0.54],
          [TAIL, 0.95, 0.54],
        ],
        silver,
        [0, 0, 1.5],
      );
    }
  }
  // ----------------------------------------------------------- livery ----
  const sink = { paint: body, rubber, glow };
  const brand = look.brand;
  const dt = detail;
  // The flank leans in with the wall, so decals are tipped to lie on it.
  const flank = (s: 1 | -1, x: number, z: number): Placement => {
    const lean = Math.atan(TUMBLE);
    const c = Math.cos(lean),
      n = Math.sin(lean);
    return {
      ...facing([x, s * wallY(z), z], [0, s * c, n], [0, -s * n, c]),
      forward: s > 0 ? -1 : 1,
    };
  };
  if (L >= 2) logoMark(brand, sink, onRear(TAIL - 0.004, 0, 1.52), L >= 3 ? 0.78 : 0.7, dt);
  for (const s of sides) {
    // Brand panel: the livery graphic sits at the rear, the mark and name in the clear space ahead of it.
    if (brand.livery.style === 'full') livery(brand, sink, flank(s, -1.2, 0.9), 3.3, 0.5, dt);
    else livery(brand, sink, flank(s, -2.0, 1.75), 0.7, 1.4, dt);
    if (L >= 2) logoMark(brand, sink, flank(s, -0.62, 1.95), 0.8, dt);
    if (L >= 4)
      wordmark(brand, sink, flank(s, -0.62, 1.3), 0.26, dt, look.red ? { color: 'paper' } : {});
    if (L >= 4) logoMark(brand, sink, flank(s, (DOOR0 + DOOR1) / 2, 0.98), 0.26, dt);
  }

  // ------------------------------------------------------- charge/sides ----
  if (L >= 4) {
    // Orange high-voltage conduit from the socket side down to the skid.
    addBox('rubber', [0.03, 0.03, 0.42], [2.5, -0.5, 0.64], color(0xc0581c));
  }

  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}
