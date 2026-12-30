import type { AssetBuild } from '../kit/build.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import { truck, truckMount, TRUCK_LAYOUTS } from './truck.ts';
import type { TruckOptions } from './truck.ts';

type Pt = readonly [number, number];

/** A two-axle rigid with a crew cab: the layout the body is fitted to. */
const LAYOUT = TRUCK_LAYOUTS.crew4x2 satisfies TruckOptions;
const MOUNT = truckMount(LAYOUT);
/** Body: x from the rear of the frame to just short of the cab, z from the frame top. */
const X0 = MOUNT.frameRear;
const X1 = MOUNT.cabBack - 0.1;
const Z0 = MOUNT.frameTop;
const ZT = 2.95;
const HALF = 1.245;
const AXLE = MOUNT.axles.at(-1) ?? -1.5;
/** Locker bays along each side, rear to front: x ranges of the shutters. */
const BAYS: readonly Pt[] = [
  [-4.3, -3.3],
  [-3.18, -2.18],
  [-2.06, -1.06],
  [-0.94, 0.5],
];
const PUMP_BAY = 2;
const SHUTTER_Z: Pt = [1.32, 2.34];
/** The skirt and the rear face below the body step in from the shell by this much. */
const SKIN = HALF - 0.07;
const RED_HEX = 0xc4241d;

const tone = (hex: number): Paint => ({ color: srgb(hex) });
const white = tone(0xdcdad0);
const silver = tone(0x9aa6a8);
const alloy = tone(0xc4cdcc);
const dark = tone(0x1a2124);
const tread = tone(0x0e1416);
const yellow = tone(0xe4bd1c);
const hoseBlack = tone(0x15191b);
const hoseCase = tone(0xb0201a);

const blueLight: Paint = { color: light(0x2f6dff, 2.8) };
const blueLamp: Paint = { color: light(0x4f86ff, 1.6) };
const amberLight: Paint = { color: light(0xffa43e, 1.1) };
const workLight: Paint = { color: light(0xfff0d0, 1.6) };
const sides = [-1, 1] as const;

/** The fictional crest and wordmark: swap this for brands.ts when it lands. */
const LIVERY = { crest: white, band: white, stripe: dark };

/** A European crew-cab pumping appliance on the shared truck cab, facing +X. */
export function fireEngine(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  const b = truck(detail, RED_HEX, seed, LAYOUT);
  // The cab paints itself with the seed's tint; the body must match it.
  const random = new Random(seed);
  const base = srgb(RED_HEX);
  const red: Paint = {
    color: [
      base[0] * random.range(0.78, 1.16),
      base[1] * random.range(0.78, 1.16),
      base[2] * random.range(0.78, 1.16),
    ],
  };
  const parts = {
    paint: new MeshData(),
    metal: new MeshData(),
    rubber: new MeshData(),
    glow: new MeshData(),
  };
  const fleet = 10 + Math.floor(new Random(seed + 331).float() * 90);
  if (detail === 'ultra') ultra(parts, red, fleet);
  else lod(parts, detail, red);
  for (const [name, mesh] of Object.entries(parts) as [keyof typeof parts, MeshData][])
    b.add(name, mesh);
  return b.build();
}

interface Parts {
  readonly paint: MeshData;
  readonly metal: MeshData;
  readonly rubber: MeshData;
  readonly glow: MeshData;
}

/** A convex polygon fanned into triangles facing `out` (or toward it when `inward`). */
function poly(mesh: MeshData, pts: readonly Vec3[], paint: Paint, out: Vec3): void {
  const a = pts[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    let c = pts[i];
    let d = pts[i + 1];
    if (c === undefined || d === undefined) continue;
    const n = faceNormal(a, c, d);
    // Zero-area fan triangles (collinear or repeated points) draw nothing.
    const ux = c[0] - a[0];
    const uy = c[1] - a[1];
    const uz = c[2] - a[2];
    const vx = d[0] - a[0];
    const vy = d[1] - a[1];
    const vz = d[2] - a[2];
    if (Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) < 1e-5) continue;
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [a[0] + a[1], a[2]],
      [c[0] + c[1], c[2]],
      [d[0] + d[1], d[2]],
    ]);
  }
}

/** A box of x, y and z extents with every face but the bottom (and others by flag). */
function block(
  mesh: MeshData,
  xs: Pt,
  ys: Pt,
  zs: Pt,
  paint: Paint,
  skip: { bottom?: boolean; ends?: boolean; top?: boolean } = {},
): void {
  const [x0, x1] = xs;
  const [y0, y1] = ys;
  const [z0, z1] = zs;
  const c: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const faces: Vec3[][] = [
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
  ];
  if (skip.top !== true)
    faces.push([
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ]);
  if (skip.bottom !== true)
    faces.push([
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
    ]);
  if (skip.ends !== true)
    faces.push(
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
    );
  for (const f of faces)
    poly(
      mesh,
      f,
      paint,
      [f[0]?.[0] ?? 0, f[0]?.[1] ?? 0, f[0]?.[2] ?? 0].map(
        (v, i) => v - (c[i] ?? 0),
      ) as unknown as Vec3,
    );
}

/** A flat panel on the side wall: x/z points, lifted off the wall by `lift`. */
function onSide(
  mesh: MeshData,
  s: number,
  pts: readonly Pt[],
  paint: Paint,
  lift = 0,
  wall = HALF,
): void {
  poly(
    mesh,
    pts.map(([x, z]): Vec3 => [x, s * (wall + lift), z]),
    paint,
    [0, s, 0],
  );
}

const rect = (x0: number, x1: number, z0: number, z1: number): Pt[] => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];

