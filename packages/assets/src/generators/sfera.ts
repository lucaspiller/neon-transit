import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';

const color = (hex: number): Paint => ({ color: srgb(hex) });
const tyre = color(0x111316);
const trim = color(0x07090c);
const tint = color(0x2c4654);
const liner = color(0x0d0f12);
const pale = color(0xc9d3d2);
const steel = color(0x7f8d92);
const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});
const head = lamp(0xe2f2ff, 2.8, CarLamp.head);
const tail = lamp(0xff1830, 2.3, CarLamp.tail);
const reverse = lamp(0xdfe8ff, 0.35, CarLamp.reverse);
const indicator = (side: number): Paint =>
  lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight);
/** Fitted electric-era kit: a cool cyan-white, always on and kept dim. */
const drl = lamp(0xc8f4ff, 1.5);
const sensor = lamp(0xbff3ff, 1.1);
const accent = lamp(0x8ee8ff, 0.7);

/** Sfera's paints: pale, mineral and soft metallic tones, with one warm copper. */
const PALETTE = [
  0xdcded8, // pearl
  0x9ec4b9, // glacier mint
  0x88a8c0, // fjord blue
  0x3c4248, // graphite
  0x2a5d62, // deep teal
  0xc9b898, // dune
  0xb65e43, // copper
  0x8f88a6, // heather
  0xa9b0b3, // aluminium
  0x6f8466, // lichen
] as const;

interface Look {
  readonly paint: Paint;
  /** Dark rails and pillars instead of the body-colour halo over the glass. */
  readonly darkHalo: boolean;
  /** Dark aero covers instead of silver ones. */
  readonly darkWheels: boolean;
  /** A dim cyan line along the sill. */
  readonly sillLight: boolean;
  /** A slim dark lip on the hatch. */
  readonly spoiler: boolean;
  /** A lit ring round the charge port. */
  readonly chargeRing: boolean;
  /** A contrasting roof bow and rails, or none. */
  readonly roof: Paint | undefined;
}

/** Sfera's base paints, linear, as the vertex colours use them. */
export function sferaPaints(): readonly Vec3[] {
  return PALETTE.map((hex) => srgb(hex));
}

/** The seed's look; `paint`, when given, replaces the body colour exactly. */
function lookFor(seed: number, paint?: Vec3): Look {
  const random = new Random(seed);
  const base = srgb(random.pick(PALETTE));
  const shade = random.range(0.9, 1.08);
  const warm = random.range(-0.012, 0.012);
  return {
    paint: {
      color: paint ?? [
        base[0] * shade + warm,
        base[1] * shade,
        Math.max(0, base[2] * shade - warm),
      ],
    },
    darkHalo: random.chance(0.35),
    darkWheels: random.chance(0.4),
    sillLight: random.chance(0.65),
    spoiler: random.chance(0.55),
    chargeRing: random.chance(0.6),
    roof: random.chance(0.3)
      ? color(base[0] + base[1] + base[2] > 1.2 ? 0x2b3035 : 0xe2e4df)
      : undefined,
  };
}

// ---------------------------------------------------------------------------
// The shape: one analytic body, sampled more or less finely at each level.
// x forward, y left, z up; the car is 4.24 m long and 1.80 m wide.

type Table = readonly (readonly [number, number])[];

/** A smooth curve through (x, value) points given in increasing x. */
function curve(table: Table): (x: number) => number {
  const xs = table.map((p) => p[0]);
  const ys = table.map((p) => p[1]);
  const n = xs.length;
  const slope = (i: number): number => {
    const a = Math.max(0, i - 1),
      c = Math.min(n - 1, i + 1);
    return ((ys[c] ?? 0) - (ys[a] ?? 0)) / ((xs[c] ?? 0) - (xs[a] ?? 0));
  };
  return (x) => {
    if (x <= (xs[0] ?? 0)) return ys[0] ?? 0;
    if (x >= (xs[n - 1] ?? 0)) return ys[n - 1] ?? 0;
    let i = 0;
    while (i < n - 2 && x > (xs[i + 1] ?? 0)) i++;
    const x0 = xs[i] ?? 0,
      x1 = xs[i + 1] ?? 0,
      h = x1 - x0,
      t = (x - x0) / h;
    const t2 = t * t,
      t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * (ys[i] ?? 0) +
      (t3 - 2 * t2 + t) * h * slope(i) +
      (-2 * t3 + 3 * t2) * (ys[i + 1] ?? 0) +
      (t3 - t2) * h * slope(i + 1)
    );
  };
}

const NOSE = 2.1;
const TAIL = -2.1;
/** Centre-line height: a low nose, one raked arc over the cabin, a tapered hatch. */
const roofLine = curve([
  [-2.1, 0.94],
  [-2.04, 0.985],
  [-1.95, 1.03],
  [-1.75, 1.11],
  [-1.45, 1.25],
  [-1.1, 1.37],
  [-0.45, 1.445],
  [0.1, 1.41],
  [0.6, 1.225],
  [1.05, 0.975],
  [1.5, 0.885],
  [1.85, 0.835],
  [2.02, 0.79],
  [2.1, 0.745],
]);
/** The waist: low at the nose, rising slightly toward the tail. */
const beltLine = curve([
  [-2.1, 0.88],
  [-1.9, 0.955],
  [-1.5, 0.985],
  [0, 0.95],
  [1.05, 0.905],
  [1.8, 0.79],
  [2.1, 0.695],
]);
/** Half-width in plan: a rounded nose and a tail that tapers in. */
const halfWidth = curve([
  [-2.1, 0.72],
  [-2.0, 0.795],
  [-1.8, 0.855],
  [-1.3, 0.89],
  [0, 0.895],
  [1.3, 0.89],
  [1.8, 0.86],
  [2.0, 0.8],
  [2.1, 0.705],
]);
/** Haunches: the lower body swells a little over each wheel. */
const haunch = (x: number): number =>
  1 + 0.016 * (Math.exp(-(((x - 1.32) / 0.42) ** 2)) + Math.exp(-(((x + 1.3) / 0.42) ** 2)));
/** The glasshouse narrows toward the tail, a teardrop seen from above. */
const glassWidth = curve([
  [-2.1, 0.86],
  [-1.8, 0.9],
  [-1.0, 0.965],
  [0, 1],
]);
const sillLine = curve([
  [-2.1, 0.34],
  [-1.9, 0.29],
  [-1.0, 0.255],
  [1.0, 0.255],
  [1.85, 0.28],
  [2.1, 0.33],
]);
const AXLES = [1.32, -1.3] as const;
const WHEEL_R = 0.33;
const ARCH_R = 0.39;

type Station = 'L0' | 'L1' | 'L2' | 'B' | 'U2' | 'U3' | 'C';

