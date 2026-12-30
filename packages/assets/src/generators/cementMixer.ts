import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { AssetBuild } from '../kit/build.ts';
import { bezier } from '../kit/shapes.ts';
import type { Brand } from '../brands.ts';
import { brandFor, logoMark, onSide, wordmark } from '../brands.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { truck, TRUCK_LAYOUTS, truckMount } from './truck.ts';
import { solidTube } from './vehicle-tube.ts';

// Everything below is positioned from these. The rigid chassis ends at
// REAR_X, the cab starts at CAB_X, the tandem axles sit at AXLES.
const LAYOUT = TRUCK_LAYOUTS.rigid8x4;
const MOUNT = truckMount(LAYOUT);
const REAR_X = MOUNT.frameRear;
const CAB_X = MOUNT.cabBack - 0.1;
const FRAME_Z = MOUNT.frameTop;
const AXLES = LAYOUT.rearAxles;
const STEERED = LAYOUT.steeredAxles[0];
const WHEEL_R = 0.54;
/** The drum's axis rises toward the cab. It starts at the rear opening. */
const TILT = (11.5 * Math.PI) / 180;
const AXIS_REAR: Vec3 = [-4.3, 0, 2.1];
const DRUM_LENGTH = 6.1;
const DIR: Vec3 = [Math.cos(TILT), 0, Math.sin(TILT)];
const UP: Vec3 = [-Math.sin(TILT), 0, Math.cos(TILT)];

type Level = 'ultra' | 'high' | 'standard' | 'low' | 'lowest';

/**
 * The company's livery: Kalvex (cement) from brands.ts. The cab takes the
 * brand's primary, the drum its secondary, the fins and dome the paper tone.
 */
function liveryOf(seed: number): {
  brand: Brand;
  cab: number;
  drum: Vec3;
  stripe: Vec3;
  dark: Vec3;
  steel: Vec3;
} {
  const random = new Random(seed + 301);
  const brand = brandFor('cement', seed);
  return {
    brand,
    cab: brand.hex[0],
    drum: scale(brand.palette.secondary, random.range(0.88, 1.06)),
    stripe: brand.palette.paper,
    dark: brand.palette.ink,
    steel: srgb(0x8b9795),
  };
}

type Pt = readonly [number, number, number];
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addV = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mulV = (a: Pt, k: number): Pt => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Pt, b: Pt): Pt => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Pt): Pt => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const mid = (pts: readonly Pt[]): Pt => {
  let x = 0,
    y = 0,
    z = 0;
  for (const p of pts) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / pts.length, y / pts.length, z / pts.length];
};

/** A convex polygon fanned into triangles whose normal faces `out`. */
function fan(mesh: MeshData, pts: readonly Pt[], paint: Paint, out: Pt): void {
  const a = pts[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    let c = pts[i];
    let d = pts[i + 1];
    if (c === undefined || d === undefined) continue;
    if (dot(faceNormal(a, c, d), out) < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [a[0] + a[1], a[2]],
      [c[0] + c[1], c[2]],
      [d[0] + d[1], d[2]],
    ]);
  }
}

/** A convex face of a solid: faces away from `centre`. */
function wall(mesh: MeshData, pts: readonly Pt[], paint: Paint, centre: Pt): void {
  fan(mesh, pts, paint, sub(mid(pts), centre));
}

/** A convex x/z outline pushed across y0..y1 (no hidden faces beyond the 2 caps and the sides). */
function prism(
  mesh: MeshData,
  outline: readonly (readonly [number, number])[],
  y0: number,
  y1: number,
  paint: Paint,
): void {
  const at = (p: readonly [number, number], y: number): Pt => [p[0], y, p[1]];
  const centre: Pt = [
    outline.reduce((s, p) => s + p[0], 0) / outline.length,
    (y0 + y1) / 2,
    outline.reduce((s, p) => s + p[1], 0) / outline.length,
  ];
  wall(
    mesh,
    outline.map((p) => at(p, y0)),
    paint,
    centre,
  );
  wall(
    mesh,
    outline.map((p) => at(p, y1)),
    paint,
    centre,
  );
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i];
    const q = outline[(i + 1) % outline.length];
    if (p === undefined || q === undefined) continue;
    wall(mesh, [at(p, y0), at(q, y0), at(q, y1), at(p, y1)], paint, centre);
  }
}

