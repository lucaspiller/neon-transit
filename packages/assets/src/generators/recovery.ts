import { ShapeUtils, Vector2 } from 'three';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { AssetBuild } from '../kit/build.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { truck } from './truck.ts';
import { solidTube } from './vehicle-tube.ts';
import { bezier } from '../kit/shapes.ts';

const teal: Paint = { color: srgb(0x17484a) };
const tealLight: Paint = { color: srgb(0x608887) };
const dark: Paint = { color: srgb(0x252c2c) };
const steel: Paint = { color: srgb(0x9ca8a3) };
const ochre: Paint = { color: srgb(0xb87519) };
const ivory: Paint = { color: srgb(0xe5c997) };
const tail: Paint = { color: light(0xff3020, 1.2), facade: [CarLamp.tail, 0, 0, 0] };
const work: Paint = { color: light(0xc9f3ff, 1.2) };
const cyan: Paint = { color: light(0x55d7e8, 0.8) };

/** An open-bottom prism. Its buried underside never needs drawing. */
function shell(
  m: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
): void {
  m.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], p);
  m.quad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], p);
  m.quad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], p);
  m.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], p);
  m.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], p);
}

/** A side-facing painted graphic, mirrored so it faces out on either flank. */
function sideQuad(
  m: MeshData,
  side: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  y: number,
  p: Paint,
): void {
  const a: Vec3 = [x0, side * y, z0],
    b: Vec3 = [x1, side * y, z0];
  const c: Vec3 = [x1, side * y, z1],
    d: Vec3 = [x0, side * y, z1];
  if (side < 0) m.quad(a, b, c, d, p);
  else m.quad(b, a, d, c, p);
}

/** Raised tapered boom, painted with a light top and dark sides. */
function boom(m: MeshData): void {
  const rear = -3.45,
    front = 0.42;
  const a = 3.18,
    b = 1.82,
    h = 0.55,
    w = 0.39;
  m.quad([rear, -w, a], [front, -w, b], [front, -w, b + h], [rear, -w, a + h], teal);
  m.quad([front, w, b], [rear, w, a], [rear, w, a + h], [front, w, b + h], teal);
  m.quad([rear, w, a], [rear, -w, a], [rear, -w, a + h], [rear, w, a + h], dark);
  m.quad([front, -w, b], [front, w, b], [front, w, b + h], [front, -w, b + h], dark);
  m.quad([rear, -w, a + h], [front, -w, b + h], [front, w, b + h], [rear, w, a + h], tealLight);
}

/** Slim ribbons for the arched hydraulic hoses and the open hanging hook. */
function ribbon(
  m: MeshData,
  points: readonly (readonly [number, number])[],
  y: number,
  width: number,
  p: Paint,
): void {
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i],
      b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    const dx = b[0] - a[0],
      dz = b[1] - a[1];
    const scale = width / (2 * Math.hypot(dx, dz));
    const ox = -dz * scale,
      oz = dx * scale;
    const v0: Vec3 = [a[0] + ox, y, a[1] + oz],
      v1: Vec3 = [b[0] + ox, y, b[1] + oz];
    const v2: Vec3 = [b[0] - ox, y, b[1] - oz],
      v3: Vec3 = [a[0] - ox, y, a[1] - oz];
    m.quad(v0, v1, v2, v3, p);
    m.quad(v3, v2, v1, v0, p);
  }
}