/** The section's half-profile at x: [height, half-width] per station. */
function stationAt(x: number, low: number, station: Station): [number, number] {
  const top = roofLine(x);
  const belt = Math.min(beltLine(x), top - 0.035);
  const w = halfWidth(x);
  const h = top - belt;
  const wb = 0.955 * w * glassWidth(x);
  switch (station) {
    case 'L0':
      return [low, 0.9 * w];
    case 'L1':
      return [low + 0.36 * (belt - low), 0.985 * w * haunch(x)];
    case 'L2':
      return [low + 0.8 * (belt - low), w * haunch(x)];
    case 'B':
      return [belt, 0.955 * w];
    case 'U2':
      return [belt + 0.8 * h, wb * 0.82];
    case 'U3':
      return [belt + 0.94 * h, wb * 0.62];
    case 'C':
      return [top, 0];
  }
}

/** A cross-section from the right sill (y < 0) over the roof to the left sill. */
function ring(x: number, low: number, half: readonly Station[]): Vec3[] {
  const left: Vec3[] = [];
  const right: Vec3[] = [];
  for (const s of half) {
    const [z, w] = stationAt(x, low, s);
    if (s === 'C') {
      left.push([x, 0, z]);
      continue;
    }
    left.push([x, -w, z]);
    right.unshift([x, w, z]);
  }
  return [...left, ...right];
}

interface Column {
  readonly x: number;
  readonly low: number;
}

/** Which mesh a strip of the body goes to, from its x range and stations. */
type Zone = (
  x0: number,
  x1: number,
  a: Station,
  b: Station,
) => readonly [MeshData, Paint] | undefined;

interface Parts {
  readonly body: MeshData;
  readonly metal: MeshData;
  readonly windows: MeshData;
  readonly rubber: MeshData;
  readonly glow: MeshData;
}

/**
 * Lofts the body through the columns, then closes nose and tail with a
 * rounded bevel and a flat face. Returns the two face rings.
 */
function loft(
  parts: Parts,
  look: Look,
  columns: readonly Column[],
  half: readonly Station[],
  zone: Zone,
  bevel: boolean,
  lamps = false,
): { nose: Vec3[]; tail: Vec3[] } {
  const names: Station[] = [
    ...half,
    ...half
      .filter((s) => s !== 'C')
      .slice()
      .reverse(),
  ];
  const rings = columns.map((c) => ring(c.x, c.low, half));
  for (let i = 0; i + 1 < columns.length; i++) {
    const c0 = columns[i],
      c1 = columns[i + 1],
      a = rings[i],
      b = rings[i + 1];
    if (!c0 || !c1 || !a || !b || Math.abs(c0.x - c1.x) < 1e-6) continue;
    for (let j = 0; j + 1 < a.length; j++) {
      const p = a[j],
        q = a[j + 1],
        r = b[j + 1],
        t = b[j];
      const na = names[j] ?? 'B',
        nb = names[j + 1] ?? 'B';
      if (!p || !q || !r || !t) continue;
      const [mesh, paint] = zone(c0.x, c1.x, na, nb) ?? [parts.body, look.paint];
      quad(mesh, [p, q, r, t], paint, [(c0.x + c1.x) / 2, 0, 0.62]);
    }
  }
  const ends = { nose: [] as Vec3[], tail: [] as Vec3[] };
  for (const [index, direction] of [
    [0, 1],
    [rings.length - 1, -1],
  ] as const) {
    const outer = rings[index] ?? [];
    let face = outer;
    if (bevel) {
      const zs = outer.map((p) => p[2]);
      const zc = (Math.min(...zs) + Math.max(...zs)) / 2;
      const x = (outer[0]?.[0] ?? 0) + direction * (direction > 0 ? 0.045 : 0.035);
      face = outer.map((p): Vec3 => [x, p[1] * 0.86, zc + (p[2] - zc) * 0.88]);
      const centre: Vec3 = [(outer[0]?.[0] ?? 0) - direction * 0.5, 0, zc];
      for (let j = 0; j < outer.length; j++) {
        const k = (j + 1) % outer.length;
        const p = outer[j],
          q = outer[k],
          r = face[k],
          t = face[j];
        if (p && q && r && t) quad(parts.body, [p, q, r, t], look.paint, centre);
      }
    }
    const inward: Vec3 = [(face[0]?.[0] ?? 0) - direction, 0, 0.6];
    if (lamps) {
      // The face's top band, from the waist up, is itself the light.
      const cut = names.indexOf('B');
      const n = face.length;
      const at = (from: Vec3 | undefined, to: Vec3 | undefined): Vec3 => {
        const p = from ?? [0, 0, 0],
          q = to ?? p;
        const t = Math.max(0, 1 - 0.09 / (q[2] - p[2] || 1));
        return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      };
      const kRight = at(face[cut - 1], face[cut]);
      const kLeft = at(face[n - cut], face[n - cut - 1]);
      const lower = [...face.slice(0, cut), kRight, kLeft, ...face.slice(n - cut)];
      const upper = [kRight, ...face.slice(cut, n - cut), kLeft];
      polygon(parts.body, lower, look.paint, inward);
      polygon(parts.glow, upper, direction > 0 ? head : tail, inward);
    } else polygon(parts.body, face, look.paint, inward);
    if (direction > 0) ends.nose = face;
    else ends.tail = face;
  }
  return ends;
}

/** Where a ring's left half (y > 0) crosses height z: [x, y]. */
function sideAt(points: readonly Vec3[], z: number): Vec3 {
  const left = points.filter((p) => p[1] > 1e-6).sort((a, b) => a[2] - b[2]);
  for (let i = 0; i + 1 < left.length; i++) {
    const a = left[i],
      b = left[i + 1];
    if (a && b && z >= a[2] && z <= b[2]) {
      const t = (z - a[2]) / (b[2] - a[2] || 1);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z];
    }
  }
  return left.at(-1) ?? [0, 0, z];
}

/** A point on the ultra body at x and fractional ring index s, pushed out by `out`. */
function surface(x: number, s: number, out: number): Vec3 {
  const points = ring(x, sillLine(x), ULTRA_HALF);
  const i = Math.max(0, Math.min(points.length - 2, Math.floor(s)));
  const f = s - i;
  const a = points[i] ?? [0, 0, 0],
    b = points[i + 1] ?? [0, 0, 0];
  const y = a[1] + (b[1] - a[1]) * f,
    z = a[2] + (b[2] - a[2]) * f;
  const dy = y,
    dz = z - 0.7,
    l = Math.hypot(dy, dz) || 1;
  return [x, y + (out * dy) / l, z + (out * dz) / l];
}