/** A closed prism of constant section along the segment a-b (smooth sides). */
function rod(
  mesh: MeshData,
  a: Pt,
  b: Pt,
  radius: number,
  sides: number,
  paint: Paint,
  caps = true,
): void {
  const d = norm(sub(b, a));
  const p1 = norm(Math.abs(d[2]) > 0.9 ? cross(d, [1, 0, 0]) : cross(d, [0, 0, 1]));
  const p2 = cross(d, p1);
  const ring = (c: Pt, r: number): Pt[] => {
    const out: Pt[] = [];
    for (let i = 0; i < sides; i++) {
      const t = (i / sides) * Math.PI * 2;
      out.push(addV(c, addV(mulV(p1, Math.cos(t) * r), mulV(p2, Math.sin(t) * r))));
    }
    return out;
  };
  const ra = ring(a, radius);
  const rb = ring(b, radius);
  const radial = (i: number): Pt => norm(sub(ra[i % sides] ?? a, a));
  for (let i = 0; i < sides; i++) {
    const j = i + 1;
    const p = ra[i % sides];
    const q = ra[j % sides];
    const r = rb[j % sides];
    const s = rb[i % sides];
    if (p === undefined || q === undefined || r === undefined || s === undefined) continue;
    const tris: [Pt, Pt, Pt, Pt, Pt, Pt][] = [
      [p, q, r, radial(i), radial(j), radial(j)],
      [p, r, s, radial(i), radial(j), radial(i)],
    ];
    for (const [v0, v1, v2, n0, n1, n2] of tris) {
      const flip = dot(faceNormal(v0, v1, v2), addV(addV(n0, n1), n2)) < 0;
      const order = flip ? [0, 2, 1] : [0, 1, 2];
      const vs = [v0, v1, v2];
      const ns = [n0, n1, n2];
      for (const k of order) {
        const v = vs[k] ?? v0;
        mesh.vertex(v, ns[k] ?? n0, [v[0] + v[1], v[2]], paint);
      }
    }
  }
  if (caps) {
    fan(mesh, ra, paint, mulV(d, -1));
    fan(mesh, rb, paint, d);
  }
}

interface Row {
  readonly t: number;
  readonly r: number;
  /** Paint of the segment that starts at this row. */
  readonly paint: keyof Paints;
  readonly hard?: boolean;
}

interface Paints {
  readonly body: Paint;
  readonly stripe: Paint;
  readonly dark: Paint;
  readonly steel: Paint;
}

/** The drum's radius at distance t from the rear opening, along its rows. */
function radiusAt(rows: readonly Row[], t: number): { r: number; slope: number } {
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i];
    const c = rows[i + 1];
    if (a === undefined || c === undefined) continue;
    if (t <= c.t || i + 2 === rows.length) {
      const k = c.t === a.t ? 0 : (t - a.t) / (c.t - a.t);
      return { r: a.r + (c.r - a.r) * k, slope: (c.r - a.r) / Math.max(1e-6, c.t - a.t) };
    }
  }
  return { r: 0, slope: 0 };
}

/** A point on the drum at axial distance t, radius r and angle a (0 = up). */
function drumPoint(t: number, r: number, a: number): Pt {
  const radial = drumRadial(a);
  return addV(addV(AXIS_REAR, mulV(DIR, t)), mulV(radial, r));
}

function drumRadial(a: number): Pt {
  return addV(mulV(UP, Math.cos(a)), mulV([0, 1, 0], Math.sin(a)));
}

function surfaceNormal(a: number, slope: number): Pt {
  return norm(sub(drumRadial(a), mulV(DIR, slope)));
}