/** The cab's flame-and-shield crest, as polygons in a unit box. */
const CREST: readonly (readonly Pt[])[] = [
  [
    [0.5, 0.02],
    [0.92, 0.28],
    [0.84, 0.62],
    [0.56, 1],
    [0.5, 0.5],
  ],
  [
    [0.5, 0.02],
    [0.5, 0.5],
    [0.38, 0.72],
    [0.14, 0.5],
    [0.1, 0.28],
  ],
];

/** Seven-segment strokes of a digit in a 1 by 1.7 cell: x0, x1, z0, z1. */
function segments(digit: number): [number, number, number, number][] {
  const t = 0.2;
  const all: [number, number, number, number][] = [
    [0, 1, 1.7 - t, 1.7],
    [1 - t, 1, 0.85, 1.7],
    [1 - t, 1, 0, 0.85],
    [0, 1, 0, t],
    [0, t, 0, 0.85],
    [0, t, 0.85, 1.7],
    [0, 1, 0.85 - t / 2, 0.85 + t / 2],
  ];
  const on = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f][digit] ?? 0;
  return all.filter((_, i) => (on >> i) & 1);
}

/** Clips a convex polygon in (y, z) to y >= 0. */
function clipHalf(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i] ?? [0, 0];
    const c = pts[(i + 1) % pts.length] ?? [0, 0];
    if (a[0] >= 0) out.push(a);
    if (a[0] >= 0 !== c[0] >= 0) {
      const t = a[0] / (a[0] - c[0]);
      out.push([0, a[1] + (c[1] - a[1]) * t]);
    }
  }
  return out;
}

/** Reflective chevrons across the rear: yellow stripes rising to the centre. */
function chevrons(mesh: MeshData, paint: Paint, z0: number, z1: number, x: number): void {
  const pitch = 0.3;
  const run = 0.3;
  for (let y = -run; y < 1.16; y += pitch) {
    const stripe: Pt[] = [
      [y, z0],
      [y + pitch / 2, z0],
      [y + pitch / 2 - run, z1],
      [y - run, z1],
    ];
    for (const m of [1, -1]) {
      const half = clipHalf(stripe);
      const clipped = half.map(([py, pz]): Pt => [Math.min(py, 1.14), pz]);
      if (clipped.length < 3) continue;
      poly(
        mesh,
        clipped.map(([py, pz]): Vec3 => [x, m * py, pz]),
        paint,
        [-1, 0, 0],
      );
    }
  }
}

/**
 * Quads between rings of matching points with normals averaged across soft
 * edges, so the shoulders read rounded while the ends keep their crease.
 */