/** A patch on the ultra body: rows at ring indices `ss`, columns at `xs(s, f)`. */
function patch(
  mesh: MeshData,
  paint: Paint,
  ss: readonly number[],
  count: number,
  xAt: (s: number, f: number) => number,
  out: number,
): void {
  for (let i = 0; i < count; i++)
    for (let j = 0; j + 1 < ss.length; j++) {
      const s0 = ss[j] ?? 0,
        s1 = ss[j + 1] ?? 0,
        f0 = i / count,
        f1 = (i + 1) / count;
      const p = surface(xAt(s0, f0), s0, out),
        q = surface(xAt(s1, f0), s1, out),
        r = surface(xAt(s1, f1), s1, out),
        t = surface(xAt(s0, f1), s0, out);
      const mid = surface((xAt(s0, f0) + xAt(s1, f1)) / 2, (s0 + s1) / 2, -0.3);
      quad(mesh, [p, q, r, t], paint, mid);
    }
}

const ULTRA_HALF: readonly Station[] = ['L0', 'L1', 'L2', 'B', 'U2', 'U3', 'C'];

/**
 * A compact electric hatch of the Sfera marque, facing +X. `paint` overrides
 * the body colour (the game passes white and tints per car); trim, glass,
 * lamps and the seed's contrast roof stay as they are.
 */
export function sfera(detail: CarDetail | 'ultra', seed = 1, paint?: Vec3): AssetBuild {
  if (detail === 'ultra') return sferaUltra(seed, paint);
  const b = new AssetBuilder();
  const parts: Parts = {
    body: new MeshData(),
    metal: new MeshData(),
    windows: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };
  const look = lookFor(seed, paint);
  const sides = [-1, 1] as const;
  const plan = LEVELS[detail];
  const columns = plan.xs.map((x) => ({ x, low: sillLine(x) }));
  const inside = (x0: number, x1: number, from: number, to: number): boolean =>
    Math.max(x0, x1) <= from + 1e-6 && Math.min(x0, x1) >= to - 1e-6;
  const upper = (s: Station): boolean => s === 'U3' || s === 'C';
  const glass = [parts.windows, tint] as const;
  const frit = [parts.windows, trim] as const;
  const glassZone: Zone = (x0, x1, a, c) => {
    const top = upper(a) && upper(c);
    const flank = (a === 'B' && c === 'U2') || (a === 'U2' && c === 'B');
    const rail = (a === 'U2' && c === 'U3') || (a === 'U3' && c === 'U2');
    if (detail === 'lowest') {
      if ((a === 'B' || c === 'B') && inside(x0, x1, 1.05, -2.1)) return glass;
      return undefined;
    }
    if (detail === 'low') {
      const roof = a === 'U2' && c === 'U2';
      if ((roof || flank) && inside(x0, x1, 1.05, -2.1)) return glass;
      return undefined;
    }
    // Standard has no column at the roof bow, so its canopy runs on to the rear screen.
    const bow = detail === 'standard' ? -1.12 : -0.96;
    if (top && inside(x0, x1, 1.05, bow)) return glass;
    if (look.darkHalo && rail && inside(x0, x1, 1.05, -0.96)) return frit;
    if (top && inside(x0, x1, -1.12, -1.86)) return glass;
    if (rail && inside(x0, x1, -1.12, -1.86)) return frit;
    if (flank && inside(x0, x1, 1.05, -1.5)) return glass;
    if (flank && detail === 'high' && inside(x0, x1, -1.5, -1.86)) return frit;
    if (look.roof && (top || rail) && inside(x0, x1, 1.05, -1.86)) return [parts.body, look.roof];
    return undefined;
  };
  const { nose, tail: back } = loft(
    parts,
    look,
    columns,
    plan.half,
    glassZone,
    detail === 'high' || detail === 'standard',
    detail === 'low' || detail === 'lowest',
  );
  smoothSurface(parts.body, 0, parts.body.vertexCount);
  curveGlassNormals(parts.windows);

  // Face: on the low levels the light bar is the top band of the flat nose.
  const noseX = (nose[0]?.[0] ?? NOSE) + 0.004;
  const tailX = (back[0]?.[0] ?? TAIL) - 0.004;
  const noseTop = Math.max(...nose.map((p) => p[2]));
  const tailTop = Math.max(...back.map((p) => p[2]));
  const barZ = noseTop - 0.04;
  const stripZ = tailTop - 0.06;
  const face = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    paint: Paint,
    direction: number,
  ): void => {
    quad(
      mesh,
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
      paint,
      [x - direction, 0, (z0 + z1) / 2],
    );
  };
  const noseW = (z: number): number => sideAt(nose, z)[1];
  const tailW = (z: number): number => sideAt(back, z)[1];
  if (detail === 'high' || detail === 'standard') {
    // Full-width bar split by the round marque, lamp units under its corners.
    const w = noseW(barZ) - 0.015;
    const ringR = 0.05;
    for (const side of sides) {
      face(parts.glow, noseX, side * ringR, side * w, barZ - 0.012, barZ + 0.012, head, 1);
      face(
        parts.windows,
        noseX - 0.001,
        side * 0.34,
        side * (noseW(barZ - 0.07) - 0.03),
        barZ - 0.1,
        barZ - 0.025,
        trim,
        1,
      );
      if (detail === 'high') {
        for (let i = 0; i < 2; i++) {
          const y = 0.4 + i * 0.1;
          face(
            parts.glow,
            noseX + 0.001,
            side * y,
            side * (y + 0.055),
            barZ - 0.085,
            barZ - 0.045,
            head,
            1,
          );
        }
      }
      face(
        parts.windows,
        tailX + 0.001,
        side * 0.06,
        side * (tailW(stripZ) - 0.01),
        stripZ - 0.05,
        stripZ + 0.045,
        trim,
        -1,
      );
      face(
        parts.glow,
        tailX,
        side * 0.06,
        side * (tailW(stripZ) - 0.02),
        stripZ - 0.013,
        stripZ + 0.013,
        tail,
        -1,
      );
    }
    disc(parts.glow, noseX + 0.001, 0, barZ, ringR, head, 1, detail === 'high' ? 8 : 6);
    face(parts.rubber, noseX, -0.42, 0.42, 0.36, 0.42, trim, 1);
    face(parts.metal, noseX + 0.001, -0.2, 0.2, 0.45, 0.53, pale, 1);
    face(parts.metal, tailX - 0.001, -0.2, 0.2, stripZ - 0.22, stripZ - 0.13, pale, -1);
    if (detail === 'high')
      face(
        parts.rubber,
        tailX,
        -0.62,
        0.62,
        (back[0]?.[2] ?? 0.34) + 0.01,
        (back[0]?.[2] ?? 0.34) + 0.08,
        trim,
        -1,
      );
  }

  // Wheels stand just proud of the body, with a dark arch round their tops.
  for (const side of sides)
    for (const x of AXLES) {
      if (detail === 'high') farWheel(parts, look, x, side, 10, true);
      else if (detail === 'standard') farWheel(parts, look, x, side, 8, false);
      else squareWheel(parts.rubber, x, side, detail === 'lowest');
      if (detail === 'high') {
        const at = (r: number, a: number): Vec3 => [
          x + r * Math.cos(a),
          side * 0.906,
          WHEEL_R + r * Math.sin(a),
        ];
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 4,
            c = ((i + 1) * Math.PI) / 4;
          quad(parts.rubber, [at(0.345, a), at(0.345, c), at(0.385, c), at(0.385, a)], liner, [
            x,
            0,
            WHEEL_R,
          ]);
        }
      }
    }
  if (detail === 'high') {
    // Camera pods instead of mirrors: front, top and outer face only.
    for (const side of sides) {
      const [z, y] = stationAt(0.8, 0, 'B');
      const y0 = side * (y - 0.01),
        y1 = side * (y + 0.07),
        x0 = 0.74,
        x1 = 0.86,
        z0 = z + 0.01,
        z1 = z + 0.07;
      const pod: Vec3 = [0.8, side * (y + 0.03), z + 0.04];
      quad(
        parts.rubber,
        [
          [x1, y0, z0],
          [x1, y1, z0],
          [x1, y1, z1],
          [x1, y0, z1],
        ],
        trim,
        pod,
      );
      quad(
        parts.rubber,
        [
          [x0, y0, z1],
          [x1, y0, z1],
          [x1, y1, z1],
          [x0, y1, z1],
        ],
        trim,
        pod,
      );
      quad(
        parts.rubber,
        [
          [x0, y1, z0],
          [x1, y1, z0],
          [x1, y1, z1],
          [x0, y1, z1],
        ],
        trim,
        pod,
      );
      quad(
        parts.rubber,
        [
          [0.9, side * 0.885, 0.27],
          [-0.88, side * 0.885, 0.27],
          [-0.88, side * 0.89, 0.33],
          [0.9, side * 0.89, 0.33],
        ],
        trim,
        [0, 0, 0.5],
      );
    }
    // The lidar bar on the roof bow, with its lit window facing forward.
    const x = -1.04,
      z = roofLine(x);
    const bar: Vec3 = [x, 0, z];
    quad(
      parts.rubber,
      [
        [x + 0.05, -0.17, z],
        [x + 0.05, 0.17, z],
        [x + 0.03, 0.17, z + 0.05],
        [x + 0.03, -0.17, z + 0.05],
      ],
      trim,
      bar,
    );
    quad(
      parts.rubber,
      [
        [x + 0.03, -0.17, z + 0.05],
        [x + 0.03, 0.17, z + 0.05],
        [x - 0.06, 0.17, z + 0.04],
        [x - 0.06, -0.17, z + 0.04],
      ],
      trim,
      bar,
    );
    quad(
      parts.glow,
      [
        [x + 0.048, -0.13, z + 0.018],
        [x + 0.048, 0.13, z + 0.018],
        [x + 0.037, 0.13, z + 0.036],
        [x + 0.037, -0.13, z + 0.036],
      ],
      sensor,
      bar,
    );
  }
  if (look.sillLight && (detail === 'high' || detail === 'standard'))
    for (const side of sides)
      quad(
        parts.glow,
        [
          [0.85, side * 0.893, 0.335],
          [-0.83, side * 0.893, 0.335],
          [-0.83, side * 0.894, 0.347],
          [0.85, side * 0.894, 0.347],
        ],
        accent,
        [0, 0, 0.5],
      );
  b.add('paint', parts.body)
    .add('metal', parts.metal)
    .add('glass', parts.windows)
    .add('rubber', parts.rubber)
    .add('glow', parts.glow);
  return b.build();
}