/** A triangle with vertex normals, wound to face along them. */
function smooth(
  mesh: MeshData,
  v: readonly [Pt, Pt, Pt],
  n: readonly [Pt, Pt, Pt],
  p: Paint,
): void {
  const [a, b, c] = v;
  if (dot(faceNormal(a, b, c), addV(addV(n[0], n[1]), n[2])) < 0) {
    mesh.vertex(a, n[0], [a[0] + a[1], a[2]], p);
    mesh.vertex(c, n[2], [c[0] + c[1], c[2]], p);
    mesh.vertex(b, n[1], [b[0] + b[1], b[2]], p);
  } else {
    mesh.vertex(a, n[0], [a[0] + a[1], a[2]], p);
    mesh.vertex(b, n[1], [b[0] + b[1], b[2]], p);
    mesh.vertex(c, n[2], [c[0] + c[1], c[2]], p);
  }
}

/** The drum: rows turned about the tilted axis, rounded around and between soft rows. */
function drum(
  mesh: MeshData,
  rows: readonly Row[],
  sides: number,
  paints: Paints,
  turn: number,
): void {
  const slopes = rows.slice(0, -1).map((a, i) => {
    const c = rows[i + 1];
    return c === undefined ? 0 : (c.r - a.r) / Math.max(1e-6, c.t - a.t);
  });
  const slopeAt = (i: number, startOfSegment: boolean): number => {
    const own = slopes[startOfSegment ? i : i - 1] ?? 0;
    const row = rows[i];
    if (row?.hard === true || i === 0 || i === rows.length - 1) return own;
    return ((slopes[i - 1] ?? 0) + (slopes[i] ?? 0)) / 2;
  };
  for (let i = 0; i + 1 < rows.length; i++) {
    const r0 = rows[i];
    const r1 = rows[i + 1];
    if (r0 === undefined || r1 === undefined) continue;
    const s0 = slopeAt(i, true);
    const s1 = slopeAt(i + 1, false);
    const p = paints[r0.paint];
    for (let j = 0; j < sides; j++) {
      const a0 = turn + (j / sides) * Math.PI * 2;
      const a1 = turn + ((j + 1) / sides) * Math.PI * 2;
      const A = drumPoint(r0.t, r0.r, a0);
      const B = drumPoint(r0.t, r0.r, a1);
      const C = drumPoint(r1.t, r1.r, a1);
      const D = drumPoint(r1.t, r1.r, a0);
      const nA = surfaceNormal(a0, s0);
      const nB = surfaceNormal(a1, s0);
      const nC = surfaceNormal(a1, s1);
      const nD = surfaceNormal(a0, s1);
      if (r0.r > 1e-6) smooth(mesh, [A, B, C], [nA, nB, nC], p);
      if (r1.r > 1e-6) smooth(mesh, [A, C, D], [nA, nC, nD], p);
    }
  }
}

/** A raised spiral fin that follows the drum's surface. `flat` draws it as a ribbon. */
function fin(
  mesh: MeshData,
  rows: readonly Row[],
  from: number,
  to: number,
  pitch: number,
  start: number,
  steps: number,
  paint: Paint,
  flat: boolean,
): void {
  const centre: Pt[] = [];
  const normals: Pt[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = from + ((to - from) * k) / steps;
    const a = start + (Math.PI * 2 * (t - from)) / pitch;
    const { r, slope } = radiusAt(rows, t);
    const n = surfaceNormal(a, slope);
    centre.push(drumPoint(t, r + 0.006, a));
    normals.push(n);
  }
  const left: Pt[] = [];
  const crest: Pt[] = [];
  const right: Pt[] = [];
  for (let k = 0; k <= steps; k++) {
    const c = centre[k] ?? [0, 0, 0];
    const n = normals[k] ?? [0, 0, 1];
    const prev = centre[Math.max(0, k - 1)] ?? c;
    const next = centre[Math.min(steps, k + 1)] ?? c;
    const side = norm(cross(sub(next, prev), n));
    const ramp = Math.max(0.1, Math.min(1, k / 3, (steps - k) / 3));
    const hw = 0.075 * ramp;
    const h = (flat ? 0.012 : 0.05) * ramp;
    left.push(addV(c, mulV(side, -hw)));
    right.push(addV(c, mulV(side, hw)));
    crest.push(addV(c, mulV(n, h)));
  }
  for (let k = 0; k < steps; k++) {
    const n = normals[k] ?? [0, 0, 1];
    const l0 = left[k] ?? n;
    const l1 = left[k + 1] ?? n;
    const r0 = right[k] ?? n;
    const r1 = right[k + 1] ?? n;
    const c0 = crest[k] ?? n;
    const c1 = crest[k + 1] ?? n;
    if (flat) {
      fan(mesh, [l0, l1, r1, r0], paint, n);
    } else {
      fan(mesh, [l0, l1, c1, c0], paint, addV(n, mulV(sub(l0, r0), 0.6)));
      fan(mesh, [c0, c1, r1, r0], paint, addV(n, mulV(sub(r0, l0), 0.6)));
    }
  }
}