function sweep(mesh: MeshData, rings: readonly Vec3[][], paint: Paint, axisZ: number): void {
  const at = (i: number, j: number): Vec3 => rings[i]?.[j] ?? [0, 0, 0];
  const rows = rings.length - 1;
  const cols = (rings[0]?.length ?? 1) - 1;
  const normals: Vec3[][] = [];
  for (let i = 0; i < rows; i++) {
    normals.push([]);
    for (let j = 0; j < cols; j++) {
      let n = faceNormal(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      const p = at(i, j);
      const q = at(i + 1, j + 1);
      if (n[1] * (p[1] + q[1]) + n[2] * (p[2] + q[2] - 2 * axisZ) < 0) n = [-n[0], -n[1], -n[2]];
      normals[i]?.push(n);
    }
  }
  const vertexNormal = (i: number, j: number, own: Vec3): Vec3 => {
    let x = 0;
    let y = 0;
    let z = 0;
    for (const fi of [i - 1, i])
      for (const fj of [j - 1, j]) {
        const n = normals[fi]?.[fj];
        if (n === undefined || n[0] * own[0] + n[1] * own[1] + n[2] * own[2] < 0.8) continue;
        x += n[0];
        y += n[1];
        z += n[2];
      }
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) {
      const own = normals[i]?.[j] ?? [0, 0, 1];
      const corners = [
        [i, j],
        [i + 1, j],
        [i + 1, j + 1],
        [i, j + 1],
      ] as const;
      const n0 = faceNormal(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      const order =
        n0[0] * own[0] + n0[1] * own[1] + n0[2] * own[2] > 0
          ? [0, 1, 2, 0, 2, 3]
          : [0, 2, 1, 0, 3, 2];
      for (const k of order) {
        const [ci, cj] = corners[k] ?? [i, j];
        const p = at(ci, cj);
        mesh.vertex(p, vertexNormal(ci, cj, own), [p[0], p[2]], paint);
      }
    }
}

/** The rounded body shell: one cross-section swept front to back, rolled at both ends and at the roof edge. */
function shell(mesh: MeshData, paint: Paint): void {
  const half: Pt[] = [
    [1.0, Z0],
    [HALF - 0.03, Z0],
    [HALF, Z0 + 0.03],
    [HALF, 2.76],
    [HALF - 0.035, 2.85],
    [HALF - 0.11, 2.915],
    [HALF - 0.24, 2.945],
    [0.85, ZT],
  ];
  const ring = (x: number, inset: number): Vec3[] => {
    const h = half.map(([y, z]): Vec3 => [x, y - inset, z > 2.5 ? z - inset : z]);
    return [...h.map(([px, y, z]): Vec3 => [px, -y, z]), ...[...h].reverse()];
  };
  const stations = [
    ring(X1, 0.06),
    ring(X1 - 0.04, 0.015),
    ring(X1 - 0.1, 0),
    ring(X0 + 0.1, 0),
    ring(X0 + 0.04, 0.015),
    ring(X0, 0.06),
  ];
  sweep(mesh, stations, paint, (Z0 + ZT) / 2);
  poly(mesh, stations[0] ?? [], paint, [1, 0, 0]);
  poly(mesh, stations[stations.length - 1] ?? [], paint, [-1, 0, 0]);
}

/** Arched mudguards over the rear wheels: dark liner, red lip and a flared ramp into the skirt. */
function mudguards(p: Parts, red: Paint, deep: Paint): void {
  const arc: Pt[] = [];
  for (let i = 0; i <= 6; i++) {
    const a = Math.PI * (0.06 + i * 0.147);
    arc.push([AXLE + 0.64 * Math.cos(a), 0.54 + 0.64 * Math.sin(a)]);
  }
  const grow = (x: number, z: number, k: number): Pt => {
    const dx = x - AXLE;
    const dz = z - 0.54;
    const l = Math.hypot(dx, dz);
    return [x + (dx / l) * k, z + (dz / l) * k];
  };
  for (const s of sides)
    for (let i = 0; i + 1 < arc.length; i++) {
      const [ax, az] = arc[i] ?? [0, 0];
      const [cx, cz] = arc[i + 1] ?? [0, 0];
      const out: Vec3 = [(ax + cx) / 2 - AXLE, 0, (az + cz) / 2 - 0.54];
      const [ox, oz] = grow(ax, az, 0.14);
      const [px, pz] = grow(cx, cz, 0.14);
      const [rx, rz] = grow(ax, az, 0.25);
      const [qx, qz] = grow(cx, cz, 0.25);
      poly(
        p.rubber,
        [
          [ax, s * 0.98, az],
          [cx, s * 0.98, cz],
          [cx, s * 1.3, cz],
          [ax, s * 1.3, az],
        ],
        tread,
        [-out[0], 0, -out[2]],
      );
      poly(
        p.paint,
        [
          [ox, s * 0.98, oz],
          [px, s * 0.98, pz],
          [px, s * 1.3, pz],
          [ox, s * 1.3, oz],
        ],
        deep,
        out,
      );
      poly(
        p.paint,
        [
          [ax, s * 1.3, az],
          [cx, s * 1.3, cz],
          [px, s * 1.3, pz],
          [ox, s * 1.3, oz],
        ],
        red,
        [0, s, 0],
      );
      poly(
        p.paint,
        [
          [ox, s * 1.3, oz],
          [px, s * 1.3, pz],
          [qx, s * SKIN, qz],
          [rx, s * SKIN, rz],
        ],
        red,
        [out[0], s * 0.64, out[2]],
      );
    }
}

/** The raised frame around an opening, with its reveals, on the side wall. */
function bezel(p: Parts, s: number, [xa, xb]: Pt, [za, zb]: Pt, paint: Paint = alloy): void {
  const t = 0.05;
  const d = 0.035;
  const bars: Pt[][] = [
    rect(xa - t, xb + t, za - t, za),
    rect(xa - t, xb + t, zb, zb + t),
    rect(xa - t, xa, za, zb),
    rect(xb, xb + t, za, zb),
  ];
  for (const bar of bars) onSide(p.metal, s, bar, paint, d);
  const y0 = s * HALF;
  const y1 = s * (HALF + d);
  poly(
    p.metal,
    [
      [xa, y0, za],
      [xb, y0, za],
      [xb, y1, za],
      [xa, y1, za],
    ],
    paint,
    [0, 0, 1],
  );
  poly(
    p.metal,
    [
      [xa, y0, zb],
      [xb, y0, zb],
      [xb, y1, zb],
      [xa, y1, zb],
    ],
    paint,
    [0, 0, -1],
  );
  poly(
    p.metal,
    [
      [xa, y0, za],
      [xa, y0, zb],
      [xa, y1, zb],
      [xa, y1, za],
    ],
    paint,
    [1, 0, 0],
  );
  poly(
    p.metal,
    [
      [xb, y0, za],
      [xb, y0, zb],
      [xb, y1, zb],
      [xb, y1, za],
    ],
    paint,
    [-1, 0, 0],
  );
}

/** A roller shutter: framed, brushed slats and its ribs, handle and roller box. */
function shutter(p: Parts, s: number, bay: Pt): void {
  const [xa, xb] = bay;
  const [za, zb] = SHUTTER_Z;
  bezel(p, s, bay, SHUTTER_Z);
  onSide(p.metal, s, rect(xa, xb, za, zb), silver, 0.006);
  for (let z = za + 0.12; z < zb - 0.1; z += 0.13)
    onSide(p.rubber, s, rect(xa + 0.01, xb - 0.01, z, z + 0.022), dark, 0.0085);
  onSide(p.rubber, s, rect(xa, xb, zb - 0.07, zb), dark, 0.0085);
  const cx = (xa + xb) / 2;
  onSide(p.metal, s, rect(cx - 0.22, cx + 0.22, za + 0.02, za + 0.075), alloy, 0.011);
}

/** A flat ring or disc on the right flank, facing +y: radii r0..r1 (0 for a full disc). */
function disc(
  mesh: MeshData,
  cx: number,
  cz: number,
  r0: number,
  r1: number,
  d: number,
  paint: Paint,
): void {
  const n = 12;
  const y = HALF + d;
  const at = (r: number, k: number): Vec3 => [
    cx + r * Math.cos((k * 2 * Math.PI) / n),
    y,
    cz + r * Math.sin((k * 2 * Math.PI) / n),
  ];
  if (r0 === 0) {
    poly(
      mesh,
      Array.from({ length: n }, (_, k) => at(r1, k)),
      paint,
      [0, 1, 0],
    );
    return;
  }
  for (let k = 0; k < n; k++)
    poly(mesh, [at(r0, k), at(r1, k), at(r1, k + 1), at(r0, k + 1)], paint, [0, 1, 0]);
}

/** An open side bay holding the hose reel, drum seen face-on. */
function reelBay(p: Parts, bay: Pt): void {
  const [xa, xb] = bay;
  const [za, zb] = SHUTTER_Z;
  bezel(p, 1, bay, SHUTTER_Z);
  onSide(p.rubber, 1, rect(xa, xb, za, zb), tone(0x12181a), 0.006);
  const cx = (xa + xb) / 2;
  const cz = (za + zb) / 2;
  disc(p.metal, cx, cz, 0.39, 0.45, 0.06, alloy);
  disc(p.rubber, cx, cz, 0.28, 0.39, 0.05, hoseBlack);
  disc(p.rubber, cx, cz, 0.17, 0.28, 0.052, tone(0x23292b));
  disc(p.metal, cx, cz, 0.07, 0.17, 0.062, silver);
  disc(p.rubber, cx, cz, 0, 0.07, 0.064, dark);
  // Crank handle off the hub and a hose lead down to its clip.
  p.metal.append(
    solidTube(
      [
        [cx, HALF + 0.064, cz],
        [cx, HALF + 0.15, cz],
        [cx + 0.14, HALF + 0.15, cz + 0.05],
      ],
      0.014,
      alloy,
      5,
    ),
  );
  p.rubber.append(
    solidTube(
      [
        [cx + 0.4, HALF + 0.05, cz - 0.06],
        [cx + 0.43, HALF + 0.04, za + 0.2],
        [cx + 0.3, HALF + 0.04, za + 0.06],
      ],
      0.02,
      hoseBlack,
      5,
    ),
  );
}

/** An open, lit equipment bay: shelf, cases and breathing-air bottles. */
function equipBay(p: Parts, bay: Pt): void {
  const [xa, xb] = bay;
  const [za, zb] = SHUTTER_Z;
  bezel(p, 1, bay, SHUTTER_Z);
  onSide(p.glow, 1, rect(xa, xb, za, zb), { color: light(0xffe9c4, 0.3) }, 0.006);
  onSide(p.glow, 1, rect(xa + 0.05, xb - 0.05, zb - 0.07, zb - 0.04), workLight, 0.01);
  const y: Pt = [HALF + 0.01, HALF + 0.12];
  const shelf = 1.8;
  poly(
    p.metal,
    [
      [xa, HALF + 0.006, shelf],
      [xb, HALF + 0.006, shelf],
      [xb, HALF + 0.12, shelf],
      [xa, HALF + 0.12, shelf],
    ],
    silver,
    [0, 0, 1],
  );
  const w = (xb - xa) / 3;
  [hoseCase, yellow, tone(0x2d383b)].forEach((paint, i) => {
    block(
      p.paint,
      [xa + 0.04 + i * w, xa + (i + 1) * w - 0.04],
      y,
      [za + 0.04, shelf - 0.03],
      paint,
      {
        bottom: true,
      },
    );
  });
  block(p.paint, [xa + 0.05, xa + w + 0.05], y, [shelf + 0.01, shelf + 0.22], tone(0x2d383b), {
    bottom: true,
  });
  for (const k of [1.55, 2.3])
    p.metal.append(
      solidTube(
        [
          [xa + w * k, HALF + 0.06, shelf + 0.01],
          [xa + w * k, HALF + 0.06, shelf + 0.4],
        ],
        0.07,
        alloy,
        6,
      ),
    );
}

/** A boarding step and grab rail where the body meets the cab. */
function boarding(p: Parts, s: number): void {
  const yo = s * (HALF + 0.07);
  const x = X1 - 0.07;
  p.metal.append(
    solidTube(
      [
        [x, yo, 1.4],
        [x, yo, 2.5],
      ],
      0.02,
      alloy,
      5,
    ),
  );
  for (const z of [1.4, 2.5])
    p.metal.append(
      solidTube(
        [
          [x, s * HALF, z],
          [x, yo, z],
        ],
        0.016,
        alloy,
        4,
      ),
    );
  block(
    p.metal,
    [X1 - 0.55, X1 - 0.05],
    [s * (SKIN - 0.02), s * (HALF + 0.2)],
    [0.84, 0.88],
    silver,
    {
      bottom: true,
    },
  );
  poly(
    p.rubber,
    rect(X1 - 0.52, X1 - 0.08, s * (SKIN + 0.02), s * (HALF + 0.17)).map(([px, py]): Vec3 => [
      px,
      py,
      0.883,
    ]),
    tread,
    [0, 0, 1],
  );
}

function lod(p: Parts, detail: CarDetail, red: Paint): void {
  const near = detail === 'high' || detail === 'standard';
  const high = detail === 'high';
  const mid = detail !== 'lowest';
  const deep: Paint = { color: scale(red.color, 0.4) };
  // Body: one prism, its roof edge chamfered only where it is looked at.
  const half = near ? HALF - 0.05 : HALF;
  for (const s of sides) {
    const wall: Vec3[] = [
      [X1, s * HALF, Z0],
      [X0, s * HALF, Z0],
      [X0, s * HALF, near ? ZT - 0.08 : ZT],
      [X1, s * HALF, near ? ZT - 0.08 : ZT],
    ];
    poly(p.paint, wall, red, [0, s, 0]);
    if (near)
      poly(
        p.paint,
        [
          [X1, s * HALF, ZT - 0.08],
          [X0, s * HALF, ZT - 0.08],
          [X0, s * half, ZT],
          [X1, s * half, ZT],
        ],
        red,
        [0, s, 1],
      );
  }
  poly(
    p.paint,
    [
      [X1, -half, ZT],
      [X0, -half, ZT],
      [X0, half, ZT],
      [X1, half, ZT],
    ],
    red,
    [0, 0, 1],
  );
  poly(
    p.paint,
    [
      [X0, -HALF, Z0],
      [X0, HALF, Z0],
      [X0, HALF, ZT - (near ? 0.08 : 0)],
      [X0, -HALF, ZT - (near ? 0.08 : 0)],
    ],
    red,
    [-1, 0, 0],
  );
  if (near)
    poly(
      p.paint,
      [
        [X0, -HALF, ZT - 0.08],
        [X0, HALF, ZT - 0.08],
        [X0, half, ZT],
        [X0, -half, ZT],
      ],
      red,
      [-1, 0, 1],
    );
  // Side: the locker run in silver shutters under a white band.
  for (const s of sides) {
    if (detail === 'lowest') {
      onSide(p.metal, s, rect(X0 + 0.25, X1 - 0.1, SHUTTER_Z[0], SHUTTER_Z[1]), silver, 0.004);
      continue;
    }
    if (near)
      for (const bay of BAYS)
        onSide(p.metal, s, rect(bay[0], bay[1], SHUTTER_Z[0], SHUTTER_Z[1]), silver, 0.004);
    else onSide(p.metal, s, rect(X0 + 0.25, X1 - 0.1, SHUTTER_Z[0], SHUTTER_Z[1]), silver, 0.004);
    onSide(p.paint, s, rect(X0 + 0.1, X1 - 0.05, 2.4, 2.47), LIVERY.band, 0.004);
  }
  if (detail === 'lowest') {
    // One pale stripe each side keeps the livery.
  }
  // Rear: a yellow chevron band and the lamps.
  const stripes = detail === 'lowest' ? 0 : near ? 4 : 2;
  for (let i = 0; i < stripes; i++) {
    const y = -1.0 + (i * 2.0) / Math.max(stripes - 1, 1);
    poly(
      p.paint,
      [
        [X0 - 0.004, y - 0.12, Z0 + 0.08],
        [X0 - 0.004, y + 0.12, Z0 + 0.08],
        [X0 - 0.004, y + 0.12 - 0.15, Z0 + 0.5],
        [X0 - 0.004, y - 0.12 - 0.15, Z0 + 0.5],
      ],
      yellow,
      [-1, 0, 0],
    );
  }
  for (const s of sides) {
    const role = s > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
    if (mid) {
      poly(
        p.glow,
        [
          [X0 - 0.01, s * 1.05 - 0.1, 1.86],
          [X0 - 0.01, s * 1.05 + 0.1, 1.86],
          [X0 - 0.01, s * 1.05 + 0.1, 2.1],
          [X0 - 0.01, s * 1.05 - 0.1, 2.1],
        ],
        { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] },
        [-1, 0, 0],
      );
    }
    if (near)
      poly(
        p.glow,
        [
          [X0 - 0.01, s * 0.9 - 0.06, 1.75],
          [X0 - 0.01, s * 0.9 + 0.06, 1.75],
          [X0 - 0.01, s * 0.9 + 0.06, 1.85],
          [X0 - 0.01, s * 0.9 - 0.06, 1.85],
        ],
        { color: light(0xffa020, 0.15), facade: [role, 0, 0, 0] },
        [-1, 0, 0],
      );
  }
  // Roof: the ladder along the gantry, and blue beacons that survive to the last level.
  const ladder: Pt[] = rect(X0 + 0.3, X1 - 0.2, -0.32, 0.32);
  poly(
    p.metal,
    ladder.map(([x, y]): Vec3 => [x, y, ZT + (near ? 0.2 : 0.12)]),
    silver,
    [0, 0, 1],
  );
  if (near) {
    for (let x = X0 + 0.6; x < X1 - 0.3; x += 0.55)
      poly(
        p.rubber,
        rect(x, x + 0.05, -0.28, 0.28).map(([px, py]): Vec3 => [px, py, ZT + 0.205]),
        dark,
        [0, 0, 1],
      );
    for (const s of sides)
      poly(
        p.metal,
        [
          [X0 + 0.3, s * 0.6, ZT + 0.2],
          [X1 - 0.2, s * 0.6, ZT + 0.2],
          [X1 - 0.2, s * 0.6, ZT + 0.05],
          [X0 + 0.3, s * 0.6, ZT + 0.05],
        ],
        dark,
        [0, s, 0],
      );
  }
  for (const s of sides) {
    if (mid) {
      const r = 0.14;
      block(p.glow, [X0 + 0.15 - r, X0 + 0.15 + r], [s - r, s + r], [ZT, ZT + 0.17], blueLight, {
        bottom: true,
      });
    } else {
      const r = 0.22;
      poly(
        p.glow,
        [
          [X0 + 0.15 - r, s - r, ZT + 0.02],
          [X0 + 0.15 + r, s - r, ZT + 0.02],
          [X0 + 0.15 + r, s + r, ZT + 0.02],
          [X0 + 0.15 - r, s + r, ZT + 0.02],
        ],
        blueLight,
        [0, 0, 1],
      );
    }
  }
  // Front light bar over the cab.
  poly(
    p.glow,
    [
      [3.3, -0.7, 3.0],
      [3.55, -0.7, 3.0],
      [3.55, 0.7, 3.0],
      [3.3, 0.7, 3.0],
    ],
    blueLight,
    [0, 0, 1],
  );
  if (high) mudguards(p, red, deep);
}

function ultra(p: Parts, red: Paint, fleet: number): void {
  const deep: Paint = { color: scale(red.color, 0.4) };
  shell(p.paint, red);
  mudguards(p, red, deep);

  // Side lockers: four roller shutters a side. Left: the pump panel. Right:
  // the hose reel in an open bay at the back, a lit equipment bay third.
  for (const s of sides) {
    BAYS.forEach((bay, i) => {
      if (s < 0 && i === PUMP_BAY) pumpPanel(p, bay);
      else if (s > 0 && i === 0) reelBay(p, bay);
      else if (s > 0 && i === PUMP_BAY) equipBay(p, bay);
      else shutter(p, s, bay);
    });
    // Reflective band under the shoulder, a rubbing strip below the lockers.
    onSide(p.paint, s, rect(X0 + 0.12, X1 - 0.08, 2.4, 2.47), LIVERY.band, 0.003);
    onSide(p.paint, s, rect(X0 + 0.12, X1 - 0.08, 2.47, 2.49), LIVERY.stripe, 0.0035);
    onSide(p.metal, s, rect(X0 + 0.12, X1 - 0.08, Z0 + 0.04, Z0 + 0.09), silver, 0.003);
    // Fleet number above the band, and amber side markers.
    const digits = String(fleet).split('');
    digits.forEach((digit, i) => {
      for (const [x0, x1, za, zb] of segments(Number(digit))) {
        const k = 0.11;
        const m = (u: number): number => (s > 0 ? -2.6 - u : -2.9 + u);
        const x = i * 1.4;
        onSide(
          p.paint,
          s,
          rect(
            Math.min(m((x + x0) * k), m((x + x1) * k)),
            Math.max(m((x + x0) * k), m((x + x1) * k)),
            2.54 + za * k,
            2.54 + zb * k,
          ),
          white,
          0.004,
        );
      }
    });
    for (const x of [X0 + 0.2, X1 - 0.3])
      onSide(p.glow, s, rect(x, x + 0.14, 1.2, 1.26), amberLight, 0.006, SKIN);
    boarding(p, s);
  }

  skirts(p, red);
  roof(p);
  rear(p);
  lights(p);
}

/** Lower body panels between the wheel arches: stepped in from the lockers, with a dark ledge line. */
function skirts(p: Parts, red: Paint): void {
  const lo = 0.78;
  const runs: Pt[] = [
    [X0, AXLE - 0.89],
    [AXLE + 0.89, X1],
  ];
  for (const s of sides)
    for (const [xa, xb] of runs) {
      onSide(p.paint, s, rect(xa, xb, lo, Z0), red, 0, SKIN);
      onSide(p.rubber, s, rect(xa, xb, Z0 - 0.06, Z0 - 0.02), dark, 0.004, SKIN);
      onSide(p.rubber, s, rect(xa, xb, lo, lo + 0.05), dark, 0.004, SKIN);
    }
  poly(
    p.paint,
    [
      [X0, -SKIN, lo],
      [X0, SKIN, lo],
      [X0, SKIN, Z0],
      [X0, -SKIN, Z0],
    ],
    red,
    [-1, 0, 0],
  );
}

function pumpPanel(p: Parts, bay: Pt): void {
  const [xa, xb] = bay;
  const s = -1;
  const [za, zb] = SHUTTER_Z;
  bezel(p, s, bay, SHUTTER_Z);
  onSide(p.rubber, s, rect(xa, xb, za, zb), tone(0x20292c), 0.006);
  const cx = (xa + xb) / 2;
  // Gauges, lit dimly, over a row of outlets with red caps.
  for (const dx of [-0.34, -0.11, 0.12, 0.35]) {
    const pts: Pt[] = [];
    for (let k = 0; k < 6; k++)
      pts.push([
        cx + dx + 0.065 * Math.cos((k * Math.PI) / 3),
        2.1 + 0.065 * Math.sin((k * Math.PI) / 3),
      ]);
    onSide(p.glow, s, pts, { color: light(0xcfeaff, 0.5) }, 0.009);
  }
  onSide(p.metal, s, rect(cx - 0.4, cx + 0.4, 1.86, 1.92), alloy, 0.009);
  for (const dx of [-0.3, 0, 0.3]) {
    p.metal.append(
      solidTube(
        [
          [cx + dx, s * (HALF + 0.005), 1.6],
          [cx + dx, s * (HALF + 0.16), 1.6],
        ],
        0.05,
        alloy,
        6,
      ),
    );
    poly(
      p.paint,
      Array.from({ length: 6 }, (_, k): Vec3 => [
        cx + dx + 0.05 * Math.cos((k * Math.PI) / 3),
        s * (HALF + 0.162),
        1.6 + 0.05 * Math.sin((k * Math.PI) / 3),
      ]),
      { color: srgb(0xb0201a) },
      [0, s, 0],
    );
  }
  // Lit work strip inside the head of the panel.
  onSide(p.glow, s, rect(xa + 0.1, xb - 0.1, 2.24, 2.27), workLight, 0.01);
}

function roof(p: Parts): void {
  const rails = 0.62;
  const gx0 = X0 + 0.3;
  const gx1 = X1 - 0.15;
  // Gantry: posts, rails and cross-bars carrying the ladder.
  const posts = [gx0 + 0.2, (gx0 + gx1) / 2, gx1 - 0.2];
  for (const x of posts) {
    for (const s of sides)
      block(
        p.metal,
        [x - 0.03, x + 0.03],
        [s * rails - 0.03, s * rails + 0.03],
        [ZT, ZT + 0.17],
        dark,
        { top: true, bottom: true },
      );
    block(
      p.metal,
      [x - 0.03, x + 0.03],
      [-rails - 0.03, rails + 0.03],
      [ZT + 0.17, ZT + 0.21],
      dark,
      { bottom: true },
    );
  }
  for (const s of sides)
    block(
      p.metal,
      [gx0, gx1],
      [s * rails - 0.025, s * rails + 0.025],
      [ZT + 0.17, ZT + 0.21],
      silver,
      { bottom: true, ends: true },
    );
  // Two-section ladder: stiles and rungs.
  const lz = ZT + 0.25;
  for (const s of sides) {
    block(
      p.metal,
      [gx0 + 0.1, gx1 - 0.1],
      [s * 0.34 - 0.025, s * 0.34 + 0.025],
      [ZT + 0.21, lz],
      alloy,
      { bottom: true, ends: true },
    );
  }
  for (let x = gx0 + 0.25; x < gx1 - 0.2; x += 0.3)
    poly(
      p.metal,
      rect(x, x + 0.035, -0.32, 0.32).map(([px, py]): Vec3 => [px, py, lz - 0.01]),
      alloy,
      [0, 0, 1],
    );
  // Walkway plate under the ladder.
  poly(
    p.rubber,
    rect(gx0 - 0.1, gx1 + 0.05, -0.9, 0.9).map(([x, y]): Vec3 => [x, y, ZT + 0.004]),
    tread,
    [0, 0, 1],
  );
  // Two suction hoses laid along the roof edge, with couplings.
  for (const s of sides) {
    const y = s * 0.98;
    p.rubber.append(
      solidTube(
        [
          [gx0 + 0.1, y, ZT + 0.08],
          [gx1 - 0.2, y, ZT + 0.08],
        ],
        0.075,
        hoseBlack,
        6,
      ),
    );
    for (const [x, dir] of [
      [gx0 + 0.1, 1],
      [gx1 - 0.2, -1],
    ] as const) {
      p.metal.append(
        solidTube(
          [
            [x, y, ZT + 0.08],
            [x + dir * 0.1, y, ZT + 0.08],
          ],
          0.088,
          silver,
          6,
        ),
      );
      poly(
        p.metal,
        Array.from({ length: 6 }, (_, k): Vec3 => [
          x,
          y + 0.088 * Math.cos((k * Math.PI) / 3),
          ZT + 0.08 + 0.088 * Math.sin((k * Math.PI) / 3),
        ]),
        silver,
        [-dir, 0, 0],
      );
    }
  }
}

/** A flat panel on the rear face: y/z points, lifted off it by `lift`. */
function onRear(mesh: MeshData, pts: readonly Pt[], paint: Paint, lift = 0): void {
  poly(
    mesh,
    pts.map(([y, z]): Vec3 => [X0 - lift, y, z]),
    paint,
    [-1, 0, 0],
  );
}

/** The rear face: lamps, a centre roller shutter between grab rails, chevrons under it. */
function rear(p: Parts): void {
  const x = X0 - 0.004;
  chevrons(p.paint, yellow, 0.86, 1.5, x);
  onRear(p.paint, rect(-1.14, 1.14, 1.5, 1.56), white, 0.004);
  onRear(p.rubber, rect(-1.14, 1.14, 0.82, 0.86), dark, 0.004);
  // Centre shutter, framed proud of the face.
  const ys = 0.62;
  const [za, zb] = [1.66, 2.5];
  const t = 0.05;
  for (const bar of [
    rect(-ys - t, ys + t, za - t, za),
    rect(-ys - t, ys + t, zb, zb + t),
    rect(-ys - t, -ys, za, zb),
    rect(ys, ys + t, za, zb),
  ])
    onRear(p.metal, bar, alloy, 0.03);
  const f0 = X0;
  const f1 = X0 - 0.03;
  for (const [pts, out] of [
    [
      [
        [-ys, za],
        [ys, za],
      ],
      [0, 0, 1],
    ],
    [
      [
        [-ys, zb],
        [ys, zb],
      ],
      [0, 0, -1],
    ],
  ] as const)
    poly(
      p.metal,
      [
        [f0, pts[0][0], pts[0][1]],
        [f0, pts[1][0], pts[1][1]],
        [f1, pts[1][0], pts[1][1]],
        [f1, pts[0][0], pts[0][1]],
      ],
      alloy,
      out,
    );
  onRear(p.metal, rect(-ys, ys, za, zb), alloy, 0.006);
  for (let z = za + 0.1; z < zb - 0.1; z += 0.14)
    onRear(p.metal, rect(-ys + 0.01, ys - 0.01, z, z + 0.014), tone(0x6b787c), 0.0085);
  onRear(p.rubber, rect(-ys, ys, zb - 0.07, zb), dark, 0.0085);
  onRear(p.metal, rect(-0.2, 0.2, za + 0.02, za + 0.075), alloy, 0.011);
  // Grab rails either side of it, on short stand-offs.
  for (const s of sides) {
    const y = s * 0.78;
    p.metal.append(
      solidTube(
        [
          [X0 - 0.08, y, 1.6],
          [X0 - 0.08, y, 2.58],
        ],
        0.02,
        alloy,
        5,
      ),
    );
    for (const z of [1.6, 2.58])
      p.metal.append(
        solidTube(
          [
            [X0, y, z],
            [X0 - 0.08, y, z],
          ],
          0.014,
          alloy,
          4,
        ),
      );
  }
  // Under-run bar and steps, hung from struts back to the body.
  const bx = X0 - 0.2;
  p.metal.append(
    solidTube(
      [
        [bx, -1.1, 0.74],
        [bx, 1.1, 0.74],
      ],
      0.05,
      silver,
      6,
    ),
  );
  for (const y of [-0.8, 0.8])
    p.metal.append(
      solidTube(
        [
          [bx, y, 0.74],
          [X0, y, 0.86],
        ],
        0.03,
        silver,
        5,
      ),
    );
  for (const s of sides) {
    block(p.metal, [bx - 0.22, bx + 0.02], [s - 0.18, s + 0.18], [0.64, 0.68], silver, {
      bottom: true,
    });
    poly(
      p.rubber,
      rect(bx - 0.2, bx, s - 0.16, s + 0.16).map(([px, py]): Vec3 => [px, py, 0.683]),
      tread,
      [0, 0, 1],
    );
    for (const dy of [-0.14, 0.14])
      p.metal.append(
        solidTube(
          [
            [bx - 0.05, s + dy, 0.66],
            [bx - 0.02, s + dy, 0.74],
          ],
          0.022,
          silver,
          5,
        ),
      );
  }
  // Lit plate above the shutter and the lamp units.
  poly(
    p.glow,
    [
      [x - 0.01, -0.3, 2.62],
      [x - 0.01, 0.3, 2.62],
      [x - 0.01, 0.3, 2.72],
      [x - 0.01, -0.3, 2.72],
    ],
    { color: light(0xdfeeff, 0.5) },
    [-1, 0, 0],
  );
  for (const s of sides) {
    const role = s > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
    const yc = s * 1.03;
    const lens = (z0: number, z1: number, paint: Paint): void => {
      poly(
        p.glow,
        [
          [x - 0.012, yc - 0.09, z0],
          [x - 0.012, yc + 0.09, z0],
          [x - 0.012, yc + 0.09, z1],
          [x - 0.012, yc - 0.09, z1],
        ],
        paint,
        [-1, 0, 0],
      );
    };
    poly(
      p.rubber,
      [
        [x - 0.004, yc - 0.12, 1.66],
        [x - 0.004, yc + 0.12, 1.66],
        [x - 0.004, yc + 0.12, 2.2],
        [x - 0.004, yc - 0.12, 2.2],
      ],
      dark,
      [-1, 0, 0],
    );
    lens(1.95, 2.15, { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] });
    lens(1.82, 1.92, { color: light(0xffa020, 0.15), facade: [role, 0, 0, 0] });
    lens(1.69, 1.79, { color: light(0xffffff, 0.12), facade: [CarLamp.reverse, 0, 0, 0] });
  }
}