const LEVELS: Record<CarDetail, { xs: readonly number[]; half: readonly Station[] }> = {
  high: {
    xs: [2.1, 1.88, 1.45, 1.05, 0.5, -0.1, -0.6, -0.96, -1.12, -1.5, -1.86, -2.1],
    half: ['L0', 'L2', 'B', 'U2', 'U3', 'C'],
  },
  standard: {
    xs: [2.1, 1.55, 1.05, 0.0, -1.12, -1.86, -2.1],
    half: ['L0', 'B', 'U2', 'U3'],
  },
  low: { xs: [2.1, 1.05, -0.45, -2.1], half: ['L0', 'B', 'U2'] },
  lowest: { xs: [2.1, 1.05, -0.45, -2.1], half: ['L0', 'B', 'C'] },
};

/** A far wheel: a dark square, or at lowest a triangle whose tip hides in the body. */
function squareWheel(mesh: MeshData, x: number, side: number, triangle: boolean): void {
  const y = side * 0.895;
  quad(
    mesh,
    triangle
      ? [
          [x - 0.33, y, 0],
          [x + 0.33, y, 0],
          [x, y, 0.62],
        ]
      : [
          [x - 0.29, y, 0],
          [x + 0.29, y, 0],
          [x + 0.29, y, 0.56],
          [x - 0.29, y, 0.56],
        ],
    tyre,
    [x, 0, 0.3],
  );
}

function farWheel(
  parts: Parts,
  look: Look,
  x: number,
  side: number,
  n: number,
  high: boolean,
): void {
  const y = side * 0.905;
  const p = (r: number, a: number, yy = y): Vec3 => [
    x + r * Math.cos(a),
    yy,
    WHEEL_R + r * Math.sin(a),
  ];
  const angle = (i: number): number => -Math.PI / 2 + (i * 2 * Math.PI) / n;
  polygon(
    parts.rubber,
    Array.from({ length: n }, (_, i) => p(WHEEL_R, angle(i))),
    tyre,
    [x, 0, WHEEL_R],
  );
  polygon(
    parts.metal,
    Array.from({ length: n }, (_, i) => p(0.22, angle(i), y + side * 0.004)),
    look.darkWheels ? color(0x2a3036) : steel,
    [x, 0, WHEEL_R],
  );
  for (let i = 0; i < n; i++) {
    const a = angle(i),
      c = angle(i + 1);
    // Only the lower tread shows under the body.
    if (Math.sin((a + c) / 2) < (high ? 0.1 : -0.3))
      quad(
        parts.rubber,
        [p(WHEEL_R, a), p(WHEEL_R, c), p(WHEEL_R, c, side * 0.72), p(WHEEL_R, a, side * 0.72)],
        tyre,
        [x, 0, WHEEL_R],
      );
  }
}

// ---------------------------------------------------------------------------

