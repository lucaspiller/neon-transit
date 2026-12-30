import type { AssetBuild } from '../kit/build.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { bezier } from '../kit/shapes.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { brandsIn, logoMark, onRear, onSide, wordmark, wordmarkWidth } from '../brands.ts';
import type { Brand } from '../brands.ts';
import { TRUCK_LAYOUTS, truck, truckMount } from './truck.ts';
import type { TruckOptions } from './truck.ts';
import { solidTube } from './vehicle-tube.ts';

/*
 * An articulated lorry facing +X: a tractor on the shared truck cab, a fifth
 * wheel, and a 13.6 m semi-trailer (curtainsider, box van or a container on a
 * skeleton). Everything is placed from the constants below, so a shorter
 * tractor chassis only moves FIFTH_X and the tractor axles.
 */

/** Where this lorry's tractor carries the trailer: set per build from truckMount(). */
let TRACTOR_CAB_BACK = 2.0;
let FRONT = 0.6;
let REAR = FRONT - 13.6;
let BOGIE_AXLES: readonly number[] = [];
let BOGIE_REAR_X = 0;
let BOGIE_FRONT_X = 0;
let LEG_X = FRONT - 1.1;
/** Reefer nose unit depth, and where the roof deflector ends. */
let NOSE = 0;
let DEFLECTOR_END = 0;
const WHEEL_R = 0.54;
/** Trailer: its front face sits this far behind the cab's back. */
const CAB_GAP = 0.6;
const TRAILER_LENGTH = 13.6;
/** Underside of the trailer, on the fifth wheel plate; and its floor. */
const COUPLING_Z = 1.3;
const DECK_TOP = 1.45;
const ROOF_Z = 4.0;
const HALF = 1.275;

const LAYOUTS = [TRUCK_LAYOUTS.tractor4x2, TRUCK_LAYOUTS.tractor6x2] as const;

function mount(options: TruckOptions): void {
  const m = truckMount(options);
  TRACTOR_CAB_BACK = m.cabBack;
  FRONT = TRACTOR_CAB_BACK - CAB_GAP;
  REAR = FRONT - TRAILER_LENGTH;
  BOGIE_AXLES = [REAR + 1.5, REAR + 2.81, REAR + 4.12];
  BOGIE_REAR_X = REAR + 1.5;
  BOGIE_FRONT_X = REAR + 4.12;
  LEG_X = FRONT - 1.1;
}

const WORD = ['lowest', 'low', 'standard', 'standard', 'ultra'] as const;
const DETAILS = ['lowest', 'low', 'standard', 'high', 'ultra'] as const;
const T = { lowest: 0, low: 1, standard: 2, high: 3, ultra: 4 } as const;

const tone = (hex: number): Paint => ({ color: srgb(hex) });
const dark = tone(0x1a2124);
const trim = tone(0x2b3338);
const steel = tone(0x56646a);
const chrome = tone(0xc2cdcc);
const alloy = tone(0x8a9496);
const tyre = tone(0x111417);
const rimPaint = tone(0x586269);
const redTape = tone(0xb23a32);
const paleTape = tone(0xd7d3c0);
const amber: Paint = { color: light(0xff9d25, 1.3) };
const frontMark: Paint = { color: light(0xcfe6ff, 1.1) };
const cyan: Paint = { color: light(0x87d9ef, 1.4) };
const tail: Paint = { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] };
const reverse: Paint = { color: light(0xffffff, 0.5), facade: [CarLamp.reverse, 0, 0, 0] };
const indicator = (side: number): Paint => ({
  color: light(0xff9d25, 1.2),
  facade: [side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight, 0, 0, 0],
});

type Kind = 'curtain' | 'box' | 'reefer' | 'container';
const KINDS: readonly Kind[] = ['curtain', 'box', 'reefer', 'container'];

/** The fictional company this lorry works for (see brands.ts). */
interface Livery {
  readonly brand: Brand;
  readonly cab: number;
  readonly body: Paint;
  readonly stripe: Paint;
  readonly accent: Paint;
}

function liveryOf(random: Random, kind: Kind, seed: number): Livery {
  const pool = brandsIn(
    kind === 'container' ? ['courier', 'building'] : ['courier', 'food', 'advertiser'],
  );
  const brand = pool[(((seed - 1) % pool.length) + pool.length) % pool.length];
  if (brand === undefined) throw new Error('articulatedLorry: no brands');
  const p = brand.palette;
  return {
    brand,
    cab: brand.hex[0],
    body: { color: scale(p.paper, random.range(0.97, 1.03)) },
    stripe: { color: p.secondary },
    accent: { color: p.accent },
  };
}

const CONTAINERS = [0x8c3b2e, 0x2d4f7a, 0x3b6b4e, 0x777b7e, 0xb86a2b, 0x5a4a7a, 0xa59f86];

/** A convex polygon facing away from `ref`. */
function poly(mesh: MeshData, points: readonly Vec3[], paint: Paint, ref: Vec3): void {
  const a = points[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < points.length; i++) {
    let c = points[i];
    let d = points[i + 1];
    if (c === undefined || d === undefined) continue;
    const cx = (c[1] - a[1]) * (d[2] - a[2]) - (c[2] - a[2]) * (d[1] - a[1]);
    const cy = (c[2] - a[2]) * (d[0] - a[0]) - (c[0] - a[0]) * (d[2] - a[2]);
    const cz = (c[0] - a[0]) * (d[1] - a[1]) - (c[1] - a[1]) * (d[0] - a[0]);
    // Collinear points (a straight wall split by a band) make no triangle.
    if (Math.hypot(cx, cy, cz) < 1e-5) continue;
    const n = faceNormal(a, c, d);
    const dot =
      n[0] * ((a[0] + c[0] + d[0]) / 3 - ref[0]) +
      n[1] * ((a[1] + c[1] + d[1]) / 3 - ref[1]) +
      n[2] * ((a[2] + c[2] + d[2]) / 3 - ref[2]);
    if (dot < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  }
}

type Span = readonly [number, number];

/** An axis-aligned box, every face outward; `skip` drops faces (0 top, 1 bottom, 2 -y, 3 +y, 4 -x, 5 +x). */
function box(
  mesh: MeshData,
  xs: Span,
  ys: Span,
  zs: Span,
  paint: Paint,
  skip: readonly number[] = [],
): void {
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const [z0, z1] = [Math.min(...zs), Math.max(...zs)];
  const c: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const faces: Vec3[][] = [
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
    ],
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y0, z1],
      [x0, y0, z1],
    ],
    [
      [x0, y1, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    [
      [x0, y0, z0],
      [x0, y1, z0],
      [x0, y1, z1],
      [x0, y0, z1],
    ],
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
  ];
  faces.forEach((f, i) => {
    if (!skip.includes(i)) poly(mesh, f, paint, c);
  });
}