function lights(p: Parts): void {
  // Rear blue beacons: a dark base under a glowing, faceted dome.
  for (const s of sides) {
    block(p.rubber, [X0 + 0.06, X0 + 0.36], [s - 0.15, s + 0.15], [ZT, ZT + 0.04], dark, {
      bottom: true,
    });
    const dome = (r: number, z: number, h: number): Vec3[] =>
      Array.from({ length: 8 }, (_, k): Vec3 => [
        X0 + 0.21 + r * Math.cos((k * Math.PI) / 4),
        s + r * Math.sin((k * Math.PI) / 4),
        z + h,
      ]);
    p.glow.append(
      solidTube(
        [
          [X0 + 0.21, s, ZT + 0.04],
          [X0 + 0.21, s, ZT + 0.2],
        ],
        0.13,
        blueLight,
        8,
      ),
    );
    poly(p.glow, dome(0.1, ZT + 0.2, 0), blueLight, [0, 0, 1]);
  }
  block(p.rubber, [X0 + 0.1, X0 + 0.3], [-0.72, 0.72], [ZT - 0.02, ZT + 0.07], dark, {
    bottom: true,
  });
  poly(
    p.glow,
    [
      [X0 + 0.098, -0.7, ZT],
      [X0 + 0.098, -0.14, ZT],
      [X0 + 0.098, -0.14, ZT + 0.055],
      [X0 + 0.098, -0.7, ZT + 0.055],
    ],
    blueLamp,
    [-1, 0, 0],
  );
  poly(
    p.glow,
    [
      [X0 + 0.098, 0.14, ZT],
      [X0 + 0.098, 0.7, ZT],
      [X0 + 0.098, 0.7, ZT + 0.055],
      [X0 + 0.098, 0.14, ZT + 0.055],
    ],
    blueLamp,
    [-1, 0, 0],
  );
  poly(
    p.glow,
    [
      [X0 + 0.098, -0.12, ZT],
      [X0 + 0.098, 0.12, ZT],
      [X0 + 0.098, 0.12, ZT + 0.055],
      [X0 + 0.098, -0.12, ZT + 0.055],
    ],
    amberLight,
    [-1, 0, 0],
  );
  // Front: a segmented blue light bar and the lit sign board over the cab.
  block(p.rubber, [3.2, 3.55], [-0.86, 0.86], [2.95, 3.04], dark, { bottom: true });
  for (let i = 0; i < 7; i++) {
    const y0 = -0.8 + i * 0.2386;
    block(p.glow, [3.24, 3.585], [y0, y0 + 0.2], [2.985, 3.115], blueLight, { bottom: true });
  }
  for (const s of sides)
    block(p.glow, [3.26, 3.5], [s * 0.89 - 0.025, s * 0.89 + 0.025], [2.99, 3.08], blueLight, {
      bottom: true,
    });
  // Blue flashers in the bumper, either side of the grille.
  for (const s of sides)
    block(p.glow, [4.42, 4.56], [s * 0.62 - 0.12, s * 0.62 + 0.12], [0.98, 1.08], blueLight, {
      bottom: true,
    });
  // Sign board: a lit white face with the crest cut dark into it.
  block(p.rubber, [2.88, 2.96], [-0.62, 0.62], [2.95, 3.32], dark, { bottom: true });
  poly(
    p.glow,
    [
      [2.962, -0.58, 2.99],
      [2.962, 0.58, 2.99],
      [2.962, 0.58, 3.28],
      [2.962, -0.58, 3.28],
    ],
    { color: light(0xfff4dc, 1.7) },
    [1, 0, 0],
  );
  for (const piece of CREST)
    poly(
      p.rubber,
      piece.map(([u, v]): Vec3 => [2.964, -0.2 + 0.4 * u, 3.01 + 0.24 * v]),
      dark,
      [1, 0, 0],
    );
}