/** Close-up model: wheels sit in real arches, the glass lies flush on the shell. */
function sferaUltra(seed: number, paint?: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const parts: Parts = {
    body: new MeshData(),
    metal: new MeshData(),
    windows: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };
  const look = lookFor(seed, paint);
  const sides = [-1, 1] as const;
  const archN = 8;
  const columns: Column[] = [2.1, 2.04, 1.96, 1.86, 1.78].map((x) => ({ x, low: sillLine(x) }));
  const arch = (axle: number): void => {
    columns.push({ x: axle + ARCH_R, low: sillLine(axle + ARCH_R) });
    for (let i = 0; i <= archN; i++) {
      const a = (i * Math.PI) / archN;
      columns.push({ x: axle + ARCH_R * Math.cos(a), low: WHEEL_R + ARCH_R * Math.sin(a) });
    }
    columns.push({ x: axle - ARCH_R, low: sillLine(axle - ARCH_R) });
  };
  arch(AXLES[0]);
  for (const x of [0.62, 0.3, -0.02, -0.33, -0.62]) columns.push({ x, low: sillLine(x) });
  arch(AXLES[1]);
  for (const x of [-1.8, -1.9, -1.98, -2.05, -2.1]) columns.push({ x, low: sillLine(x) });
  const canopyFront = AXLES[0] + ARCH_R * Math.cos((6 * Math.PI) / 8);
  const canopyBack = AXLES[1] + ARCH_R;
  const screenFront = AXLES[1] + ARCH_R * Math.cos((3 * Math.PI) / 8);
  const screenBack = -1.8;
  const inside = (x0: number, x1: number, from: number, to: number): boolean =>
    Math.max(x0, x1) <= from + 1e-6 && Math.min(x0, x1) >= to - 1e-6;
  const frit = [parts.windows, trim] as const;
  const zone: Zone = (x0, x1, a, c) => {
    const pair = new Set([a, c]);
    const top = pair.has('U3') && (pair.has('C') || pair.size === 1);
    const rail = pair.has('U2') && pair.has('U3');
    const flank = pair.has('B') && pair.has('U2');
    if ((top || (look.darkHalo && rail)) && inside(x0, x1, canopyFront, canopyBack)) return frit;
    if ((top || rail) && inside(x0, x1, screenFront, screenBack)) return frit;
    if (flank && inside(x0, x1, AXLES[0] - ARCH_R, AXLES[1] - ARCH_R)) return frit;
    if (look.roof && (top || rail) && inside(x0, x1, canopyFront, screenBack))
      return [parts.body, look.roof];
    return undefined;
  };
  const { nose, tail: back } = loft(parts, look, columns, ULTRA_HALF, zone, true);
  smoothSurface(parts.body, 0, parts.body.vertexCount);
  smoothSurface(parts.windows, 0, parts.windows.vertexCount);

  // Flush glass over the dark frit: canopy, rear screen and one side band.
  const glassStart = parts.windows.vertexCount;
  const bodyXs = columns.map((c) => c.x).filter((x, i, all) => all.indexOf(x) === i);
  const between = (from: number, to: number): number[] => [
    from,
    ...bodyXs.filter((x) => x < from - 0.01 && x > to + 0.01),
    to,
  ];
  const along =
    (xs: readonly number[]) =>
    (_s: number, f: number): number => {
      const k = f * (xs.length - 1);
      const i = Math.min(xs.length - 2, Math.floor(k));
      const a = xs[i] ?? 0,
        c = xs[i + 1] ?? 0;
      return a + (c - a) * (k - i);
    };
  const canopyXs = between(canopyFront - 0.025, canopyBack + 0.03);
  patch(parts.windows, tint, [5.06, 6, 6.94], canopyXs.length - 1, along(canopyXs), 0.004);
  const screenXs = between(screenFront - 0.03, screenBack + 0.04);
  patch(parts.windows, tint, [4.1, 5, 6, 7, 7.9], screenXs.length - 1, along(screenXs), 0.004);
  for (const side of sides) {
    const ss = side < 0 ? [3.05, 3.5, 3.95] : [8.05, 8.5, 8.95];
    // DLO: a long, low band whose rear edge sweeps down with the hatch.
    const lower = (s: number): number => (side < 0 ? s - 3 : 9 - s);
    patch(
      parts.windows,
      tint,
      ss,
      7,
      (s, f) => {
        const u = lower(s);
        const front = 0.98 + (0.3 - 0.98) * u;
        const rear = -1.62 + (-1.04 + 1.62) * u;
        return front + (rear - front) * f;
      },
      0.004,
    );
  }
  smoothSurface(parts.windows, glassStart, parts.windows.vertexCount);

  // Wheelhouses: dark liners from the arch edge in to an oversize inner wall.
  for (const side of sides)
    for (const axle of AXLES) {
      const start = parts.rubber.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = (i * Math.PI) / archN,
          c = ((i + 1) * Math.PI) / archN;
        const edge = (angle: number, y: number): Vec3 => {
          const x = axle + ARCH_R * Math.cos(angle);
          return [x, side * (y < 0 ? 0.93 * halfWidth(x) : y), WHEEL_R + ARCH_R * Math.sin(angle)];
        };
        quad(parts.rubber, [edge(a, -1), edge(c, -1), edge(c, 0.6), edge(a, 0.6)], liner, [
          axle,
          0,
          WHEEL_R,
        ]);
      }
      smoothSurface(parts.rubber, start, parts.rubber.vertexCount);
      quad(
        parts.rubber,
        [
          [axle - 0.5, side * 0.6, 0.2],
          [axle + 0.5, side * 0.6, 0.2],
          [axle + 0.5, side * 0.6, 0.78],
          [axle - 0.5, side * 0.6, 0.78],
        ],
        liner,
        [axle, 0, WHEEL_R],
      );
      ultraWheel(parts, look, axle, side);
    }

  // Nose: a closed face with one light blade across it, wrapping the corners.
  const noseX = (nose[0]?.[0] ?? NOSE) + 0.003;
  const noseTop = Math.max(...nose.map((p) => p[2]));
  const barZ = noseTop - 0.045;
  const noseW = (z: number): number => sideAt(nose, z)[1];
  const blade = (
    mesh: MeshData,
    path: readonly Vec3[],
    z0: number,
    z1: number,
    paint: Paint,
    centre: Vec3,
  ): void => {
    for (let i = 0; i + 1 < path.length; i++) {
      const p = path[i],
        q = path[i + 1];
      if (!p || !q) continue;
      quad(
        mesh,
        [
          [p[0], p[1], z0],
          [q[0], q[1], z0],
          [q[0], q[1], z1],
          [p[0], p[1], z1],
        ],
        paint,
        centre,
      );
    }
  };
  /** The light's path round one front corner, outward from y = from. */
  const wrap = (
    side: number,
    z: number,
    from: number,
    ends: readonly number[],
    out: number,
  ): Vec3[] => {
    const path: Vec3[] = [[noseX + out, side * from, z]];
    path.push([noseX + out, side * (noseW(z) - 0.004), z]);
    for (const x of ends) {
      const [px, py] = sideAt(ring(x, sillLine(x), ULTRA_HALF), z);
      path.push([px, side * (py + out), z]);
    }
    return path;
  };
  const ringR = 0.052;
  for (const side of sides) {
    // Smoked band behind the blade, so the face reads as one graphic strip.
    blade(parts.windows, wrap(side, barZ, 0, [2.1, 2.04], 0.002), barZ - 0.03, barZ + 0.026, trim, [
      1.6,
      0,
      barZ,
    ]);
    blade(
      parts.glow,
      wrap(side, barZ, ringR + 0.012, [2.1, 2.04, 1.96], 0.005),
      barZ - 0.009,
      barZ + 0.009,
      head,
      [1.6, 0, barZ],
    );
    // A thin running-light line carries the blade back along the wing.
    blade(
      parts.glow,
      wrap(side, barZ, 0, [1.96, 1.86, 1.76], 0.005).slice(2),
      barZ - 0.004,
      barZ + 0.004,
      drl,
      [1.6, 0, barZ],
    );
    // Lamp units: a dark lens under each corner with three projector cells.
    const lensZ0 = barZ - 0.115,
      lensZ1 = barZ - 0.045;
    const outer = noseW(lensZ0) - 0.035;
    quad(
      parts.windows,
      [
        [noseX + 0.002, side * 0.36, lensZ0],
        [noseX + 0.002, side * outer, lensZ0],
        [noseX + 0.002, side * (outer + 0.03), lensZ1],
        [noseX + 0.002, side * 0.33, lensZ1],
      ],
      trim,
      [1.6, side * 0.5, barZ],
    );
    for (let i = 0; i < 3; i++) {
      const y = 0.4 + i * 0.075;
      quad(
        parts.glow,
        [
          [noseX + 0.005, side * y, lensZ0 + 0.018],
          [noseX + 0.005, side * (y + 0.045), lensZ0 + 0.018],
          [noseX + 0.005, side * (y + 0.045), lensZ1 - 0.016],
          [noseX + 0.005, side * y, lensZ1 - 0.016],
        ],
        head,
        [1.6, side * y, barZ],
      );
    }
    const ind = outer - 0.02;
    quad(
      parts.glow,
      [
        [noseX + 0.005, side * (ind - 0.05), lensZ0 + 0.018],
        [noseX + 0.005, side * ind, lensZ0 + 0.018],
        [noseX + 0.005, side * (ind + 0.012), lensZ1 - 0.016],
        [noseX + 0.005, side * (ind - 0.05), lensZ1 - 0.016],
      ],
      indicator(side),
      [1.6, side * ind, barZ],
    );
  }
  // The round marque: a lit ring at the blade's centre.
  ringShape(parts.glow, noseX + 0.006, barZ, ringR, ringR - 0.016, head, 1, 14);
  polygon(
    parts.body,
    Array.from({ length: 7 }, (_, i): Vec3 => {
      const a = (i * 2 * Math.PI) / 7;
      return [noseX + 0.004, (ringR - 0.016) * Math.cos(a), barZ + (ringR - 0.016) * Math.sin(a)];
    }),
    look.paint,
    [noseX - 1, 0, barZ],
  );
  // Lower face: a slim dark intake lip, the plate and a radar window.
  const addBox = (
    material: 'metal' | 'rubber' | 'paint' | 'glow' | 'glass',
    size: Vec3,
    pos: Vec3,
    p: Paint,
    bev = 0,
  ): void => {
    b.add(material, box(...size, p, bev), place(pos[0], pos[1], pos[2] - size[2] / 2));
  };
  const lowFace = Math.min(...nose.map((p) => p[2]));
  addBox(
    'rubber',
    [0.06, noseW(lowFace + 0.06) * 2 - 0.1, 0.07],
    [noseX - 0.02, 0, lowFace + 0.05],
    trim,
  );
  addBox('metal', [0.02, 0.44, 0.1], [noseX + 0.005, 0, 0.47], pale);
  plateMarks(parts.rubber, noseX + 0.016, 0.47, 1);

  // Tail: a dark glossy panel carrying a full-width light strip.
  const tailX = (back[0]?.[0] ?? TAIL) - 0.003;
  const tailTop = Math.max(...back.map((p) => p[2]));
  const stripZ = tailTop - 0.075;
  const tailW = (z: number): number => sideAt(back, z)[1];
  const tailWrap = (
    side: number,
    z: number,
    from: number,
    ends: readonly number[],
    out: number,
  ): Vec3[] => {
    const path: Vec3[] = [[tailX - out, side * from, z]];
    path.push([tailX - out, side * (tailW(z) - 0.004), z]);
    for (const x of ends) {
      const [px, py] = sideAt(ring(x, sillLine(x), ULTRA_HALF), z);
      path.push([px, side * (py + out), z]);
    }
    return path;
  };
  for (const side of sides) {
    blade(
      parts.windows,
      tailWrap(side, stripZ, 0, [-2.1, -2.05], 0.002),
      stripZ - 0.055,
      stripZ + 0.05,
      trim,
      [-1.6, 0, stripZ],
    );
    blade(
      parts.glow,
      tailWrap(side, stripZ, 0.07, [-2.1, -2.05, -1.98], 0.005),
      stripZ - 0.014,
      stripZ + 0.014,
      tail,
      [-1.6, 0, stripZ],
    );
    // Indicator and reverse cells under the strip's outer ends.
    const y = tailW(stripZ - 0.035) - 0.08;
    quad(
      parts.glow,
      [
        [tailX - 0.006, side * (y - 0.07), stripZ - 0.045],
        [tailX - 0.006, side * y, stripZ - 0.045],
        [tailX - 0.006, side * y, stripZ - 0.024],
        [tailX - 0.006, side * (y - 0.07), stripZ - 0.024],
      ],
      indicator(side),
      [-1.6, side * y, stripZ],
    );
    quad(
      parts.glow,
      [
        [tailX - 0.006, side * 0.275, 0.455],
        [tailX - 0.006, side * 0.365, 0.455],
        [tailX - 0.006, side * 0.365, 0.485],
        [tailX - 0.006, side * 0.275, 0.485],
      ],
      side > 0 ? reverse : tail,
      [tailX + 1, side * 0.32, 0.47],
    );
  }
  ringShape(parts.glow, tailX - 0.006, stripZ, 0.045, 0.031, tail, -1, 12);
  // Plate recess, diffuser and the roof-edge spoiler lip.
  addBox('metal', [0.02, 0.44, 0.1], [tailX - 0.005, 0, stripZ - 0.2], pale);
  plateMarks(parts.rubber, tailX - 0.016, stripZ - 0.2, -1);
  const tailLow = Math.min(...back.map((p) => p[2]));
  addBox(
    'rubber',
    [0.08, tailW(tailLow + 0.05) * 2 - 0.08, 0.08],
    [tailX + 0.02, 0, tailLow + 0.05],
    trim,
  );
  // Diffuser fins under the tail.
  for (const y of [-0.42, -0.15, 0.15, 0.42])
    for (const out of [-1, 1])
      quad(
        parts.rubber,
        [
          [tailX + 0.01, y, tailLow + 0.015],
          [tailX + 0.32, y, tailLow + 0.015],
          [tailX + 0.32, y, tailLow - 0.01],
          [tailX + 0.01, y, tailLow - 0.025],
        ],
        trim,
        [tailX + 0.15, y - out, tailLow],
      );
  if (look.spoiler) {
    // A slim lip on the hatch, its trailing edge lifted clear of the body.
    const ss = [4.3, 5, 6, 7, 7.7];
    const lift = (q: Vec3): Vec3 => [q[0], q[1], q[2] + 0.02];
    for (let j = 0; j + 1 < ss.length; j++) {
      const s0 = ss[j] ?? 0,
        s1 = ss[j + 1] ?? 0;
      const a0 = surface(-1.99, s0, 0.002),
        a1 = surface(-1.99, s1, 0.002),
        t0 = lift(surface(-2.1, s0, 0.004)),
        t1 = lift(surface(-2.1, s1, 0.004));
      const below = surface(-2.04, (s0 + s1) / 2, -0.3);
      quad(parts.body, [a0, a1, t1, t0], look.roof ?? look.paint, below);
      const d0 = surface(-2.1, s0, 0.004),
        d1 = surface(-2.1, s1, 0.004);
      quad(parts.rubber, [t0, t1, d1, d0], trim, [0, 0, (t0[2] + d0[2]) / 2]);
    }
  }

  // Sides: shut lines, flush handles, camera pods, sill blade, charge port.
  const seam: Paint = {
    color: [look.paint.color[0] * 0.55, look.paint.color[1] * 0.55, look.paint.color[2] * 0.55],
  };
  for (const side of sides) {
    const ss = side < 0 ? [0.25, 1, 2, 2.95] : [9.05, 10, 11, 11.75];
    for (const x of [0.88, -0.17, -0.88])
      patch(parts.body, seam, ss, 1, (_s, f) => x - f * 0.008, 0.002);
    for (const x of [0.5, -0.5])
      patch(
        parts.metal,
        steel,
        side < 0 ? [2.55, 2.68] : [9.32, 9.45],
        1,
        (_s, f) => x - f * 0.17,
        0.003,
      );
    patch(
      parts.rubber,
      trim,
      side < 0 ? [0, 0.18] : [11.82, 12],
      3,
      (_s, f) => 0.9 - f * 1.79,
      0.004,
    );
    if (look.sillLight)
      patch(
        parts.glow,
        accent,
        side < 0 ? [0.17, 0.22] : [11.78, 11.83],
        3,
        (_s, f) => 0.84 - f * 1.66,
        0.007,
      );
    // Camera pod on a short stalk, where a mirror would be.
    const [bz, by] = stationAt(0.78, 0, 'B');
    addBox('rubber', [0.13, 0.085, 0.06], [0.76, side * (by + 0.055), bz + 0.035], trim, 0.012);
    addBox('rubber', [0.05, 0.05, 0.025], [0.77, side * (by + 0.012), bz + 0.02], trim);
    // Repeater on the pod's outer face, a lit lens at its tip.
    const pod: Vec3 = [0.76, side * (by + 0.055), bz + 0.035];
    quad(
      parts.glow,
      [
        [0.81, side * (by + 0.099), bz + 0.014],
        [0.73, side * (by + 0.099), bz + 0.014],
        [0.73, side * (by + 0.099), bz + 0.024],
        [0.81, side * (by + 0.099), bz + 0.024],
      ],
      indicator(side),
      pod,
    );
    quad(
      parts.glow,
      [
        [0.827, side * (by + 0.035), bz + 0.028],
        [0.827, side * (by + 0.08), bz + 0.028],
        [0.827, side * (by + 0.08), bz + 0.046],
        [0.827, side * (by + 0.035), bz + 0.046],
      ],
      sensor,
      pod,
    );
  }
  // Charge port flap on the left rear wing.
  patch(parts.body, seam, [9.15, 9.72], 1, (_s, f) => -1.74 - f * 0.12, 0.002);
  patch(parts.body, look.paint, [9.19, 9.68], 1, (_s, f) => -1.745 - f * 0.11, 0.004);
  if (look.chargeRing) {
    const cx = -1.8,
      cs = 9.435;
    const k = Math.hypot(...surface(cx, 9, 0).map((v, i) => v - (surface(cx, 10, 0)[i] ?? 0)));
    const at = (r: number, t: number): Vec3 =>
      surface(cx + r * Math.cos(t), cs - (r * Math.sin(t)) / k, 0.006);
    const inner = surface(cx, cs, -0.3);
    for (let i = 0; i < 10; i++) {
      const t0 = (i * Math.PI) / 5,
        t1 = ((i + 1) * Math.PI) / 5;
      quad(parts.glow, [at(0.03, t0), at(0.03, t1), at(0.021, t1), at(0.021, t0)], accent, inner);
    }
  }
  // Fitted kit: a slim sensor pod on the roof bow between the glass panels.
  {
    const x = (canopyBack + screenFront) / 2;
    const z = roofLine(x);
    // A lidar bar: dark housing, a lit window facing forward.
    addBox('rubber', [0.12, 0.36, 0.045], [x, 0, z + 0.03], trim, 0.015);
    quad(
      parts.glow,
      [
        [x + 0.0605, -0.14, z + 0.021],
        [x + 0.0605, 0.14, z + 0.021],
        [x + 0.0605, 0.14, z + 0.037],
        [x + 0.0605, -0.14, z + 0.037],
      ],
      sensor,
      [x, 0, z + 0.03],
    );
  }

  b.add('paint', parts.body)
    .add('metal', parts.metal)
    .add('glass', parts.windows)
    .add('rubber', parts.rubber)
    .add('glow', parts.glow);
  return b.build();
}