/** Averages normals of coincident vertices that already nearly agree, so rolled corners read round. */
function smooth(mesh: MeshData, start: number, end: number): void {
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
      const p = i * 3;
      const nx = originals[p] ?? 0,
        ny = originals[p + 1] ?? 0,
        nz = originals[p + 2] ?? 0;
      let x = 0,
        y = 0,
        z = 0;
      for (const j of group) {
        const q = j * 3;
        const ax = originals[q] ?? 0,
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

interface Ctx {
  readonly t: number;
  readonly paint: MeshData;
  readonly metal: MeshData;
  readonly rubber: MeshData;
  readonly glow: MeshData;
  readonly lv: Livery;
  readonly random: Random;
}

/** A flat decal on a side of the trailer: points are [x, z]. */
function decal(
  m: MeshData,
  side: number,
  half: number,
  pts: readonly (readonly number[])[],
  paint: Paint,
  off = 0.006,
): void {
  const first = pts[0];
  if (first === undefined) return;
  poly(
    m,
    pts.map(([x = 0, z = 0]): Vec3 => [x, side * (half + off), z]),
    paint,
    [first[0] ?? 0, 0, first[1] ?? 0],
  );
}

/** A decal on the rear face, facing -x. */
function rearDecal(
  m: MeshData,
  x: number,
  pts: readonly (readonly number[])[],
  paint: Paint,
): void {
  poly(
    m,
    pts.map(([y = 0, z = 0]): Vec3 => [x, y, z]),
    paint,
    [x + 1, 0, pts[0]?.[1] ?? 0],
  );
}

/** One trailer wheel: tyre, sidewall, dished rim and hub; fewer parts further away. */
function trailerWheel(c: Ctx, x: number, side: number, y0 = 0.94, y1 = 1.23): void {
  const n = c.t >= T.ultra ? 10 : c.t >= T.high ? 8 : 6;
  const p = (r: number, a: number, y: number): Vec3 => [
    x + r * Math.cos(a),
    side * y,
    WHEEL_R + r * Math.sin(a),
  ];
  const ang = (i: number): number => (i * 2 * Math.PI) / n + Math.PI / n;
  const axis: Vec3 = [x, 0, WHEEL_R];
  if (c.t <= T.low) {
    // A flat disc on the side: round enough from far away.
    const q = (z: number, r: number): Vec3[] => [
      [x - r, side * y1, z],
      [x + r, side * y1, z],
      [x + r, side * y1, z + 2 * r],
      [x - r, side * y1, z + 2 * r],
    ];
    poly(c.rubber, q(0, WHEEL_R * 0.92), tyre, axis);
    return;
  }
  for (let i = 0; c.t >= T.high && i < n; i++) {
    const a = ang(i),
      b = ang(i + 1);
    const mid = (a + b) / 2;
    // The tread underneath is never seen below high detail.
    if (c.t < T.ultra && Math.sin(mid) < -0.35) continue;
    poly(c.rubber, [p(0.54, a, y1), p(0.54, b, y1), p(0.54, b, y0), p(0.54, a, y0)], tyre, axis);
  }
  if (c.t >= T.ultra) {
    for (let i = 0; i < n; i++) {
      const a = ang(i),
        b = ang(i + 1);
      poly(c.rubber, [p(0.54, a, y1), p(0.54, b, y1), p(0.41, b, y1), p(0.41, a, y1)], tyre, axis);
      poly(
        c.metal,
        [p(0.41, a, y1), p(0.41, b, y1), p(0.37, b, y1 - 0.015), p(0.37, a, y1 - 0.015)],
        chrome,
        axis,
      );
      poly(
        c.paint,
        [
          p(0.37, a, y1 - 0.015),
          p(0.37, b, y1 - 0.015),
          p(0.25, b, y1 - 0.075),
          p(0.25, a, y1 - 0.075),
        ],
        rimPaint,
        axis,
      );
    }
    poly(
      c.paint,
      Array.from({ length: n }, (_, i) => p(0.25, ang(i), y1 - 0.075)),
      rimPaint,
      axis,
    );
    poly(
      c.metal,
      Array.from({ length: 8 }, (_, i) => p(0.09, (i * Math.PI) / 4, y1 - 0.02)),
      chrome,
      axis,
    );
  } else {
    poly(
      c.rubber,
      Array.from({ length: n }, (_, i) => p(0.54, ang(i), y1)),
      tyre,
      axis,
    );
    const m = c.t >= T.high ? 8 : 6;
    poly(
      c.paint,
      Array.from({ length: m }, (_, i) => p(0.3, (i * 2 * Math.PI) / m, y1 + 0.004)),
      rimPaint,
      axis,
    );
    if (c.t >= T.high)
      poly(
        c.metal,
        Array.from({ length: 6 }, (_, i) => p(0.09, (i * Math.PI) / 3, y1 + 0.012)),
        chrome,
        axis,
      );
  }
}

/** Tractor fittings round the shared cab: deflector, fairings, mudguards, exhaust, air lines. */
function tractorFittings(c: Ctx, hose: number): void {
  const { t, lv } = c;
  const roof = lv.body;
  // Roof deflector: a rolled wedge on the cab roof that lifts the airflow to the trailer's height.
  const rings: readonly (readonly [number, number, number])[] = [
    [3.75, 0.5, 3.68],
    [3.1, 0.85, 3.4],
    [2.45, 1.05, 3.72],
    [DEFLECTOR_END, 1.15, ROOF_Z - 0.12],
  ];
  const base = 3.04;
  const dring = (x: number, w: number, zt: number): Vec3[] =>
    t >= T.high
      ? [
          [x, -w, base],
          [x, -w, zt - 0.1],
          [x, -w + 0.1, zt],
          [x, w - 0.1, zt],
          [x, w, zt - 0.1],
          [x, w, base],
        ]
      : [
          [x, -w, base],
          [x, -w, zt],
          [x, w, zt],
          [x, w, base],
        ];
  const dref: Vec3 = [2.9, 0, base];
  // A reefer carries its fridge unit over the cab instead of a deflector.
  const used =
    NOSE > 0
      ? []
      : t <= T.low
        ? [rings[0], rings[3]]
        : t === T.standard
          ? [rings[0], rings[2], rings[3]]
          : rings;
  const start = c.paint.vertexCount;
  for (let i = 0; i + 1 < used.length; i++) {
    const a = used[i];
    const b = used[i + 1];
    if (!a || !b) continue;
    const ra = dring(...a);
    const rb = dring(...b);
    for (let j = 0; j + 1 < ra.length; j++) {
      const p = ra[j];
      const q = ra[j + 1];
      const r = rb[j + 1];
      const s = rb[j];
      if (t <= T.low && j !== 1) continue;
      if (p && q && r && s) poly(c.paint, [p, q, r, s], roof, dref);
    }
  }
  const last = used.at(-1);
  const first = used[0];
  if (last && t >= T.standard) poly(c.paint, dring(...last), roof, [1, 0, 3.3]);
  if (first && t >= T.standard) poly(c.paint, dring(...first), roof, [5, 0, 3.1]);
  if (t >= T.ultra) smooth(c.paint, start, c.paint.vertexCount);
  if (t >= T.high && NOSE === 0) {
    // Cyan marker lamp under the deflector's nose (a retrofit sensor shows up as a bar).
    poly(
      c.glow,
      [
        [3.76, -0.28, 3.16],
        [3.76, 0.28, 3.16],
        [3.76, 0.28, 3.2],
        [3.76, -0.28, 3.2],
      ],
      cyan,
      [3, 0, 3.15],
    );
  }

  // Exhaust stack behind the cab, right-hand side.
  const ex = TRACTOR_CAB_BACK - 0.14;
  if (t >= T.standard) {
    c.metal.append(
      solidTube(
        [
          [ex, -1.02, 0.95],
          [ex, -1.02, 3.35],
        ],
        t >= T.high ? 0.065 : 0.08,
        chrome,
        t >= T.ultra ? 8 : 5,
      ),
    );
    if (t >= T.high) box(c.rubber, [ex - 0.12, ex + 0.1], [-1.2, -0.9], [1.0, 1.9], dark);
  }

  // Air lines and the electrical coil from the cab back to the trailer's gladhands.
  if (t >= T.high) {
    const colours: readonly Paint[] = [tone(0xb3382f), tone(0xcfa23a), tone(0x1d2326)];
    const lines = t >= T.ultra ? 3 : 2;
    for (let i = 0; i < lines; i++) {
      const side = i === 0 ? -1 : 1;
      const y = i === 2 ? 0 : side * 0.26;
      const path = bezier(
        [TRACTOR_CAB_BACK - 0.02, y, 2.1],
        [(TRACTOR_CAB_BACK + FRONT) / 2, y, hose - 0.7],
        [FRONT - 0.03, y * 0.8, hose],
        t >= T.ultra ? 9 : 3,
      );
      c.rubber.append(solidTube(path, 0.028, colours[i] ?? dark, t >= T.ultra ? 6 : 3));
    }
  }
  if (t >= T.high) {
    for (const y of [-0.26, 0.26, 0])
      box(
        c.metal,
        [FRONT - 0.05, FRONT],
        [y - 0.045, y + 0.045],
        [hose - 0.05, hose + 0.05],
        y === 0 ? steel : tone(0xb3382f),
      );
  }
  if (t === T.standard) {
    box(c.rubber, [FRONT - 0.04, FRONT], [-0.3, 0.3], [hose - 0.05, hose + 0.05], dark, [1, 4]);
  }
}

/** The part of a trailer every type shares: under-frame, bogie, lights, legs, skirts. */
function trailerCommon(c: Ctx, kind: Kind, half: number): void {
  const { t } = c;
  const bodyPaint = c.lv.body;
  // Deck slab and under-frame.
  if (kind !== 'container') {
    box(
      c.metal,
      [REAR, FRONT],
      [-half, half],
      [COUPLING_Z, DECK_TOP],
      trim,
      t < T.standard ? [0, 1, 4, 5] : [0, 1],
    );
  }
  if (t >= T.standard) {
    box(c.rubber, [REAR + 0.1, FRONT - 0.1], [-1.0, 1.0], [1.05, COUPLING_Z], dark, [0, 1, 4, 5]);
  }
  if (t >= T.high) {
    for (const side of [-1, 1]) {
      box(
        c.metal,
        [REAR + 0.3, FRONT - 0.3],
        [side * 0.5, side * 0.62],
        [1.0, COUPLING_Z],
        steel,
        [0],
      );
    }
  }
  if (t >= T.ultra) {
    for (let x = REAR + 1; x < FRONT - 0.5; x += 1.6)
      box(c.metal, [x, x + 0.1], [-0.5, 0.5], [1.05, 1.17], trim, [0]);
    // Air reservoirs, one each side, and the bogie's suspension arms.
    for (const side of [-1, 1]) {
      c.paint.append(
        solidTube(
          [
            [-5.6, side * 0.78, 0.98],
            [-4.6, side * 0.78, 0.98],
          ],
          0.2,
          tone(0x6a777c),
          10,
        ),
      );
      for (const x of BOGIE_AXLES)
        box(c.rubber, [x - 0.4, x + 0.4], [side * 0.62, side * 0.74], [0.5, 0.64], trim, [1]);
    }
  }
  // Axles with their hubs.
  const axleSegs = t >= T.ultra ? 6 : 4;
  if (t >= T.high)
    for (const x of BOGIE_AXLES)
      c.rubber.append(
        solidTube(
          [
            [x, -1.0, WHEEL_R],
            [x, 1.0, WHEEL_R],
          ],
          0.065,
          dark,
          axleSegs,
        ),
      );
  for (const x of BOGIE_AXLES)
    for (const side of [-1, 1]) {
      if (t <= T.low) break;
      trailerWheel(c, x, side);
    }
  if (t <= T.low)
    for (const side of [-1, 1])
      poly(
        c.rubber,
        [
          [BOGIE_REAR_X - 0.5, side * 1.23, 0.02],
          [BOGIE_FRONT_X + 0.5, side * 1.23, 0.02],
          [BOGIE_FRONT_X + 0.5, side * 1.23, 1.05],
          [BOGIE_REAR_X - 0.5, side * 1.23, 1.05],
        ],
        tyre,
        [0, 0, 0.5],
      );

  // Mudflaps behind the bogie and mud guards on top of it.
  if (t >= T.standard)
    for (const side of [-1, 1]) {
      const x = BOGIE_REAR_X - 0.7;
      poly(
        c.rubber,
        [
          [x, side * 0.95, 0.28],
          [x, side * 1.24, 0.28],
          [x, side * 1.24, 0.66],
          [x, side * 0.95, 0.66],
        ],
        dark,
        [x + 1, 0, 0.5],
      );
      if (t >= T.high) {
        const gx0 = BOGIE_REAR_X - 0.68,
          gx1 = BOGIE_FRONT_X + 0.68;
        box(c.rubber, [gx0, gx1], [side * 0.93, side * 1.27], [1.1, 1.14], trim, [1]);
      }
    }

  // Side skirts: tapered at both ends so the wheels stay visible.
  const skirtTop = COUPLING_Z - 0.02;
  for (const side of [-1, 1]) {
    const pts: [number, number][] =
      t >= T.high
        ? [
            [-3.75, skirtTop],
            [-3.75, 0.8],
            [-4.0, 0.64],
            [-7.5, 0.64],
            [-8.0, 0.85],
            [-8.0, skirtTop],
          ]
        : [
            [-3.75, skirtTop],
            [-3.75, 0.66],
            [-7.9, 0.66],
            [-7.9, skirtTop],
          ];
    if (t >= T.standard) decal(c.paint, side, 1.19, pts, bodyPaint, 0);
    if (t >= T.high) {
      decal(
        c.rubber,
        side,
        1.19,
        [
          [-4.0, 0.64],
          [-7.5, 0.64],
          [-7.5, 0.7],
          [-4.0, 0.7],
        ],
        dark,
        0.003,
      );
    }
  }
  // Front landing legs, folded up, with their cross-brace and crank.
  for (const side of [-1, 1]) {
    if (t >= T.standard) {
      const w = t >= T.high ? 0.08 : 0.07;
      const y = side * 0.92;
      box(
        c.metal,
        [LEG_X - w, LEG_X + w],
        [y - w, y + w],
        [0.74, COUPLING_Z],
        steel,
        t >= T.ultra ? [] : [0, 1],
      );
      if (t >= T.high)
        box(c.metal, [LEG_X - 0.17, LEG_X + 0.17], [y - 0.13, y + 0.13], [0.7, 0.75], trim, [1]);
    }
  }
  if (t >= T.ultra) {
    c.metal.append(
      solidTube(
        [
          [LEG_X, -0.92, 0.95],
          [LEG_X, 0.92, 0.95],
        ],
        0.03,
        steel,
        t >= T.ultra ? 6 : 4,
      ),
    );
    c.metal.append(
      solidTube(
        [
          [LEG_X, 0.92, 1.1],
          [LEG_X + 0.3, 1.16, 1.1],
          [LEG_X + 0.3, 1.16, 0.84],
        ],
        0.018,
        chrome,
        4,
      ),
    );
  }

  // Rear underrun bar with reflective tape, and a number plate.
  const bx = REAR - 0.1;
  if (t >= T.standard) {
    box(
      c.rubber,
      [bx, REAR + 0.02],
      [-1.22, 1.22],
      [0.45, 0.65],
      dark,
      t >= T.high ? [1] : [1, 0, 2, 3, 4],
    );
    if (t >= T.high) {
      for (let k = 0; k < (t >= T.ultra ? 8 : 4); k++) {
        const w = 2.4 / (t >= T.ultra ? 8 : 4);
        const y0 = -1.2 + k * w;
        rearDecal(
          c.rubber,
          bx - 0.004,
          [
            [y0, 0.5],
            [y0 + w * 0.5, 0.5],
            [y0 + w * 0.5, 0.6],
            [y0, 0.6],
          ],
          k % 2 === 0 ? redTape : paleTape,
        );
      }
      for (const side of [-1, 1])
        box(
          c.rubber,
          [REAR - 0.1, REAR + 0.04],
          [side * 1.1, side * 1.16],
          [0.65, 1.3],
          trim,
          [0, 2, 3],
        );
    }
    if (t >= T.high)
      rearDecal(
        c.paint,
        bx - 0.012,
        [
          [-0.26, 0.58],
          [0.26, 0.58],
          [0.26, 0.78],
          [-0.26, 0.78],
        ],
        tone(0xd9cf9c),
      );
  }

  // Rear lamp clusters: tail, indicator, reverse, in a housing on each corner.
  for (const side of [-1, 1]) {
    const x = REAR - 0.012;
    const yi = side,
      yo = side * 1.24;
    if (t >= T.standard) {
      box(
        c.rubber,
        [REAR - 0.06, REAR + 0.01],
        [yi, yo],
        [1.5, 2.02],
        trim,
        t >= T.high ? [4] : [4, 0, 1, 2, 3],
      );
    }
    if (t >= T.low) {
      rearDecal(
        c.glow,
        x - 0.058 * (t >= T.standard ? 1 : 0),
        [
          [yi + side * 0.02, 1.76],
          [yo - side * 0.02, 1.76],
          [yo - side * 0.02, 1.98],
          [yi + side * 0.02, 1.98],
        ],
        tail,
      );
    } else {
      rearDecal(
        c.glow,
        x,
        [
          [yi, 1.6],
          [yo, 1.6],
          [yo, 2.0],
          [yi, 2.0],
        ],
        tail,
      );
    }
    if (t >= T.standard) {
      const xo = REAR - 0.062;
      rearDecal(
        c.glow,
        xo,
        [
          [yi + side * 0.02, 1.63],
          [yo - side * 0.02, 1.63],
          [yo - side * 0.02, 1.73],
          [yi + side * 0.02, 1.73],
        ],
        indicator(side),
      );
      if (t >= T.high)
        rearDecal(
          c.glow,
          xo,
          [
            [yi + side * 0.02, 1.53],
            [yo - side * 0.02, 1.53],
            [yo - side * 0.02, 1.6],
            [yi + side * 0.02, 1.6],
          ],
          reverse,
        );
    }
  }

  // Marker lights along the side and across the front.
  const marks = t >= T.ultra ? 6 : t >= T.high ? 4 : t >= T.standard ? 3 : 0;
  for (const side of [-1, 1]) {
    for (let k = 0; k < marks; k++) {
      const x = -1.9 - k * (marks > 4 ? 1.9 : 2.8);
      decal(
        c.glow,
        side,
        kind === 'container' ? 1.0 : half,
        [
          [x, 1.31],
          [x + 0.14, 1.31],
          [x + 0.14, 1.38],
          [x, 1.38],
        ],
        amber,
        0.012,
      );
    }
    if (t >= T.standard) {
      const x = FRONT - 0.012;
      poly(
        c.glow,
        [
          [x, side * 1.06, ROOF_Z - 0.22],
          [x, side * 1.2, ROOF_Z - 0.22],
          [x, side * 1.2, ROOF_Z - 0.14],
          [x, side * 1.06, ROOF_Z - 0.14],
        ],
        frontMark,
        [x - 1, 0, ROOF_Z - 0.2],
      );
    }
  }
  // Gladhands on the front of the trailer.
}

/** Cross-section: the trailer's body outline as an open U (sides, rolled roof), from left to right. */
function ring(
  x: number,
  w: number,
  zb: number,
  zt: number,
  r: number,
  a: number,
  crown: number,
  band?: number,
): Vec3[] {
  const left: Vec3[] = [[x, -w, zb]];
  if (band !== undefined) left.push([x, -w, band]);
  if (a === 0) {
    left.push([x, -w, zt]);
  } else {
    for (let k = 0; k <= a; k++) {
      const phi = Math.PI - ((Math.PI / 2) * k) / a;
      left.push([x, -(w - r) + r * Math.cos(phi), zt - r + r * Math.sin(phi)]);
    }
  }
  const mirrored = [...left].reverse().map(([px, y, z]): Vec3 => [px, -y, z]);
  return [...left, ...(crown > 0 ? [[x, 0, zt + crown] as Vec3] : []), ...mirrored];
}

interface BodyOptions {
  readonly half: number;
  readonly zb: number;
  readonly zt: number;
  readonly band?: number;
  readonly crown?: number;
  readonly paint: Paint;
  readonly lower?: Paint;
}

/** A lofted, rounded trailer body between FRONT and REAR (or the given x range). */
function body(c: Ctx, o: BodyOptions, x0 = FRONT, x1 = REAR): void {
  const { t } = c;
  const a = t >= T.ultra ? 4 : t >= T.high ? 2 : t >= T.standard ? 1 : 0;
  const r = t >= T.ultra ? 0.24 : 0.2;
  const crown = t >= T.high ? (o.crown ?? 0.05) : 0;
  const band = t >= T.standard ? o.band : undefined;
  const stations: readonly (readonly [number, number])[] =
    t >= T.high
      ? [
          [x0 - 0.001, 0.07],
          [x0 - 0.18, 0],
          [x1, 0],
        ]
      : [
          [x0, 0],
          [x1, 0],
        ];
  const rings = stations.map(([x, inset]) =>
    ring(x, o.half - inset, o.zb, o.zt - inset * 0.6, r, a, crown, band),
  );
  const ref: Vec3 = [(x0 + x1) / 2, 0, (o.zb + o.zt) / 2];
  const start = c.paint.vertexCount;
  for (let i = 0; i + 1 < rings.length; i++) {
    const ra = rings[i] ?? [];
    const rb = rings[i + 1] ?? [];
    for (let j = 0; j + 1 < ra.length; j++) {
      const p = ra[j];
      const q = ra[j + 1];
      const s = rb[j + 1];
      const u = rb[j];
      const lowerBand = band !== undefined && (j === 0 || j === ra.length - 2);
      if (p && q && s && u)
        poly(c.paint, [p, q, s, u], lowerBand ? (o.lower ?? o.paint) : o.paint, ref);
    }
  }
  if (t >= T.ultra) smooth(c.paint, start, c.paint.vertexCount);
  const nose = rings[0];
  const back = rings.at(-1);
  if (nose) poly(c.paint, nose, o.paint, [x1, 0, ref[2]]);
  if (back) poly(c.paint, back, o.paint, [x0, 0, ref[2]]);
}

/** Bold blocks in the brand's colours, its name on the light field, its mark on the front block. */
function livery(c: Ctx, half: number, z0: number, z1: number): void {
  const { t, lv } = c;
  const b = lv.brand;
  const primary: Paint = { color: b.palette.primary };
  const xa = FRONT - 0.3;
  const zl = z0 + 0.04;
  const zh = z1 - 0.15;
  const zc = (zl + 0.75 + zh) / 2;
  const [ir, ig, ib] = b.palette.ink;
  const inkIsDark = 0.2126 * ir + 0.7152 * ig + 0.0722 * ib < 0.12;
  const w1 = wordmarkWidth(b, 1);
  const wh = Math.min(0.75, 5.4 / w1);
  const wx = (FRONT - 4.4 + (REAR + 2.6)) / 2;
  for (const s of [-1, 1] as const) {
    // Front block with a raked back edge.
    decal(
      c.paint,
      s,
      half,
      [
        [xa, zl],
        [FRONT - 3.2, zl],
        [FRONT - 4.1, zh],
        [xa, zh],
      ],
      primary,
    );
    if (t >= T.low) {
      // Low band along the whole flank, and a thin accent line above it.
      decal(
        c.paint,
        s,
        half,
        [
          [xa, zl],
          [REAR + 0.3, zl],
          [REAR + 0.3, zl + 0.45],
          [xa, zl + 0.45],
        ],
        lv.stripe,
        0.008,
      );
    }
    if (t >= T.standard)
      decal(
        c.paint,
        s,
        half,
        [
          [FRONT - 3.2, zl + 0.5],
          [REAR + 0.3, zl + 0.5],
          [REAR + 0.3, zl + 0.58],
          [FRONT - 3.3, zl + 0.58],
        ],
        lv.accent,
        0.008,
      );
    if (t >= T.high)
      wordmark(b, c, onSide(s, half, wx, zc), wh, WORD[t] ?? 'lowest', {
        color: inkIsDark ? 'ink' : 'primary',
      });
    if (t >= T.standard)
      logoMark(b, c, onSide(s, half, FRONT - 1.5, (zl + zh) / 2), 1.1, DETAILS[t] ?? 'lowest', {
        plate: true,
      });
  }
  if (t >= T.high) {
    logoMark(b, c, onRear(REAR, 0, (z0 + z1) / 2 + 0.1), 0.8, DETAILS[t] ?? 'lowest');
  }
}

/** Rear doors and posts shared by the box and the curtainsider. */
function rearGear(c: Ctx, half: number, zb: number, zt: number, doors: boolean): void {
  const { t } = c;
  const x = REAR - 0.006;
  if (t < T.standard) return;
  // Centre seam and the two door posts.
  rearDecal(
    c.rubber,
    x,
    [
      [-0.02, zb],
      [0.02, zb],
      [0.02, zt - 0.2],
      [-0.02, zt - 0.2],
    ],
    dark,
  );
  for (const side of [-1, 1])
    rearDecal(
      c.metal,
      x - 0.004,
      [
        [side * (half - 0.12), zb],
        [side * half, zb],
        [side * half, zt - 0.2],
        [side * (half - 0.12), zt - 0.2],
      ],
      alloy,
    );
  if (doors && t >= T.high) {
    for (const side of [-1, 1])
      for (const k of [0.3, 0.62, 0.94]) {
        const y = side * k * (half - 0.1);
        rearDecal(
          c.metal,
          x - 0.008,
          [
            [y - 0.015, zb + 0.1],
            [y + 0.015, zb + 0.1],
            [y + 0.015, zt - 0.3],
            [y - 0.015, zt - 0.3],
          ],
          chrome,
        );
      }
  }
  if (t >= T.ultra && doors)
    for (const side of [-1, 1])
      for (const z of [zb + 0.4, (zb + zt) / 2, zt - 0.5])
        box(
          c.metal,
          [REAR - 0.04, REAR],
          [side * (half - 0.1), side * (half - 0.02)],
          [z, z + 0.12],
          steel,
          [0, 1, 5],
        );
}

function curtainsider(c: Ctx): void {
  const { t } = c;
  body(c, {
    half: HALF,
    zb: DECK_TOP,
    zt: ROOF_Z,
    band: 1.78,
    crown: 0.06,
    paint: c.lv.body,
    lower: tone(0x8a9496),
  });
  livery(c, HALF, 1.78, ROOF_Z);
  rearGear(c, HALF, DECK_TOP, ROOF_Z, false);
  // Buckled straps down the curtain, every so often.
  const fabric: Paint = { color: scale(c.lv.body.color, 0.72) };
  if (t >= T.high) {
    const gap = t >= T.ultra ? 0.9 : 2.7;
    for (let x = FRONT - 0.9; x > REAR + 0.5; x -= gap)
      for (const side of [-1, 1]) {
        decal(
          c.rubber,
          side,
          HALF,
          [
            [x, 1.84],
            [x + 0.06, 1.84],
            [x + 0.06, ROOF_Z - 0.28],
            [x, ROOF_Z - 0.28],
          ],
          dark,
          0.004,
        );
        // The curtain sags a little between straps, over the bottom rail.
        if (t >= T.ultra && Math.round((FRONT - 0.9 - x) / gap) % 2 === 0)
          decal(
            c.paint,
            side,
            HALF,
            [
              [x + 0.06, 1.8],
              [x + gap, 1.8],
              [x + gap - 0.1, 1.71],
              [x + 0.16, 1.71],
            ],
            fabric,
            0.01,
          );
        if (t >= T.high)
          decal(
            c.metal,
            side,
            HALF,
            [
              [x - 0.02, 2.5],
              [x + 0.08, 2.5],
              [x + 0.08, 2.62],
              [x - 0.02, 2.62],
            ],
            chrome,
            0.008,
          );
      }
  }
  if (t >= T.standard)
    for (const side of [-1, 1]) {
      // Curtain rail along the roof edge.
      decal(
        c.rubber,
        side,
        HALF - 0.005,
        [
          [FRONT - 0.2, ROOF_Z - 0.3],
          [REAR + 0.1, ROOF_Z - 0.3],
          [REAR + 0.1, ROOF_Z - 0.26],
          [FRONT - 0.2, ROOF_Z - 0.26],
        ],
        dark,
        0.002,
      );
    }
}

function boxVan(c: Ctx, reefer: boolean): void {
  const { t } = c;
  const x0 = FRONT;
  body(c, { half: HALF, zb: DECK_TOP, zt: ROOF_Z, crown: 0.04, paint: c.lv.body }, x0);
  livery(c, HALF, DECK_TOP + 0.2, ROOF_Z);
  rearGear(c, HALF, DECK_TOP + 0.05, ROOF_Z, true);
  // Rubbing strake and aluminium corner posts.
  if (t >= T.standard)
    for (const side of [-1, 1]) {
      decal(
        c.rubber,
        side,
        HALF,
        [
          [FRONT - 0.2, DECK_TOP + 0.02],
          [REAR + 0.1, DECK_TOP + 0.02],
          [REAR + 0.1, DECK_TOP + 0.2],
          [FRONT - 0.2, DECK_TOP + 0.2],
        ],
        dark,
        0.003,
      );
      if (t >= T.high)
        for (let x = FRONT - 1.4; x > REAR + 1; x -= 2.3)
          decal(
            c.rubber,
            side,
            HALF,
            [
              [x, DECK_TOP + 0.25],
              [x + 0.025, DECK_TOP + 0.25],
              [x + 0.025, ROOF_Z - 0.3],
              [x, ROOF_Z - 0.3],
            ],
            trim,
            0.003,
          );
    }
  if (reefer && t >= T.low) {
    // Refrigeration unit on the front wall, above the cab line.
    const fx = FRONT + NOSE;
    box(
      c.paint,
      [FRONT, fx],
      [-0.92, 0.92],
      [1.9, 3.75],
      tone(0xcfcbb8),
      t >= T.high ? [5] : [1, 5],
    );
    if (t >= T.high) {
      // Rounded housing top and a dark grille down each flank.
      if (t >= T.ultra)
        box(c.paint, [FRONT + 0.05, fx - 0.04], [-0.8, 0.8], [3.75, 3.87], tone(0xcfcbb8), [1, 5]);
      if (t >= T.ultra)
        for (const side of [-1, 1])
          box(
            c.rubber,
            [FRONT + 0.08, fx - 0.08],
            [side * 0.92, side * 0.945],
            [2.9, 3.6],
            dark,
            side > 0 ? [0, 1, 2, 4, 5] : [0, 1, 3, 4, 5],
          );
      for (const side of [-1, 1])
        box(
          c.rubber,
          [fx - 0.004, fx + 0.04],
          [side * 0.18, side * 0.7],
          [3.1, 3.65],
          dark,
          [1, 0, 2, 3, 4],
        );
      poly(
        c.glow,
        [
          [fx + 0.042, -0.5, 3.68],
          [fx + 0.042, 0.5, 3.68],
          [fx + 0.042, 0.5, 3.72],
          [fx + 0.042, -0.5, 3.72],
        ],
        cyan,
        [fx - 1, 0, 3.7],
      );
    }
  }
}

function container(c: Ctx, random: Random): void {
  const { t } = c;
  const hc = random.chance(0.3);
  const colour: Paint = { color: scale(srgb(random.pick(CONTAINERS)), random.range(0.9, 1.1)) };
  const cx0 = FRONT - 0.55;
  const cx1 = cx0 - 12.19;
  const w = 1.22;
  const zb = 1.4;
  const zt = zb + (hc ? 2.9 : 2.59);
  const ref: Vec3 = [(cx0 + cx1) / 2, 0, (zb + zt) / 2];
  // Skeleton frame: two main beams, cross-members, gooseneck plate and twistlocks.
  const beam = (y: number): void => {
    box(
      c.metal,
      [REAR, FRONT - 0.2],
      [y - 0.07, y + 0.07],
      [1.05, 1.32],
      trim,
      t >= T.high ? [] : [1, 4, 5],
    );
  };
  if (t >= T.standard) {
    beam(-0.55);
    beam(0.55);
  }
  box(
    c.metal,
    [FRONT - 1.2, FRONT],
    [-1.0, 1.0],
    [1.18, COUPLING_Z],
    steel,
    t >= T.high ? [] : [1, 2, 3, 4, 5],
  );
  if (t >= T.standard) {
    for (let x = cx0 - 0.4; x > REAR + 0.4; x -= t >= T.ultra ? 1.45 : 2.9)
      box(c.metal, [x - 0.05, x + 0.05], [-0.6, 0.6], [1.05, 1.2], dark, [1]);
    // Front bracket carrying the gladhands.
    box(
      c.rubber,
      [FRONT - 0.1, FRONT],
      [-0.45, 0.45],
      [1.3, 1.95],
      trim,
      t >= T.high ? [] : [1, 2, 3, 4],
    );
  }
  // Twistlocks at the container corners.
  if (t >= T.high)
    for (const x of [cx0 - 0.1, cx1 + 0.1])
      for (const side of [-1, 1])
        box(
          c.metal,
          [x - 0.07, x + 0.07],
          [side * (w - 0.18), side * (w - 0.04)],
          [1.28, zb + 0.02],
          steel,
        );
  // The container: corrugated sides, flat roof, boxy corner castings.
  const rings = [cx0, cx1].map((x): Vec3[] => [
    [x, -w, zb],
    [x, -w, zt],
    [x, w, zt],
    [x, w, zb],
  ]);
  const [nose, back] = rings;
  if (nose && back) {
    const pair = (i: number, j: number, paint: Paint): void => {
      const [p, q] = [nose[i], nose[j]];
      const [s, u] = [back[j], back[i]];
      if (p && q && s && u) poly(c.paint, [p, q, s, u], paint, ref);
    };
    pair(1, 2, colour);
    if (t < T.ultra) {
      pair(0, 1, colour);
      pair(2, 3, colour);
    }
    poly(c.paint, nose, colour, [cx1, 0, ref[2]]);
    poly(c.paint, back, colour, [cx0, 0, ref[2]]);
  }
  if (t >= T.ultra) {
    // Corrugation as a real zigzag plan, 0.3 m pitch.
    const pitch = 0.3;
    const count = Math.floor((cx0 - cx1 - 0.3) / pitch);
    for (const side of [-1, 1]) {
      for (let k = 0; k < count; k++) {
        const xa = cx0 - 0.15 - k * pitch;
        const xm = xa - pitch / 2;
        const xe = xa - pitch;
        const out = side * w;
        const inn = side * (w - 0.04);
        const z0 = zb + 0.1,
          z1 = zt - 0.1;
        poly(
          c.paint,
          [
            [xa, out, z0],
            [xm, inn, z0],
            [xm, inn, z1],
            [xa, out, z1],
          ],
          colour,
          [xa, 0, ref[2]],
        );
        poly(
          c.paint,
          [
            [xm, inn, z0],
            [xe, out, z0],
            [xe, out, z1],
            [xm, inn, z1],
          ],
          colour,
          [xa, 0, ref[2]],
        );
      }
      // Smooth flat bands top and bottom, then the corner posts.
      poly(
        c.paint,
        [
          [cx0, side * w, zb],
          [cx1, side * w, zb],
          [cx1, side * w, zb + 0.1],
          [cx0, side * w, zb + 0.1],
        ],
        colour,
        ref,
      );
      poly(
        c.paint,
        [
          [cx0, side * w, zt - 0.1],
          [cx1, side * w, zt - 0.1],
          [cx1, side * w, zt],
          [cx0, side * w, zt],
        ],
        colour,
        ref,
      );
      for (const x of [cx0, cx1 + 0.15])
        poly(
          c.paint,
          [
            [x - 0.15, side * w, zb],
            [x, side * w, zb],
            [x, side * w, zt],
            [x - 0.15, side * w, zt],
          ],
          colour,
          ref,
        );
    }
  } else if (t >= T.high) {
    for (const side of [-1, 1])
      for (let x = cx0 - 0.5; x > cx1 + 0.4; x -= 2.4)
        decal(
          c.rubber,
          side,
          w,
          [
            [x, zb + 0.1],
            [x + 0.09, zb + 0.1],
            [x + 0.09, zt - 0.1],
            [x, zt - 0.1],
          ],
          tone(0x1a1a1a),
          0.003,
        );
  }
  // Corner castings.
  if (t >= T.ultra)
    for (const x of [cx0, cx1])
      for (const side of [-1, 1])
        for (const z of [zb, zt])
          box(
            c.rubber,
            [x - 0.08, x + 0.08],
            [side * (w - 0.1), side * (w + 0.02)],
            [z - 0.08, z + 0.08],
            trim,
          );
  else if (t >= T.standard)
    for (const side of [-1, 1])
      decal(
        c.rubber,
        side,
        w,
        [
          [cx0 - 0.4, zb],
          [cx0, zb],
          [cx0, zb + 0.15],
          [cx0 - 0.4, zb + 0.15],
        ],
        dark,
        0.004,
      );
  // The lessee's name and mark, in paper on the container colour.
  const wide = wordmarkWidth(c.lv.brand, 0.55);
  for (const side of [-1, 1] as const) {
    const dt = DETAILS[t] ?? 'lowest';
    if (t >= T.high)
      if (t >= T.high)
        wordmark(
          c.lv.brand,
          c,
          onSide(side, w, cx0 - 1.5 - wide / 2, (zb + zt) / 2 + 0.1),
          0.55,
          WORD[t] ?? 'lowest',
          {
            color: 'paper',
          },
        );
    logoMark(c.lv.brand, c, onSide(side, w, cx0 - 2.2 - wide, (zb + zt) / 2 + 0.1), 0.8, dt);
    if (t >= T.low)
      decal(
        c.paint,
        side,
        w,
        [
          [cx0 - 0.9, zt - 0.7],
          [cx1 + 0.9, zt - 0.7],
          [cx1 + 0.9, zt - 0.5],
          [cx0 - 0.9, zt - 0.5],
        ],
        c.lv.stripe,
        0.006,
      );
  }
  // Door end: locking bars and a flat seam.
  if (t >= T.standard) {
    const x = cx1 - 0.006;
    rearDecal(
      c.rubber,
      x,
      [
        [-0.025, zb + 0.1],
        [0.025, zb + 0.1],
        [0.025, zt - 0.1],
        [-0.025, zt - 0.1],
      ],
      dark,
    );
    if (t >= T.high)
      for (const y of [-0.8, -0.5, 0.5, 0.8])
        rearDecal(
          c.metal,
          x - 0.006,
          [
            [y - 0.02, zb + 0.2],
            [y + 0.02, zb + 0.2],
            [y + 0.02, zt - 0.2],
            [y - 0.02, zt - 0.2],
          ],
          chrome,
        );
  }
}

/** A lorry in a given detail level and seed. */
export function articulatedLorry(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const t = T[detail];
  const random = new Random(seed + 4801);
  const kind: Kind = KINDS[(((seed - 1) % 4) + 4) % 4] ?? 'curtain';
  const lv = liveryOf(random, kind, seed);
  const options: TruckOptions = random.chance(0.5) ? LAYOUTS[0] : LAYOUTS[1];
  mount(options);
  NOSE = kind === 'reefer' ? 0.45 : 0;
  DEFLECTOR_END = kind === 'container' ? FRONT - 0.5 : FRONT + NOSE + 0.03;
  const b = truck(detail, lv.cab, seed, options);
  const c: Ctx = {
    t,
    paint: new MeshData(),
    metal: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
    lv,
    random,
  };
  const half = kind === 'container' ? 1.22 : HALF;
  const hose = kind === 'container' ? 1.7 : 2.0;
  tractorFittings(c, hose);
  trailerCommon(c, kind, half);
  if (kind === 'curtain') curtainsider(c);
  else if (kind === 'container') container(c, random);
  else boxVan(c, kind === 'reefer');
  b.add('paint', c.paint).add('metal', c.metal).add('rubber', c.rubber).add('glow', c.glow);
  return b.build();
}