/** Drum rows per level. Segment colours: body, stripe (front dome), dark lip, steel ring. */
function drumRows(level: Level): readonly Row[] {
  const dome = 4.5;
  switch (level) {
    case 'ultra':
      return [
        { t: 0, r: 0.46, paint: 'dark' },
        { t: 0.09, r: 0.51, paint: 'body' },
        { t: 0.7, r: 0.76, paint: 'body' },
        { t: 1.2, r: 0.93, paint: 'body' },
        { t: 1.7, r: 1.04, paint: 'body' },
        { t: 1.84, r: 1.06, paint: 'steel' },
        { t: 1.9, r: 1.1, paint: 'steel', hard: true },
        { t: 2.12, r: 1.1, paint: 'steel' },
        { t: 2.18, r: 1.06, paint: 'body', hard: true },
        { t: 3.2, r: 1.06, paint: 'body' },
        { t: dome, r: 1.06, paint: 'stripe' },
        { t: 5.0, r: 0.93, paint: 'stripe' },
        { t: 5.5, r: 0.74, paint: 'stripe' },
        { t: 5.88, r: 0.5, paint: 'stripe' },
        { t: 6.0, r: 0.4, paint: 'steel', hard: true },
        { t: DRUM_LENGTH, r: 0.34, paint: 'steel', hard: true },
        { t: DRUM_LENGTH, r: 0, paint: 'steel' },
      ];
    case 'high':
      return [
        { t: 0, r: 0.46, paint: 'dark' },
        { t: 0.09, r: 0.51, paint: 'body' },
        { t: 0.9, r: 0.83, paint: 'body' },
        { t: 1.75, r: 1.05, paint: 'steel' },
        { t: 2.15, r: 1.08, paint: 'body' },
        { t: dome, r: 1.06, paint: 'stripe' },
        { t: 5.3, r: 0.84, paint: 'stripe' },
        { t: 5.95, r: 0.42, paint: 'steel' },
        { t: DRUM_LENGTH, r: 0, paint: 'steel' },
      ];
    case 'standard':
      return [
        { t: 0, r: 0.46, paint: 'dark' },
        { t: 0.09, r: 0.51, paint: 'body' },
        { t: 1.75, r: 1.05, paint: 'steel' },
        { t: 2.15, r: 1.07, paint: 'body' },
        { t: dome, r: 1.06, paint: 'stripe' },
        { t: 5.4, r: 0.78, paint: 'stripe' },
        { t: DRUM_LENGTH, r: 0, paint: 'steel' },
      ];
    case 'low':
      return [
        { t: 0, r: 0.5, paint: 'body' },
        { t: 1.8, r: 1.06, paint: 'body' },
        { t: dome, r: 1.06, paint: 'stripe' },
        { t: DRUM_LENGTH, r: 0, paint: 'stripe' },
      ];
    case 'lowest':
      return [
        { t: 0, r: 0.5, paint: 'body' },
        { t: 2.2, r: 1.06, paint: 'body' },
        { t: DRUM_LENGTH, r: 0, paint: 'stripe' },
      ];
  }
}

const DRUM_SIDES: Readonly<Record<Level, number>> = {
  ultra: 15,
  high: 10,
  standard: 8,
  low: 5,
  lowest: 5,
};