function plateMarks(mesh: MeshData, x: number, z: number, direction: number): void {
  for (let i = 0; i < 4; i++) {
    const y = -0.12 + 0.08 * i;
    quad(
      mesh,
      [
        [x, y - 0.014, z - 0.022],
        [x, y + 0.014, z - 0.022],
        [x, y + 0.014, z + 0.022],
        [x, y - 0.014, z + 0.022],
      ],
      trim,
      [x - direction, 0, z],
    );
  }
}

function ringShape(
  mesh: MeshData,
  x: number,
  z: number,
  r0: number,
  r1: number,
  paint: Paint,
  direction: number,
  n: number,
): void {
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    const p = (r: number, t: number): Vec3 => [x, r * Math.cos(t), z + r * Math.sin(t)];
    quad(mesh, [p(r0, a), p(r0, c), p(r1, c), p(r1, a)], paint, [x - direction, 0, z]);
  }
}

/** An aero wheel: a tyre with a rounded sidewall, a bright lip, a dished cover. */
function ultraWheel(parts: Parts, look: Look, x: number, side: number): void {
  const n = 15,
    y = side * 0.862,
    z = WHEEL_R;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  const lip = y + side * 0.002;
  const well = y - side * 0.014;
  const hubY = y - side * 0.03;
  const cover = look.darkWheels ? color(0x262b31) : color(0xa9b6ba);
  const bright = color(0xdde7e6);
  const treadStart = parts.rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      parts.rubber,
      [
        p(WHEEL_R, a, y - side * 0.02),
        p(WHEEL_R, c, y - side * 0.02),
        p(WHEEL_R, c, side * 0.66),
        p(WHEEL_R, a, side * 0.66),
      ],
      tyre,
      [x, 0, z],
    );
  }
  smoothSurface(parts.rubber, treadStart, parts.rubber.vertexCount);
  const wallStart = parts.rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      parts.rubber,
      [p(WHEEL_R, a, y - side * 0.02), p(WHEEL_R, c, y - side * 0.02), p(0.25, c), p(0.25, a)],
      tyre,
      [x, 0, z],
    );
  }
  smoothSurface(parts.rubber, wallStart, parts.rubber.vertexCount);
  // The tyre's inner wall, so the tread never shows from inside under the body.
  polygon(
    parts.rubber,
    Array.from({ length: 10 }, (_, i) =>
      p(
        WHEEL_R / Math.cos(Math.PI / 10),
        -Math.PI / 2 + Math.PI / 10 + (i * Math.PI) / 5,
        side * 0.66,
      ),
    ),
    tyre,
    [x, side * 2, z],
  );
  // A smooth disc with a turbine relief: ten twisted blades, each lifted at
  // its leading edge so the facets catch the light in turn.
  const blades = 10,
    twist = 0.55;
  const shade: Paint = {
    color: [cover.color[0] * 0.78, cover.color[1] * 0.78, cover.color[2] * 0.78],
  };
  const rim = 0.25 / Math.cos(Math.PI / blades);
  for (let i = 0; i < blades; i++) {
    const a = (i * 2 * Math.PI) / blades,
      c = ((i + 1) * 2 * Math.PI) / blades;
    quad(
      parts.metal,
      [p(rim, a, lip), p(rim, c, lip), p(0.228, c, well), p(0.228, a, well)],
      bright,
      [x, 0, z],
    );
    const raise = side * 0.007;
    quad(
      parts.metal,
      [
        p(0.228, a, well),
        p(0.228, c, well + raise),
        p(0.075, c + twist, hubY + raise),
        p(0.075, a + twist, hubY),
      ],
      i % 2 === 0 ? cover : shade,
      [x, 0, z],
    );
  }
  polygon(
    parts.metal,
    Array.from({ length: 5 }, (_, i) => p(0.095, (i * 2 * Math.PI) / 5, hubY + side * 0.012)),
    bright,
    [x, 0, z],
  );
}