/** Eight-sided transverse winch drum; the end faces and a few cable bands carry the detail. */
function winch(m: MeshData): void {
  const n = 8,
    x = -2.05,
    z = 2.14,
    r = 0.3;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      b = ((i + 1) * 2 * Math.PI) / n;
    const ax = x + r * Math.cos(a),
      az = z + r * Math.sin(a);
    const bx = x + r * Math.cos(b),
      bz = z + r * Math.sin(b);
    m.quad([ax, -0.36, az], [ax, 0.36, az], [bx, 0.36, bz], [bx, -0.36, bz], dark);
    m.tri([x, -0.36, z], [ax, -0.36, az], [bx, -0.36, bz], steel, [
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    m.tri([x, 0.36, z], [bx, 0.36, bz], [ax, 0.36, az], steel, [
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
  }
  for (const y of [-0.24, 0, 0.24]) {
    m.quad(
      [x - 0.21, y - 0.025, z + 0.22],
      [x + 0.21, y - 0.025, z + 0.22],
      [x + 0.21, y + 0.025, z + 0.22],
      [x - 0.21, y + 0.025, z + 0.22],
      steel,
    );
  }
}

export function recovery(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  if (detail === 'ultra') return recoveryUltra(seed);
  const b = truck(detail, 0xe9a226, seed);
  const near = detail !== 'low' && detail !== 'lowest';
  const high = detail === 'high';
  const random = new Random(seed),
    base = srgb(0xe9a226);
  const yellow: Paint = {
    color: [
      base[0] * random.range(0.78, 1.16),
      base[1] * random.range(0.78, 1.16),
      base[2] * random.range(0.78, 1.16),
    ],
  };
  const paint = new MeshData(),
    metal = new MeshData(),
    glow = new MeshData();
  shell(paint, -4.47, 1.88, -1.22, 1.22, 1.15, 1.83, yellow);
  boom(paint);
  // Tail lamps are retained even on the furthest model.
  for (const side of [-1, 1]) {
    const y = side * 0.99;
    glow.quad(
      [-4.48, y - 0.14, 1.25],
      [-4.48, y - 0.14, 1.39],
      [-4.48, y + 0.14, 1.39],
      [-4.48, y + 0.14, 1.25],
      tail,
    );
  }
  if (detail !== 'lowest') {
    // Electric cooling cabinet and compact underlift complete the silhouette.
    shell(paint, 1.12, 1.87, -0.85, 0.85, 1.83, 2.75, teal);
    sideQuad(metal, -1, -4.35, -3.65, 1.02, 1.16, 0.4, dark);
    sideQuad(metal, 1, -4.35, -3.65, 1.02, 1.16, 0.4, dark);
    // Yellow-and-black rear warning panels: two big, unmistakable diagonals.
    for (const side of [-1, 1]) {
      const a = side * 0.05,
        c = side * 0.85;
      const v0: Vec3 = [-4.485, a, 1.42],
        v1: Vec3 = [-4.485, a, 1.58];
      const v2: Vec3 = [-4.485, c, 1.78],
        v3: Vec3 = [-4.485, c, 1.62];
      if (side > 0) paint.quad(v0, v1, v2, v3, dark);
      else paint.quad(v3, v2, v1, v0, dark);
    }
  }
  if (near) {
    // Low equipment lockers sit along both sides of the working deck.
    for (const side of [-1, 1]) {
      shell(paint, -4.1, 1.0, side < 0 ? -1.2 : 0.65, side < 0 ? -0.65 : 1.2, 1.83, 2.09, yellow);
      for (const x of [-3.4, -2.15, -0.9, 0.35]) {
        sideQuad(paint, side, x - 0.52, x + 0.52, 1.33, 1.68, 1.225, ochre);
      }
      sideQuad(metal, side, 1.24, 1.75, 2.0, 2.55, 0.855, dark);
      sideQuad(glow, side, 1.38, 1.68, 2.59, 2.64, 0.86, cyan);
      if (high) {
        // A barrel and slimmer piston meet at a visible stepped joint.
        metal.append(
          solidTube(
            [
              [0.38, side * 0.52, 1.91],
              [-0.51, side * 0.52, 2.5],
            ],
            0.13,
            dark,
            4,
          ),
        );
        metal.append(
          solidTube(
            [
              [-0.51, side * 0.52, 2.5],
              [-1.12, side * 0.52, 2.91],
            ],
            0.075,
            steel,
            4,
          ),
        );
      } else {
        ribbon(
          metal,
          [
            [0.38, 2.0],
            [-1.12, 2.95],
          ],
          side * 0.52,
          0.16,
          steel,
        );
      }
      // Correct reading direction on both sides.
      sideQuad(paint, side, -2.18, -0.48, 1.34, 1.8, 1.235, dark);
      for (const [x, z, w, h] of [
        [-1.79, 1.4, 0.08, 0.32],
        [-1.49, 1.4, 0.08, 0.32],
        [-1.64, 1.4, 0.38, 0.07],
        [-1.64, 1.65, 0.38, 0.07],
        [-0.93, 1.4, 0.08, 0.32],
        [-1.08, 1.53, 0.38, 0.07],
        [-1.23, 1.57, 0.08, 0.15],
      ] as const) {
        const cx = side > 0 ? -2.66 - x : x;
        sideQuad(paint, side, cx - w / 2, cx + w / 2, z, z + h, 1.24, ivory);
      }
    }
    winch(metal);
    // The hoist cable and open hook meet the underside of the boom.
    if (high) {
      metal.append(
        solidTube(
          [
            [-3.37, 0, 3.2],
            [-3.37, 0, 2.47],
            [-3.4, 0, 2.25],
            [-3.53, 0, 2.19],
            [-3.65, 0, 2.25],
            [-3.65, 0, 2.34],
          ],
          0.055,
          steel,
          4,
        ),
      );
    } else {
      ribbon(
        metal,
        [
          [-3.37, 3.2],
          [-3.37, 2.47],
          [-3.4, 2.25],
          [-3.53, 2.19],
          [-3.65, 2.25],
          [-3.65, 2.34],
        ],
        0,
        0.09,
        steel,
      );
    }
    for (const side of [-1, 1]) {
      glow.quad(
        [-4.49, side * 1.05 - 0.1, 1.68],
        [-4.49, side * 1.05 - 0.1, 1.8],
        [-4.49, side * 1.05 + 0.1, 1.8],
        [-4.49, side * 1.05 + 0.1, 1.68],
        work,
      );
    }
  }
  if (high) {
    // Each hose begins inside the boom and ends in the side of the pump deck.
    for (const side of [-1, 1]) {
      metal.append(
        solidTube(
          [
            [-1.62, side * 0.36, 3.08],
            [-1.38, side * 0.64, 3.27],
            [-0.95, side * 0.72, 3.29],
            [-0.48, side * 0.73, 3.12],
            [0.02, side * 0.73, 2.69],
            [0.36, side * 0.73, 2.04],
          ],
          0.085,
          dark,
          4,
        ),
      );
    }
    // Cast pivot and stowed towing crossbar put weight beneath the mechanism.
    shell(metal, 0.08, 0.72, -0.5, 0.5, 1.83, 2.18, dark);
    shell(metal, -4.44, -3.72, -0.34, 0.34, 1.0, 1.18, teal);
    shell(metal, -4.43, -4.24, -0.88, 0.88, 1.02, 1.18, dark);
    // Light telescope stage and a graphic spool on the open deck.
    paint.quad(
      [-3.55, -0.28, 3.77],
      [-1.9, -0.28, 3.2],
      [-1.9, 0.28, 3.2],
      [-3.55, 0.28, 3.77],
      steel,
    );
  }
  b.add('paint', paint).add('metal', metal).add('glow', glow);
  return b.build();
}

// ---------------------------------------------------------------- ultra

type Section = readonly (readonly [number, number])[];

/** A section with chamfered corners, w wide and h high: bottom, chamfer, side, ... in order. */
function oct(w: number, h: number, c: number): Section {
  const x = w / 2,
    y = h / 2;
  return [
    [-x + c, -y],
    [x - c, -y],
    [x, -y + c],
    [x, y - c],
    [x - c, y],
    [-x + c, y],
    [-x, y - c],
    [-x, -y + c],
  ];
}

/** A plain rectangular section: bottom, side, top, side. */
function box(w: number, h: number): Section {
  const x = w / 2,
    y = h / 2;
  return [
    [-x, -y],
    [x, -y],
    [x, y],
    [-x, y],
  ];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const mid = (pts: readonly Vec3[]): Vec3 =>
  pts.reduce<Vec3>((m, p) => add(m, p, 1 / pts.length), [0, 0, 0]);

/** A convex polygon fanned into triangles facing away from `inside`. */
function poly(m: MeshData, pts: readonly Vec3[], paint: Paint, inside: Vec3): void {
  const a = pts[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    let b = pts[i],
      c = pts[i + 1];
    if (b === undefined || c === undefined) continue;
    const n = faceNormal(a, b, c);
    const d = sub(mid([a, b, c]), inside);
    if (n[0] * d[0] + n[1] * d[1] + n[2] * d[2] < 0) [b, c] = [c, b];
    m.tri(a, b, c, paint, [
      [a[0] + a[1], a[2]],
      [b[0] + b[1], b[2]],
      [c[0] + c[1], c[2]],
    ]);
  }
}

/** Side and up vectors across an axis (side is horizontal). */
function across(d: Vec3): [Vec3, Vec3] {
  const side = Math.abs(d[2]) > 0.95 ? ([0, 1, 0] as Vec3) : unit(cross([0, 0, 1], d));
  return [side, cross(d, side)];
}

/**
 * A straight member from a to b whose section tapers from `sa` to `sb`,
 * each face painted by its edge (`paints` cycles), ends capped.
 */
function beam(
  m: MeshData,
  a: Vec3,
  b: Vec3,
  sa: Section,
  sb: Section,
  paints: readonly Paint[],
  caps = true,
): void {
  const [side, up] = across(unit(sub(b, a)));
  const ring = (c: Vec3, s: Section): Vec3[] => s.map(([u, v]) => add(add(c, side, u), up, v));
  const ra = ring(a, sa),
    rb = ring(b, sb),
    axis = mid([a, b]);
  for (let j = 0; j < ra.length; j++) {
    const k = (j + 1) % ra.length;
    const q = [ra[j], ra[k], rb[k], rb[j]].filter((p): p is Vec3 => p !== undefined);
    poly(m, q, paints[j % paints.length] ?? dark, axis);
  }
  if (caps) {
    poly(m, ra, paints[0] ?? dark, b);
    poly(m, rb, paints[0] ?? dark, a);
  }
}

/** A chamfered block between two corners, its long axis along x. */
function block3(
  m: MeshData,
  [x0, y0, z0]: Vec3,
  [x1, y1, z1]: Vec3,
  c: number,
  paints: readonly Paint[],
): void {
  const y = (y0 + y1) / 2,
    z = (z0 + z1) / 2;
  // Chamfers under 4 cm don't read at any distance; small parts stay plain boxes.
  const s = c < 0.035 ? box(y1 - y0, z1 - z0) : oct(y1 - y0, z1 - z0, c);
  beam(m, [x0, y, z], [x1, y, z], s, s, paints);
}

/** A round bar from a to b with end discs (the tube helper leaves them open). */
function rod(m: MeshData, a: Vec3, b: Vec3, r: number, paint: Paint, n = 8, caps = true): void {
  m.append(solidTube([a, b], r, paint, n));
  if (!caps) return;
  const d = unit(sub(b, a));
  const [side, up] = across(d);
  for (const [c, o] of [
    [a, b],
    [b, a],
  ] as const) {
    const pts = Array.from({ length: n }, (_, i) => {
      const t = (i / n) * Math.PI * 2;
      return add(add(c, side, Math.cos(t) * r * 0.98), up, Math.sin(t) * r * 0.98);
    });
    poly(m, pts, paint, o);
  }
}

/** A quad on the rear face (x), facing back. */
function rearQuad(
  m: MeshData,
  x: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
): void {
  m.quad([x, y1, z0], [x, y0, z0], [x, y0, z1], [x, y1, z1], p);
}

/** Seven-segment stencil: which of a b c d e f g each digit lights. */
const DIGITS = [
  'abcdef',
  'bc',
  'abdeg',
  'abcdg',
  'bcfg',
  'acdfg',
  'acdefg',
  'abc',
  'abcdefg',
  'abcdfg',
];

/** Close-up recovery body: sculpted skirts round the tandem, layered boom and live hydraulics. */
function recoveryUltra(seed: number): AssetBuild {
  const b = truck('ultra', 0xe9a226, seed);
  const random = new Random(seed),
    base = srgb(0xe9a226);
  // Same draws as the other levels first, so a seed keeps its paint across detail.
  const yellow: Paint = {
    color: [
      base[0] * random.range(0.78, 1.16),
      base[1] * random.range(0.78, 1.16),
      base[2] * random.range(0.78, 1.16),
    ],
  };
  const extend = random.range(0.45, 1.0);
  const split = random.range(0.35, 0.65);
  const crate = random.chance(0.5);
  const fleet = String((seed + 3) % 100).padStart(2, '0');
  const door: Paint = {
    color: [yellow.color[0] * 0.9, yellow.color[1] * 0.9, yellow.color[2] * 0.9],
  };
  const tealDeep: Paint = { color: srgb(0x123c3f) };
  const stage: Paint = { color: srgb(0x8fb3ae) };
  const chrome: Paint = { color: srgb(0xd4dcd8) };
  const hose: Paint = { color: srgb(0x15191b) };
  const cable: Paint = { color: srgb(0x3b4347) };
  const amber: Paint = { color: light(0xff9d25, 1.2) };
  const paint = new MeshData(),
    metal = new MeshData(),
    rubber = new MeshData(),
    glow = new MeshData();
  const sides = [-1, 1] as const;

  // Lower body: planar skirts cut round the tandem, a rolled shoulder, a deck.
  const W = 1.22,
    top = 1.72,
    floor = 0.8,
    back = -4.45,
    front = 1.88;
  const wz = 0.54,
    R = 0.64,
    lift = Math.asin((floor - wz) / R);
  const arch: [number, number][] = [];
  for (let i = 0; i <= 4; i++) {
    const t = Math.PI - lift - ((Math.PI / 2 - lift) * i) / 4;
    arch.push([-3.1 + R * Math.cos(t), wz + R * Math.sin(t)]);
  }
  for (let i = 0; i <= 4; i++) {
    const t = Math.PI / 2 - ((Math.PI / 2 - lift) * i) / 4;
    arch.push([-1.65 + R * Math.cos(t), wz + R * Math.sin(t)]);
  }
  const profile: [number, number][] = [
    [back, floor],
    ...arch,
    [front, floor],
    [front, top],
    [back, top],
  ];
  const tris = ShapeUtils.triangulateShape(
    profile.map(([x, z]) => new Vector2(x, z)),
    [],
  );
  const section: Section = [
    [-W, floor],
    [W, floor],
    [W, top],
    [W - 0.03, top + 0.07],
    [W - 0.09, 1.83],
    [-W + 0.09, 1.83],
    [-W + 0.03, top + 0.07],
    [-W, top],
  ];
  for (const side of sides) {
    for (const t of tris) {
      const pts = t.map((i): Vec3 => {
        const [x, z] = profile[i] ?? [0, 0];
        return [x, side * W, z];
      });
      poly(paint, pts, yellow, [0, 0, 1.3]);
    }
    for (let i = 0; i + 1 < arch.length; i++) {
      const [ax, az] = arch[i] ?? [0, 0],
        [cx, cz] = arch[i + 1] ?? [0, 0];
      const wx = Math.min(-1.65, Math.max(-3.1, (ax + cx) / 2));
      const out: Vec3 = [2 * ((ax + cx) / 2) - wx, 0, 2 * ((az + cz) / 2) - wz];
      // Dark liner up into the arch, facing the tyre, and a raised rubber lip round it.
      poly(
        rubber,
        [
          [ax, side * W, az],
          [cx, side * W, cz],
          [cx, side * 0.97, cz],
          [ax, side * 0.97, az],
        ],
        hose,
        [out[0], side * 1.1, out[2]],
      );
      const grow = (x: number, z: number): [number, number] => {
        const dx = x - (x < -3.1 ? -3.1 : x > -1.65 ? -1.65 : x),
          dz = z - wz,
          l = Math.hypot(dx, dz) || 1;
        return [x + (dx / l) * 0.07, z + (dz / l) * 0.07];
      };
      const [gx, gz] = grow(ax, az),
        [hx, hz] = grow(cx, cz);
      poly(
        rubber,
        [
          [ax, side * (W + 0.012), az],
          [cx, side * (W + 0.012), cz],
          [hx, side * (W + 0.012), hz],
          [gx, side * (W + 0.012), gz],
        ],
        dark,
        [-2.4, 0, 1],
      );
    }
  }
  for (let j = 2; j < 7; j++) {
    const [ay, az] = section[j] ?? [0, 0],
      [cy, cz] = section[j + 1] ?? [0, 0];
    poly(
      paint,
      [
        [back, ay, az],
        [front, ay, az],
        [front, cy, cz],
        [back, cy, cz],
      ],
      yellow,
      [0, 0, 1.3],
    );
  }
  for (const x of [back, front])
    poly(
      paint,
      section.map(([y, z]): Vec3 => [x, y, z]),
      yellow,
      [0, 0, 1.3],
    );

  // Flank doors with shadow seams and handles; a fleet-number plate over the arch.
  const doors: [number, number, number, number][] = [
    [back + 0.1, -3.82, 0.88, 1.64],
    [-0.95, -0.95 + 2.7 * split, 0.88, 1.64],
    [-0.95 + 2.7 * split, 1.78, 0.88, 1.64],
  ];
  for (const side of sides) {
    for (const [x0, x1, z0, z1] of doors) {
      sideQuad(rubber, side, x0, x1, z0, z1, W + 0.004, dark);
      sideQuad(paint, side, x0 + 0.025, x1 - 0.025, z0 + 0.025, z1 - 0.025, W + 0.012, door);
      sideQuad(metal, side, x1 - 0.2, x1 - 0.08, z1 - 0.22, z1 - 0.18, W + 0.02, chrome);
    }
    sideQuad(rubber, side, -3.55, -2.25, 1.22, 1.68, W + 0.006, dark);
    const cx = -2.9;
    fleet.split('').forEach((ch, k) => {
      const u0 = (k - 1) * 0.3 + 0.03,
        w = 0.22,
        h = 0.36,
        t = 0.055,
        z0 = 1.27;
      const seg: Record<string, [number, number, number, number]> = {
        a: [u0, u0 + w, z0 + h - t, z0 + h],
        b: [u0 + w - t, u0 + w, z0 + h / 2, z0 + h - t],
        c: [u0 + w - t, u0 + w, z0 + t, z0 + h / 2],
        d: [u0, u0 + w, z0, z0 + t],
        e: [u0, u0 + t, z0 + t, z0 + h / 2],
        f: [u0, u0 + t, z0 + h / 2, z0 + h - t],
        g: [u0 + t, u0 + w - t, z0 + h / 2 - t / 2, z0 + h / 2 + t / 2],
      };
      for (const name of DIGITS[Number(ch)] ?? '') {
        const [a0, a1, s0, s1] = seg[name] ?? [0, 0, 0, 0];
        // Reads left to right from either flank.
        const [x0, x1] = side < 0 ? [cx + a0, cx + a1] : [cx - a1, cx - a0];
        sideQuad(paint, side, x0, x1, s0, s1, W + 0.012, ivory);
      }
    });
  }

  // Deck toolboxes along both shoulders, with lid seams and latches.
  for (const side of sides) {
    block3(
      paint,
      [-4.1, side < 0 ? -1.18 : 0.66, 1.83],
      [1.0, side < 0 ? -0.66 : 1.18, 2.1],
      0.04,
      [yellow],
    );
    sideQuad(rubber, side, -4.06, 0.96, 2.03, 2.045, 1.181, dark);
    for (const x of [-3.3, -1.9, -0.5, 0.6])
      sideQuad(metal, side, x - 0.05, x + 0.05, 1.93, 2.01, 1.185, chrome);
  }
  if (crate) block3(rubber, [-3.75, -0.3, 1.83], [-3.25, 0.3, 2.07], 0.03, [dark, dark, cable]);

  // Electric cooling pack behind the cab: grilles, fan and one cyan status strip.
  block3(paint, [1.12, -0.85, 1.83], [1.86, 0.85, 2.75], 0.07, [
    teal,
    tealDeep,
    teal,
    tealLight,
    tealLight,
    tealLight,
    teal,
    tealDeep,
  ]);
  for (const side of sides) {
    sideQuad(rubber, side, 1.22, 1.76, 1.95, 2.58, 0.852, hose);
    for (let i = 0; i < 5; i++)
      sideQuad(metal, side, 1.22, 1.76, 2.0 + i * 0.12, 2.04 + i * 0.12, 0.858, steel);
  }
  poly(
    rubber,
    Array.from({ length: 10 }, (_, i): Vec3 => [
      1.49 + 0.27 * Math.cos(i * 0.628),
      0.27 * Math.sin(i * 0.628),
      2.752,
    ]),
    hose,
    [1.49, 0, 2],
  );
  rearQuad(glow, 1.115, -0.5, 0.5, 2.64, 2.67, cyan);
  // Beacon bar on two posts, standing proud of the cab roof.
  for (const side of sides)
    rod(metal, [1.49, side * 0.75, 2.75], [1.49, side * 0.75, 3.0], 0.035, steel, 6, false);
  block3(rubber, [1.37, -1.0, 3.0], [1.61, 1.0, 3.12], 0.03, [dark]);
  for (const side of sides) {
    block3(glow, [1.39, side * 0.93 - 0.17, 3.12], [1.59, side * 0.93 + 0.17, 3.22], 0.02, [amber]);
    rearQuad(glow, 1.365, side * 0.35 - 0.12, side * 0.35 + 0.12, 3.03, 3.09, work);
  }

  // Boom: a tapered two-tone main stage, a pale telescoping stage, a head with its sheave.
  const P0: Vec3 = [0.55, 0, 2.15],
    P1: Vec3 = [-2.95, 0, 3.35];
  const dir = unit(sub(P1, P0)),
    P2 = add(P1, dir, extend);
  const tones = [dark, tealDeep, teal, tealLight, tealLight, tealLight, teal, tealDeep];
  beam(paint, P0, P1, oct(0.8, 0.62, 0.11), oct(0.66, 0.5, 0.09), tones);
  beam(paint, add(P1, dir, -0.4), P2, oct(0.5, 0.36, 0.05), oct(0.5, 0.36, 0.05), [
    stage,
    stage,
    stage,
    steel,
    steel,
    steel,
    stage,
    stage,
  ]);
  beam(metal, add(P1, dir, -0.08), add(P1, dir, 0.03), oct(0.72, 0.56, 0.1), oct(0.72, 0.56, 0.1), [
    dark,
  ]);
  beam(
    metal,
    add(P2, dir, -0.05),
    add(P2, dir, 0.28),
    oct(0.44, 0.52, 0.09),
    oct(0.44, 0.4, 0.08),
    [dark, dark, dark, steel],
  );
  const Q = add(add(P2, dir, 0.14), [0, 0, -0.1]);
  for (const side of sides)
    poly(
      metal,
      Array.from({ length: 10 }, (_, i): Vec3 => [
        Q[0] + 0.19 * Math.cos(i * 0.628),
        side * 0.225,
        Q[2] + 0.19 * Math.sin(i * 0.628),
      ]),
      chrome,
      [Q[0], 0, Q[2]],
    );
  // Pivot: two cheek plates and a pin through the boom heel.
  for (const side of sides) {
    const pl: [number, number][] = [
      [-0.25, 1.83],
      [1.0, 1.83],
      [0.85, 2.5],
      [0.25, 2.55],
    ];
    const y0 = side * 0.42,
      y1 = side * 0.5;
    for (let i = 0; i < 4; i++) {
      const [ax, az] = pl[i] ?? [0, 0],
        [cx, cz] = pl[(i + 1) % 4] ?? [0, 0];
      poly(
        metal,
        [
          [ax, y0, az],
          [cx, y0, cz],
          [cx, y1, cz],
          [ax, y1, az],
        ],
        dark,
        [0.4, side * 0.46, 2.15],
      );
    }
    for (const y of [y0, y1])
      poly(
        metal,
        pl.map(([x, z]): Vec3 => [x, y, z]),
        dark,
        [0.4, side * 0.46, 2.15],
      );
  }
  rod(metal, [0.55, -0.56, 2.25], [0.55, 0.56, 2.25], 0.08, chrome, 8);

  // Twin rams: light steel barrels, polished rods, lugs on the boom.
  const along = (s: number): Vec3 => add(P0, dir, s);
  const lug = along(2.05);
  for (const side of sides) {
    const B: Vec3 = [-0.4, side * 0.52, 1.93],
      A: Vec3 = [lug[0], side * 0.52, lug[2]];
    const split2 = add(B, sub(A, B), 0.58);
    block3(metal, [-0.55, side * 0.52 - 0.08, 1.83], [-0.25, side * 0.52 + 0.08, 2.0], 0.02, [
      dark,
    ]);
    rod(metal, B, split2, 0.11, steel, 8, false);
    rod(metal, add(split2, unit(sub(A, B)), -0.06), split2, 0.125, dark, 8, false);
    rod(metal, split2, A, 0.055, chrome, 6, false);
    rod(metal, [A[0], side * 0.3, A[2]], [A[0], side * 0.6, A[2]], 0.05, dark, 6, false);
  }

  // Hydraulic hoses: a short sag from the pump to each ram foot, and a line clipped along
  // the boom's top edge to the telescope stage.
  const [, up] = across(dir);
  const L = Math.hypot(...sub(P1, P0));
  /** On the boom's top face, inboard of its chamfer, s metres from the heel. */
  const onTop = (s: number, side: number, lift = 0.04): Vec3 => {
    const t = s / L;
    const y = side * (0.4 - 0.07 * t - (0.11 - 0.02 * t) - 0.06);
    const c = add(add(P0, dir, s), up, 0.31 - 0.06 * t + lift);
    return [c[0], y, c[2]];
  };
  for (const side of sides) {
    const toRam = bezier(
      [1.11, side * 0.6, 2.25],
      [0.4, side * 0.6, 2.02],
      [-0.36, side * 0.6, 2.0],
      4,
    );
    const toBoom: Vec3[] = [
      [1.11, side * 0.35, 2.48],
      [0.72, side * 0.3, 2.44],
      onTop(0.35, side),
      onTop(1.3, side),
      onTop(2.3, side),
      onTop(3.15, side, -0.02),
    ];
    metal.append(solidTube(toRam, 0.045, hose, 4));
    metal.append(solidTube(toBoom, 0.04, hose, 4));
    // Steel clips strap the line to the boom.
    for (const at of [0.8, 1.8, 2.75])
      beam(
        metal,
        onTop(at - 0.04, side, 0.03),
        onTop(at + 0.04, side, 0.03),
        box(0.13, 0.1),
        box(0.13, 0.1),
        [steel],
      );
    // One chrome fitting where both hoses leave the pump.
    const [p, q] = toBoom;
    if (p !== undefined && q !== undefined)
      rod(metal, p, add(p, unit(sub(q, p)), 0.09), 0.06, chrome, 6, false);
  }

  // Winch: wound drum between braced side plates, an electric motor with a cyan eye.
  const wx = -2.05,
    wzc = 2.14;
  for (let i = 0; i < 10; i++) {
    const t0 = (i / 10) * Math.PI * 2,
      t1 = ((i + 1) / 10) * Math.PI * 2;
    const p = (t: number, y: number): Vec3 => [
      wx + 0.26 * Math.cos(t),
      y,
      wzc + 0.26 * Math.sin(t),
    ];
    poly(metal, [p(t0, -0.3), p(t1, -0.3), p(t1, 0.3), p(t0, 0.3)], i % 2 ? cable : hose, [
      wx,
      0,
      wzc,
    ]);
  }
  for (const side of sides) {
    rod(metal, [wx, side * 0.3, wzc], [wx, side * 0.35, wzc], 0.35, steel, 8);
    const pl: [number, number][] = [
      [-2.5, 1.83],
      [-1.6, 1.83],
      [-1.8, 2.4],
      [-2.3, 2.4],
    ];
    const y0 = side * 0.36,
      y1 = side * 0.42;
    for (let i = 0; i < 4; i++) {
      const [ax, az] = pl[i] ?? [0, 0],
        [cx, cz] = pl[(i + 1) % 4] ?? [0, 0];
      poly(
        metal,
        [
          [ax, y0, az],
          [cx, y0, cz],
          [cx, y1, cz],
          [ax, y1, az],
        ],
        dark,
        [wx, side * 0.39, 2.1],
      );
    }
    poly(
      metal,
      pl.map(([x, z]): Vec3 => [x, y1, z]),
      dark,
      [wx, 0, 2.1],
    );
  }
  rod(paint, [wx, 0.42, wzc], [wx, 0.62, wzc], 0.17, teal, 8);
  poly(
    glow,
    Array.from({ length: 6 }, (_, i): Vec3 => [
      wx + 0.06 * Math.cos(i * 1.047),
      0.625,
      wzc + 0.06 * Math.sin(i * 1.047),
    ]),
    cyan,
    [wx, 0, wzc],
  );
  // Cable from the drum into the boom, and from the head sheave down to the hook.
  metal.append(
    solidTube(
      [
        [wx - 0.1, 0, wzc + 0.26],
        [-2.45, 0, 2.95],
      ],
      0.022,
      cable,
      4,
    ),
  );
  const hx = Q[0] - 0.19,
    blockZ = 2.42;
  metal.append(
    solidTube(
      [
        [hx, 0, Q[2]],
        [hx, 0, blockZ + 0.2],
      ],
      0.022,
      cable,
      4,
    ),
  );
  block3(paint, [hx - 0.1, -0.09, blockZ], [hx + 0.1, 0.09, blockZ + 0.22], 0.03, [
    ochre,
    ochre,
    hose,
    ochre,
  ]);
  metal.append(
    solidTube(
      [
        [hx, 0, blockZ + 0.02],
        [hx, 0, blockZ - 0.08],
        [hx - 0.02, 0, blockZ - 0.17],
        [hx - 0.09, 0, blockZ - 0.23],
        [hx - 0.18, 0, blockZ - 0.21],
        [hx - 0.23, 0, blockZ - 0.14],
        [hx - 0.22, 0, blockZ - 0.06],
      ],
      0.04,
      chrome,
      6,
    ),
  );

  // Rear: lamp clusters, hazard chevrons, striped bumper, work lamps on stalks.
  const x = back - 0.005;
  for (const side of sides) {
    const y = (a: number, c: number): [number, number] => (side < 0 ? [-c, -a] : [a, c]);
    block3(
      rubber,
      [back - 0.05, side < 0 ? -1.17 : 0.81, 0.92],
      [back + 0.01, side < 0 ? -0.81 : 1.17, 1.2],
      0.02,
      [dark],
    );
    rearQuad(glow, back - 0.055, ...y(0.97, 1.14), 0.95, 1.17, {
      color: light(0xff3020, 1.2),
      facade: [CarLamp.tail, 0, 0, 0],
    });
    rearQuad(glow, back - 0.055, ...y(0.84, 0.95), 1.07, 1.17, {
      color: light(0xffa020, 0.15),
      facade: [side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight, 0, 0, 0],
    });
    rearQuad(glow, back - 0.055, ...y(0.84, 0.95), 0.95, 1.04, {
      color: light(0xffffff, 0.12),
      facade: [CarLamp.reverse, 0, 0, 0],
    });
    for (const z0 of [1.2, 1.4]) {
      const p0: Vec3 = [x, 0, z0],
        p1: Vec3 = [x, side * 0.8, z0 + 0.2],
        p2: Vec3 = [x, side * 0.8, z0 + 0.29],
        p3: Vec3 = [x, 0, z0 + 0.09];
      poly(rubber, [p0, p1, p2, p3], hose, [0, 0, 1.3]);
    }
    rod(metal, [-4.33, side, 1.83], [-4.33, side, 2.24], 0.03, steel, 6, false);
    block3(rubber, [-4.47, side - 0.13, 2.22], [-4.29, side + 0.13, 2.38], 0.03, [dark]);
    rearQuad(glow, -4.475, side - 0.1, side + 0.1, 2.25, 2.35, work);
    // Rear outriggers, stowed: housing, leg and foot.
    // Hung under the floor, inside the skirts.
    block3(
      metal,
      [-4.3, side < 0 ? -1.14 : 0.92, 0.52],
      [-3.94, side < 0 ? -0.92 : 1.14, 0.8],
      0.03,
      [dark],
    );
    rod(metal, [-4.12, side * 1.03, 0.52], [-4.12, side * 1.03, 0.3], 0.05, chrome, 6, false);
    block3(
      rubber,
      [-4.3, side < 0 ? -1.15 : 0.91, 0.22],
      [-3.94, side < 0 ? -0.91 : 1.15, 0.3],
      0.02,
      [dark],
    );
  }
  block3(paint, [-4.52, -1.18, 0.6], [-4.4, 1.18, 0.8], 0.025, [yellow]);
  for (let y = -1.12; y < 0.98; y += 0.24)
    poly(
      rubber,
      [
        [-4.526, y, 0.6],
        [-4.526, y + 0.1, 0.6],
        [-4.526, y + 0.2, 0.8],
        [-4.526, y + 0.1, 0.8],
      ],
      hose,
      [0, 0, 0.7],
    );
  // Underlift: a heavy teal arm, cross-bar and folded fork arms beneath the bumper.
  beam(paint, [-3.55, 0, 0.64], [-4.42, 0, 0.5], oct(0.38, 0.26, 0.05), oct(0.34, 0.24, 0.05), [
    dark,
    tealDeep,
    teal,
    tealLight,
  ]);
  beam(metal, [-4.44, -0.95, 0.45], [-4.44, 0.95, 0.45], box(0.14, 0.2), box(0.14, 0.2), [
    dark,
    steel,
    dark,
    dark,
  ]);
  for (const side of sides)
    block3(paint, [-4.5, side * 0.7 - 0.08, 0.34], [-4.32, side * 0.7 + 0.08, 0.66], 0.03, [
      tealDeep,
      teal,
      tealLight,
      teal,
    ]);

  b.add('paint', paint).add('metal', metal).add('rubber', rubber).add('glow', glow);
  return b.build();
}