/** A cement mixer: a rigid tandem-axle chassis on the shared cab, facing +X. */
export function cementMixer(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const level: Level = detail;
  const brand = liveryOf(seed);
  const random = new Random(seed + 77);
  const b = truck(detail, brand.cab, seed, LAYOUT);
  const paints: Paints = {
    body: { color: brand.drum },
    stripe: { color: brand.stripe },
    dark: { color: brand.dark },
    steel: { color: brand.steel },
  };
  const orange = paints.body;
  const cream = paints.stripe;
  const dark = paints.dark;
  const steel = paints.steel;
  const tread: Paint = { color: srgb(0x0e1416) };
  const chrome: Paint = { color: srgb(0xa9b4b2) };
  const body = new MeshData();
  const metal = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;
  const near = level === 'ultra' || level === 'high';
  const mid3 = near || level === 'standard';
  const rows = drumRows(level);
  const turn = random.range(0, Math.PI * 2);

  drum(body, rows, DRUM_SIDES[level], paints, turn);

  // Rear opening: a dark mouth behind the hopper.
  if (mid3) {
    const mouth: Pt[] = [];
    const n = DRUM_SIDES[level];
    for (let i = 0; i < n; i++) mouth.push(drumPoint(0.3, 0.5, turn + (i / n) * Math.PI * 2));
    fan(rubber, mouth, tread, mulV(DIR, -1));
  }

  if (level === 'ultra' || level === 'high') {
    const ultra = level === 'ultra';
    const steps = ultra ? 20 : 18;
    for (const k of ultra ? [0, 1] : [0]) {
      fin(body, rows, 0.5, 5.35, 2.7, turn + 0.4 + k * Math.PI, steps, cream, !ultra);
    }
    // Flat decals on the drum's flank, laid on the tangent plane at its widest.
    const flank = 1.06 + 0.002;
    const zAt = (x: number): number => AXIS_REAR[2] + ((x - AXIS_REAR[0]) / DIR[0]) * DIR[2];
    for (const s of sides) {
      const sink = { paint: body, rubber, glow };
      wordmark(brand.brand, sink, onSide(s, flank, -1.35, zAt(-1.35)), 0.3, detail);
      if (mid3) logoMark(brand.brand, sink, onSide(s, flank, -0.15, zAt(-0.15)), 0.6, detail);
    }
  }

  // Subframe under the drum and the drum's front and rear supports.
  // Far levels: a pale pedestal wedge per side carries the drum down onto the frame.
  if (level === 'low' || level === 'lowest') {
    for (const s of sides) {
      const y = s * 0.5;
      fan(
        body,
        level === 'low'
          ? [
              [-3.4, y, FRAME_Z],
              [0.6, y, FRAME_Z],
              [0.6, y, 2.1],
              [-3.4, y, 1.75],
            ]
          : [
              [-3.4, y, FRAME_Z],
              [0.6, y, FRAME_Z],
              [0.6, y, 2.1],
            ],
        steel,
        [0, s, 0],
      );
    }
  }
  if (near) {
    prism(
      body,
      [
        [REAR_X + 0.1, FRAME_Z],
        [CAB_X - 0.12, FRAME_Z],
        [CAB_X - 0.12, FRAME_Z + 0.13],
        [REAR_X + 0.1, FRAME_Z + 0.13],
      ],
      -0.62,
      0.62,
      dark,
    );
    const hub = drumPoint(DRUM_LENGTH, 0, 0);
    const top = Math.min(hub[2] - 0.5, 2.8);
    if (level === 'ultra') {
      for (const s of sides) {
        prism(
          metal,
          [
            [0.85, FRAME_Z + 0.13],
            [CAB_X - 0.12, FRAME_Z + 0.13],
            [CAB_X - 0.3, top],
            [CAB_X - 0.65, top],
          ],
          s * 0.5 - 0.04,
          s * 0.5 + 0.04,
          steel,
        );
      }
      // Rear rollers under the roller ring, and the ring's bearing blocks.
      for (const s of sides) {
        const from: Pt = [-2.66, s * 0.62, 1.52];
        rod(metal, from, addV(from, mulV(DIR, 0.3)), 0.13, 6, chrome);
      }
    } else {
      prism(
        metal,
        [
          [0.9, FRAME_Z + 0.13],
          [CAB_X - 0.12, FRAME_Z + 0.13],
          [CAB_X - 0.35, top],
          [CAB_X - 0.7, top],
        ],
        -0.46,
        0.46,
        steel,
      );
    }
  }

  // Hopper and a folded two-part chute at the rear. Hopper walls are orange
  // outside, dark inside.
  const hopperBottom = { x0: -4.5, x1: -4.14, y: 0.3, z: 2.5 };
  const hopperTop = { x0: -4.86, x1: -4.0, y: 0.58, z: 3.0 };
  {
    const corner = (xi: number, yi: number, top: boolean): Pt => {
      const h = top ? hopperTop : hopperBottom;
      return [xi === 0 ? h.x0 : h.x1, yi * h.y, h.z];
    };
    const centre: Pt = [-4.4, 0, 2.75];
    for (const [xi, yi, xj, yj] of [
      [0, -1, 1, -1],
      [1, -1, 1, 1],
      [1, 1, 0, 1],
      [0, 1, 0, -1],
    ] as const) {
      const quad = [
        corner(xi, yi, false),
        corner(xj, yj, false),
        corner(xj, yj, true),
        corner(xi, yi, true),
      ];
      if (level === 'lowest' || level === 'low' ? xi === 0 && xj === 0 : true)
        wall(body, quad, orange, centre);
      if (level === 'ultra') fan(rubber, quad, tread, sub(centre, mid(quad)));
    }
  }
  const chute = (a: Pt, c: Pt, w0: number, w1: number, rise: number, paint: Paint): void => {
    const along = sub(c, a);
    const right = norm(cross(along, [0, 0, 1]));
    const upN = norm(cross(right, along));
    const point = (p: Pt, w: number, h: number): Pt =>
      addV(p, addV(mulV(right, w / 2), mulV(upN, h)));
    const centreP = addV(mid([a, c]), mulV(upN, rise / 2));
    const bl = [point(a, -w0, 0), point(c, -w1, 0)] as const;
    const br = [point(a, w0, 0), point(c, w1, 0)] as const;
    const tl = [point(a, -w0 * 1.25, rise), point(c, -w1 * 1.25, rise)] as const;
    const tr = [point(a, w0 * 1.25, rise), point(c, w1 * 1.25, rise)] as const;
    wall(body, [bl[0], bl[1], br[1], br[0]], paint, centreP);
    if (level === 'low') return;
    wall(body, [bl[0], bl[1], tl[1], tl[0]], paint, centreP);
    wall(body, [br[0], br[1], tr[1], tr[0]], paint, centreP);
    if (level === 'ultra') {
      fan(rubber, [bl[0], bl[1], br[1], br[0]], tread, sub(centreP, mid([bl[0], bl[1], br[1]])));
      fan(rubber, [bl[0], bl[1], tl[1], tl[0]], tread, sub(centreP, mid([bl[0], bl[1], tl[1]])));
      fan(rubber, [br[0], br[1], tr[1], tr[0]], tread, sub(centreP, mid([br[0], br[1], tr[1]])));
    }
  };
  const hinge: Pt = [-4.5, 0, 2.46];
  const knee: Pt = [-5.0, 0, 1.92];
  if (level !== 'lowest') {
    chute(hinge, knee, 0.34, 0.3, 0.14, orange);
    if (level === 'ultra') {
      // Folded back over the first section, ready to swing out.
      chute([-4.96, 0, 2.1], [-4.58, 0, 2.52], 0.26, 0.28, 0.1, cream);
    }
  }

  // Ladder and platform on the left-hand rear corner, mudflaps and underrun bar.
  if (near) {
    const deck: [number, number][] = [
      [-4.78, 2.58],
      [-4.0, 2.58],
      [-4.0, 2.62],
      [-4.78, 2.62],
    ];
    prism(metal, deck, 0.5, 1.06, steel);
    for (const y of [0.62, 1.02]) {
      rod(metal, [-4.98, y, 0.12], [-4.76, y, 2.6], 0.025, 4, steel, false);
    }
    const rungs = 4;
    for (let i = 0; i < rungs; i++) {
      const z = 0.45 + (i * 2.0) / Math.max(1, rungs - 1) / 1.0;
      const x = -4.98 + ((z - 0.12) / 2.48) * 0.22;
      rod(metal, [x, 0.62, z], [x, 1.02, z], 0.02, 4, chrome, false);
    }
    if (level === 'ultra') {
      for (const x of [-4.76, -4.04]) {
        rod(metal, [x, 1.04, 2.62], [x, 1.04, 3.1], 0.022, 4, steel, false);
      }
      rod(metal, [-4.76, 1.04, 3.1], [-4.04, 1.04, 3.1], 0.022, 4, steel, false);
      rod(metal, [-4.76, 1.04, 2.85], [-4.04, 1.04, 2.85], 0.016, 4, steel, false);
      rod(metal, [-4.76, 1.04, 3.1], [-4.76, 0.55, 3.1], 0.022, 4, steel, false);
    }
  }

  // Rear: underrun bar, mudflaps, lamp units.
  if (near) {
    prism(
      metal,
      [
        [REAR_X - 0.14, 0.58],
        [REAR_X - 0.02, 0.58],
        [REAR_X - 0.02, 0.76],
        [REAR_X - 0.14, 0.76],
      ],
      -1.0,
      1.0,
      steel,
    );
    for (const s of sides) {
      const sheet = (x: number, y: number, z0: number, z1: number): void => {
        const p: Pt[] = [
          [x, y - 0.2, z1],
          [x, y + 0.2, z1],
          [x, y + 0.2, z0],
          [x, y - 0.2, z0],
        ];
        fan(rubber, p, tread, [-1, 0, 0]);
        fan(rubber, p, tread, [1, 0, 0]);
      };
      sheet(-3.78, s * 1.14, 0.06, 0.52);
      sheet(-0.9, s * 1.14, 0.1, 0.5);
    }
  }
  const tailLamp: Paint = { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] };
  for (const s of sides) {
    const role = s > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
    const yc = s * 1.04;
    const back: Pt = [-1, 0, 0];
    const lens = (z0: number, z1: number, paint: Paint, dx: number, half = 0.1): void => {
      fan(
        glow,
        [
          [REAR_X - dx, yc - half, z0],
          [REAR_X - dx, yc + half, z0],
          [REAR_X - dx, yc + half, z1],
          ...(level === 'lowest' ? [] : ([[REAR_X - dx, yc - half, z1]] as Pt[])),
        ],
        paint,
        back,
      );
    };
    if (mid3) {
      fan(
        rubber,
        [
          [REAR_X - 0.008, yc - 0.12, 0.9],
          [REAR_X - 0.008, yc + 0.12, 0.9],
          [REAR_X - 0.008, yc + 0.12, 1.4],
          [REAR_X - 0.008, yc - 0.12, 1.4],
        ],
        dark,
        back,
      );
    }
    lens(1.15, 1.37, tailLamp, 0.014);
    if (level === 'lowest') continue;
    if (mid3) {
      lens(1.01, 1.1, { color: light(0xffa020, 0.15), facade: [role, 0, 0, 0] }, 0.014);
      lens(0.91, 0.99, { color: light(0xffffff, 0.12), facade: [CarLamp.reverse, 0, 0, 0] }, 0.014);
    }
  }

  // Mudguards: one long arch over the tandem pair, one over the steered axle.
  if (level !== 'lowest') {
    const arcN = level === 'ultra' ? 3 : level === 'standard' ? 1 : 2;
    const [first, second] = AXLES;
    const tandem: [number, number][] = [];
    for (let i = 0; i <= arcN; i++) {
      const t = Math.PI * (0.95 - (0.45 * i) / arcN);
      tandem.push([first + 0.62 * Math.cos(t), WHEEL_R + 0.62 * Math.sin(t)]);
    }
    for (let i = 0; i <= arcN; i++) {
      const t = Math.PI * (0.5 - (0.45 * i) / arcN);
      tandem.push([second + 0.62 * Math.cos(t), WHEEL_R + 0.62 * Math.sin(t)]);
    }
    const front: [number, number][] = [];
    const fn = level === 'ultra' ? 5 : level === 'standard' ? 2 : 3;
    for (let i = 0; i <= fn; i++) {
      const t = Math.PI * (0.05 + (0.9 * i) / fn);
      front.push([STEERED + 0.62 * Math.cos(t), WHEEL_R + 0.62 * Math.sin(t)]);
    }
    const guard = (pts: readonly [number, number][], s: number, cx: number): void => {
      for (let i = 0; i + 1 < pts.length; i++) {
        const p = pts[i];
        const q = pts[i + 1];
        if (p === undefined || q === undefined) continue;
        const y0 = s * 0.96;
        const y1 = s * 1.3;
        const centre: Pt = [cx, s * 1.13, 0.4];
        wall(
          body,
          [
            [p[0], y0, p[1]],
            [q[0], y0, q[1]],
            [q[0], y1, q[1]],
            [p[0], y1, p[1]],
          ],
          orange,
          centre,
        );
      }
    };
    for (const s of sides) {
      if (level !== 'low') guard(tandem, s, (first + second) / 2);
      if (level !== 'low') guard(front, s, STEERED);
    }
  }

  // Water tank on the right, a battery box on the left (the retrofit), hoses.
  if (mid3) {
    const tankLen = 1.0 + random.range(0, 0.4);
    const x0 = 0.2;
    const tank0: Pt = [x0, -0.98, 1.68];
    const tank1: Pt = [x0 + tankLen, -0.98, 1.68];
    rod(body, tank0, tank1, 0.27, level === 'ultra' ? 8 : 5, paints.steel);
    if (level === 'ultra') {
      for (const k of [0.2, 0.8]) {
        const c = addV(tank0, mulV(sub(tank1, tank0), k));
        rod(metal, addV(c, [-0.04, 0, 0]), addV(c, [0.04, 0, 0]), 0.285, 6, chrome);
      }
      prism(
        metal,
        [
          [x0 + 0.1, FRAME_Z + 0.13],
          [x0 + 0.3, FRAME_Z + 0.13],
          [x0 + 0.3, 1.45],
          [x0 + 0.1, 1.45],
        ],
        -0.62,
        -0.45,
        steel,
      );
    }
    // Battery box (retrofit) with a cyan status strip.
    const bx = -1.1;
    prism(
      body,
      [
        [bx, 1.3],
        [bx + 0.7, 1.3],
        [bx + 0.7, 1.8],
        [bx, 1.8],
      ],
      0.78,
      1.18,
      dark,
    );
    if (near) {
      fan(
        glow,
        [
          [bx + 0.1, 1.182, 1.5],
          [bx + 0.5, 1.182, 1.5],
          [bx + 0.5, 1.182, 1.56],
          [bx + 0.1, 1.182, 1.56],
        ],
        { color: light(0x45d9e7, 0.8) },
        [0, 1, 0],
      );
    }
  }
  if (level === 'ultra') {
    rubber.append(
      solidTube(
        bezier([0.3, -0.98, 1.95], [0.2, -0.9, 2.5], [-0.2, -0.5, 2.15], 4),
        0.022,
        tread,
        5,
      ),
    );
  }

  // Amber side markers and a work-light strip on the hopper rim.
  if (mid3) {
    for (const s of sides) {
      for (const x of [-3.9, -0.6]) {
        fan(
          glow,
          [
            [x, s * 1.302, 1.0],
            [x + 0.14, s * 1.302, 1.0],
            [x + 0.14, s * 1.302, 1.06],
            [x, s * 1.302, 1.06],
          ],
          { color: light(0xffa43e, 1.1) },
          [0, s, 0],
        );
      }
    }
    fan(
      glow,
      [
        [hopperTop.x0 - 0.004, -0.4, 2.9],
        [hopperTop.x0 - 0.004, 0.4, 2.9],
        [hopperTop.x0 - 0.04, 0.4, 2.98],
        [hopperTop.x0 - 0.04, -0.4, 2.98],
      ],
      { color: light(0xffa43e, 1) },
      [-1, 0, 0.3],
    );
  }

  b.add('paint', body).add('metal', metal).add('rubber', rubber).add('glow', glow);
  return b.build();
}