// ---------------------------------------------------------------------------

function polygon(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
  const a = points[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < points.length; i++) {
    let c = points[i];
    let d = points[i + 1];
    if (c === undefined || d === undefined) continue;
    const ux = c[0] - a[0],
      uy = c[1] - a[1],
      uz = c[2] - a[2],
      vx = d[0] - a[0],
      vy = d[1] - a[1],
      vz = d[2] - a[2];
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) < 1e-9) continue;
    const n = faceNormal(a, c, d);
    const mid: Vec3 = [
      (a[0] + c[0] + d[0]) / 3 - centre[0],
      (a[1] + c[1] + d[1]) / 3 - centre[1],
      (a[2] + c[2] + d[2]) / 3 - centre[2],
    ];
    if (n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  }
}
function quad(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
  polygon(mesh, points, paint, centre);
}
function disc(
  mesh: MeshData,
  x: number,
  y: number,
  z: number,
  r: number,
  paint: Paint,
  direction: number,
  n: number,
): void {
  polygon(
    mesh,
    Array.from({ length: n }, (_, i): Vec3 => [
      x,
      y + r * Math.cos((i * 2 * Math.PI) / n),
      z + r * Math.sin((i * 2 * Math.PI) / n),
    ]),
    paint,
    [x - direction, y, z],
  );
}

/** Average adjoining face normals inside one surface; creases over ~28° stay sharp. */
function smoothSurface(mesh: MeshData, start: number, end: number): void {
  const groups = new Map<string, number[]>();
  const originals = mesh.normals.slice();
  for (let i = start; i < end; i++) {
    const p = i * 3;
    const key = [mesh.positions[p], mesh.positions[p + 1], mesh.positions[p + 2]]
      .map((v) => Math.round((v ?? 0) * 100000))
      .join(',');
    const group = groups.get(key) ?? [];
    group.push(i);
    groups.set(key, group);
  }
  for (const group of groups.values())
    for (const i of group) {
      const p = i * 3,
        nx = originals[p] ?? 0,
        ny = originals[p + 1] ?? 0,
        nz = originals[p + 2] ?? 0;
      let x = 0,
        y = 0,
        z = 0;
      for (const j of group) {
        const q = j * 3,
          ax = originals[q] ?? 0,
          ay = originals[q + 1] ?? 0,
          az = originals[q + 2] ?? 0;
        if (nx * ax + ny * ay + nz * az < 0.88) continue;
        x += ax;
        y += ay;
        z += az;
      }
      const length = Math.hypot(x, y, z);
      if (length > 0) {
        mesh.normals[p] = x / length;
        mesh.normals[p + 1] = y / length;
        mesh.normals[p + 2] = z / length;
      }
    }
}

/** Each pane is a quad; gently bowed normals suggest curved glass. */
function curveGlassNormals(mesh: MeshData): void {
  for (let first = 0; first + 5 < mesh.vertexCount; first += 6) {
    let cx = 0,
      cy = 0,
      cz = 0;
    for (let j = 0; j < 6; j++) {
      const k = (first + j) * 3;
      cx += (mesh.positions[k] ?? 0) / 6;
      cy += (mesh.positions[k + 1] ?? 0) / 6;
      cz += (mesh.positions[k + 2] ?? 0) / 6;
    }
    for (let j = 0; j < 6; j++) {
      const k = (first + j) * 3,
        nx = mesh.normals[k] ?? 0,
        ny = mesh.normals[k + 1] ?? 0,
        nz = mesh.normals[k + 2] ?? 0;
      const dx = (mesh.positions[k] ?? 0) - cx,
        dy = (mesh.positions[k + 1] ?? 0) - cy,
        dz = (mesh.positions[k + 2] ?? 0) - cz;
      const alongNormal = dx * nx + dy * ny + dz * nz;
      const x = nx + 0.045 * (dx - alongNormal * nx),
        y = ny + 0.045 * (dy - alongNormal * ny),
        z = nz + 0.045 * (dz - alongNormal * nz);
      const length = Math.hypot(x, y, z);
      mesh.normals[k] = x / length;
      mesh.normals[k + 1] = y / length;
      mesh.normals[k + 2] = z / length;
    }
  }
}
