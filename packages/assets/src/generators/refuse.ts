import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { place } from '../kit/build.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Vec2 } from '../kit/polygon.ts';
import { inset } from '../kit/polygon.ts';
import { bezier, box, cylinder } from '../kit/shapes.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import { truck } from './truck.ts';

const dark: Paint = { color: srgb(0x1d3031) };
const ivory: Paint = { color: srgb(0xbcbba7) };
const steel: Paint = { color: srgb(0x788783) };
const red: Paint = { color: srgb(0xb43b30) };

/** A retrofitted municipal rear loader, facing +X. */
export function refuse(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  if (detail === 'ultra') return refuseUltra(seed);
  const b = truck(detail, 0x299e94, seed);
  const random = new Random(seed + 117);
  const teal: Paint = { color: scale(srgb(0x299e94), random.range(0.9, 1.08)) };
  const shade: Paint = { color: scale(teal.color, 0.48) };
  const near = detail !== 'low' && detail !== 'lowest';
  const high = detail === 'high';
  const mesh = new MeshData();
  const glow = new MeshData();
  const half = 1.22;
  // Five profile corners, no hidden bottom, and just one plane per side.
  // The sloped compactor is part of the silhouette even at the last LOD.
  const profile: readonly (readonly [number, number])[] = [
    [-4.46, 1.15],
    [1.9, 1.15],
    [1.75, 3.24],
    [-3.0, 3.24],
    [-3.66, 3.05],
  ];
  const pt = (i: number, y: number): Vec3 => {
    const [x, z] = profile[i] ?? [-4.46, 1.15];
    return [x, y, z];
  };
  const uv = [
    [0, 0],
    [1, 0],
    [1, 1],
  ] as const;
  for (const side of [-1, 1]) {
    // Profile is counterclockwise in x/z (normal points toward -y).
    for (let i = 1; i < profile.length - 1; i++) {
      const a = pt(0, side * half),
        c = pt(i, side * half),
        d = pt(i + 1, side * half);
      if (side < 0) mesh.tri(a, c, d, teal, uv);
      else mesh.tri(a, d, c, teal, uv);
    }
  }
  for (let i = 1; i < profile.length; i++) {
    const j = (i + 1) % profile.length;
    mesh.quad(pt(i, -half), pt(i, half), pt(j, half), pt(j, -half), i === 4 ? shade : teal);
  }
  // Flat graphics are deliberately individual outward-facing surfaces, not
  // boxes with five unseen faces. Strong ivory survives at every distance.
  const sideQuad = (
    side: number,
    points: readonly [number, number][],
    paint: Paint,
    offset = 0.005,
  ): void => {
    const [a, c, d, e] = points.map(([x, z]) => [x, side * (half + offset), z] as Vec3) as [
      Vec3,
      Vec3,
      Vec3,
      Vec3,
    ];
    if (side < 0) mesh.quad(a, c, d, e, paint);
    else mesh.quad(e, d, c, a, paint);
  };
  for (const side of [-1, 1]) {
    sideQuad(
      side,
      [
        [-2.2, 1.98],
        [0.85, 1.98],
        [0.85, 2.67],
        [-2.2, 2.67],
      ],
      ivory,
    );
    if (detail !== 'lowest') {
      // Diagonal bars form a fleet mark, never a medical cross.
      for (const x of [-1.6, -1.12])
        sideQuad(
          side,
          [
            [x, 2.04],
            [x + 0.17, 2.04],
            [x + 0.56, 2.6],
            [x + 0.39, 2.6],
          ],
          shade,
          0.01,
        );
    }
  }
  mesh.quad(
    [-2.35, -0.5, 3.246],
    [1.1, -0.5, 3.246],
    [1.1, 0.5, 3.246],
    [-2.35, 0.5, 3.246],
    ivory,
  );

  // Rear panel follows the inclined face; its dark field and ivory edges
  // describe the open hopper without a hidden interior volume.
  const rear = (
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    paint: Paint,
    offset = 0.012,
  ): void => {
    const x = (z: number): number => -4.46 + (z - 1.15) * (0.8 / 1.9) - offset;
    mesh.quad([x(z0), y1, z0], [x(z0), y0, z0], [x(z1), y0, z1], [x(z1), y1, z1], paint);
  };
  if (detail !== 'lowest') {
    rear(-0.82, 0.82, 1.6, 2.7, dark);
    rear(-1.12, -0.88, 1.5, 2.83, ivory);
    rear(0.88, 1.12, 1.5, 2.83, ivory);
    rear(-1.12, 1.12, 2.72, 2.9, ivory);
    // The carrier lip catches light and reads as a bin lift from above.
    rear(-0.8, 0.8, 1.48, 1.63, steel, 0.02);
  }
  if (near) {
    for (const side of [-1, 1]) {
      const a = side < 0 ? -1.12 : 0.88;
      const c = side < 0 ? -0.88 : 1.12;
      for (const z of [1.63, 2.02, 2.41]) rear(a, c, z, z + 0.16, red, 0.018);
      // Painted ram and chrome piston on the side of the sloping tail.
      sideQuad(
        side,
        [
          [-3.54, 1.41],
          [-3.34, 1.41],
          [-3.85, 2.2],
          [-4.02, 2.2],
        ],
        dark,
        0.02,
      );
      sideQuad(
        side,
        [
          [-3.64, 1.54],
          [-3.52, 1.54],
          [-3.91, 2.16],
          [-4.03, 2.16],
        ],
        steel,
        0.025,
      );
      sideQuad(
        side,
        [
          [-3.9, 2.1],
          [-3.83, 2.1],
          [-4.12, 2.55],
          [-4.19, 2.55],
        ],
        ivory,
        0.025,
      );
      // Contrasting fork shoes on the lower rear.
      rear(side < 0 ? -0.72 : 0.5, side < 0 ? -0.5 : 0.72, 1.22, 1.55, steel, 0.025);
      // Amber marker, plus the single cyan service panel on the right.
      const y = side * (half + 0.03);
      const amber: Paint = { color: light(0xffa43e, 1.1) };
      const q = (x0: number, x1: number, z0: number, z1: number, paint: Paint): void => {
        const a: Vec3 = [x0, y, z0],
          c: Vec3 = [x1, y, z0],
          d: Vec3 = [x1, y, z1],
          e: Vec3 = [x0, y, z1];
        if (side < 0) glow.quad(a, c, d, e, paint);
        else glow.quad(e, d, c, a, paint);
      };
      q(-3.35, -3.02, 2.85, 2.91, amber);
      if (side < 0) q(-2.57, -2.37, 2.23, 2.39, { color: light(0x45d9e7, 0.8) });
    }
    for (const x of [-1.6, -0.6, 0.4]) {
      mesh.quad(
        [x, -0.72, 3.255],
        [x + 0.1, -0.72, 3.255],
        [x + 0.1, 0.72, 3.255],
        [x, 0.72, 3.255],
        shade,
      );
    }
  }
  if (high) {
    for (const side of [-1, 1]) {
      // Curved exposed hoses are reserved for the close-up miniature.
      b.add(
        'rubber',
        solidTube(
          bezier(
            [-3.08, side * 1.25, 1.55],
            [-3.65, side * 1.3, 1.25],
            [-4.02, side * 1.25, 1.95],
            5,
          ),
          0.035,
          dark,
          6,
        ),
      );
      sideQuad(
        side,
        [
          [-2.5, 1.32],
          [-2.4, 1.32],
          [-2.4, 1.88],
          [-2.5, 1.88],
        ],
        shade,
      );
    }
    mesh.quad([0.3, -0.35, 3.27], [0.9, -0.35, 3.27], [0.9, 0.2, 3.27], [0.3, 0.2, 3.27], dark);
    mesh.quad([0.4, -0.25, 3.28], [0.8, -0.25, 3.28], [0.8, 0.1, 3.28], [0.4, 0.1, 3.28], steel);
  }
  const lamp: Paint = { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] };
  for (const y of [-0.95, 0.95]) {
    glow.quad(
      [-4.48, y + 0.12, 1.16],
      [-4.48, y - 0.12, 1.16],
      [-4.41, y - 0.12, 1.32],
      [-4.41, y + 0.12, 1.32],
      lamp,
    );
  }
  b.add('paint', mesh);
  b.add('glow', glow);
  return b.build();
}

const tread: Paint = { color: srgb(0x0e1416) };
const chrome: Paint = { color: srgb(0xa9b4b2) };

/**
 * Close-up tier: a rounded, hoop-ribbed compactor, a separate raked tailgate
 * with a real loading mouth, the bin lifter under it, external rams with
 * their hoses, rear mudguards with dark liners, riding steps and lamp units.
 */
function refuseUltra(seed: number): AssetBuild {
  const b = truck('ultra', 0x299e94, seed);
  const random = new Random(seed + 117);
  const teal: Paint = { color: scale(srgb(0x299e94), random.range(0.88, 1.1)) };
  const shade: Paint = { color: scale(teal.color, 0.5) };
  const deep: Paint = { color: scale(teal.color, 0.3) };
  const body = new MeshData();
  const metal = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;

  // Compactor: one cross-section swept front to back, rolled in at both
  // ends, with two raised hoops that read as ribs from the side and above.
  const section: Vec2[] = [
    [1.17, 1.15],
    [1.24, 1.26],
    [1.245, 2.75],
    [1.17, 3.12],
    [0.95, 3.27],
    [0.45, 3.32],
  ];
  const ring = (x: number, grow: number, roll = 0): Vec3[] => {
    const half = section.map(([y, z]): Vec3 => [
      x,
      y * (1 + grow) - roll,
      z > 2.9 ? z + grow * 1.2 - roll : z,
    ]);
    return [...half.map(([px, y, z]): Vec3 => [px, -y, z]), ...half.reverse()];
  };
  const ribs = [1.32, -2.42];
  const stations: Vec3[][] = [ring(1.9, 0, 0.06), ring(1.86, 0, 0.015), ring(1.8, 0)];
  for (const x of ribs) stations.push(ring(x + 0.09, 0), ring(x, 0.028), ring(x - 0.09, 0));
  stations.push(ring(-2.9, 0), ring(-2.96, 0, 0.015), ring(-3.0, 0, 0.06));
  sweep(body, stations, (i) => (i % 3 === 0 && i > 0 && i < 9 ? shade : teal), 2.2);
  for (const [r, facing] of [
    [stations[0], 1],
    [stations.at(-1), -1],
  ] as const) {
    if (r !== undefined) poly(body, r, teal, [facing, 0, 0]);
  }

  // Tailgate: a raked side profile pushed across with chamfered edges.
  const profile: Vec2[] = [
    [-3.0, 1.15],
    [-3.0, 3.3],
    [-3.42, 3.34],
    [-4.12, 2.98],
    [-4.53, 1.98],
    [-4.58, 1.86],
    [-4.5, 1.78],
    [-4.5, 0.95],
    [-3.86, 0.95],
    [-3.76, 1.15],
  ];
  const mouthEdge = 6;
  const outer = inset(profile, 0.045);
  const band = (pts: readonly Vec2[], y: number): Vec3[] => pts.map(([x, z]): Vec3 => [x, y, z]);
  const tailRings = [
    band(outer, -1.2),
    band(profile, -1.155),
    band(profile, 1.155),
    band(outer, 1.2),
  ];
  const tailPaint = (e: number): Paint => (e === 4 || e === 5 ? ivory : e === 3 ? teal : shade);
  for (let r = 0; r < 3; r++) {
    for (let e = 0; e < profile.length; e++) {
      if (r === 1 && e === mouthEdge) continue;
      const f = (e + 1) % profile.length;
      const a = tailRings[r]?.[e];
      const c = tailRings[r]?.[f];
      const d = tailRings[r + 1]?.[f];
      const g = tailRings[r + 1]?.[e];
      if (a === undefined || c === undefined || d === undefined || g === undefined) continue;
      const mx = (a[0] + c[0]) / 2;
      const mz = (a[2] + c[2]) / 2;
      poly(body, [a, c, d, g], tailPaint(e), [mx + 3.8, (a[1] + d[1]) / 2, mz - 2.1]);
    }
  }
  for (const side of sides) {
    const contour = outer.map(([x, z]) => new Vector2(x, z));
    for (const t of ShapeUtils.triangulateShape(contour, [])) {
      poly(
        body,
        t.map((k) => {
          const [x, z] = outer[k] ?? [0, 0];
          return [x, side * 1.2, z] as Vec3;
        }),
        shade,
        [0, side, 0],
      );
    }
  }

  // Loading mouth: framed opening into a dark hopper with the packer blade.
  const back: Vec3 = [-1, 0, 0];
  const mouth = { x0: -4.5, x1: -4.06, y: 0.88, z0: 1.2, z1: 1.74 };
  const rx = mouth.x0;
  for (const [y0, y1, z0, z1] of [
    [-1.155, -mouth.y, 0.95, 1.78],
    [mouth.y, 1.155, 0.95, 1.78],
    [-mouth.y, mouth.y, 0.95, mouth.z0],
    [-mouth.y, mouth.y, mouth.z1, 1.78],
  ] as const) {
    poly(
      body,
      [
        [rx, y0, z0],
        [rx, y1, z0],
        [rx, y1, z1],
        [rx, y0, z1],
      ],
      shade,
      back,
    );
  }
  const { x1, y, z0, z1 } = mouth;
  const inner = (pts: Vec3[], paint: Paint): void => {
    poly(rubber, pts, paint, [-4.3, 0, 1.47], true);
  };
  inner(
    [
      [rx, -y, z0],
      [x1, -y, z0],
      [x1, y, z0],
      [rx, y, z0],
    ],
    steel,
  );
  inner(
    [
      [rx, -y, z1],
      [x1, -y, z1],
      [x1, y, z1],
      [rx, y, z1],
    ],
    tread,
  );
  inner(
    [
      [x1, -y, z0],
      [x1, y, z0],
      [x1, y, z1],
      [x1, -y, z1],
    ],
    tread,
  );
  for (const s of sides)
    inner(
      [
        [rx, s * y, z0],
        [x1, s * y, z0],
        [x1, s * y, z1],
        [rx, s * y, z1],
      ],
      dark,
    );
  poly(
    metal,
    [
      [x1 + 0.01, -0.8, 1.5],
      [x1 + 0.01, 0.8, 1.5],
      [rx + 0.1, 0.8, 1.72],
      [rx + 0.1, -0.8, 1.72],
    ],
    chrome,
    [-1, 0, -0.5],
  );
  for (const s of sides)
    b.add('paint', box(0.07, 0.1, 0.6, ivory), place(-4.53, s * (y + 0.05), 1.18));
  b.add('paint', box(0.1, 1.86, 0.07, ivory), place(-4.53, 0, 1.15));

  // Hazard chevrons on the bumper face below the mouth.
  for (let i = 0; i < 10; i++) {
    const y0 = -1.1 + i * 0.22;
    poly(
      body,
      [
        [-4.506, y0, 0.97],
        [-4.506, y0 + 0.11, 0.97],
        [-4.506, y0 + 0.21, 1.13],
        [-4.506, y0 + 0.1, 1.13],
      ],
      i % 2 === 0 ? red : ivory,
      back,
    );
  }

  // Bin lifter: pivot shaft, two arms, comb bar, fork tines and small rams.
  metal.append(
    solidTube(
      [
        [-4.6, -0.82, 1.08],
        [-4.6, 0.82, 1.08],
      ],
      0.055,
      steel,
      8,
    ),
  );
  for (const s of sides) {
    b.add('metal', box(0.09, 0.12, 0.56, steel, 0.02), place(-4.66, s * 0.62, 0.52));
    b.add('metal', box(0.3, 0.06, 0.05, chrome), place(-4.86, s * 0.48, 0.62));
    b.add('metal', box(0.3, 0.06, 0.05, chrome), place(-4.86, s * 0.76, 0.62));
    metal.append(
      solidTube(
        [
          [-4.52, s * 0.4, 0.96],
          [-4.64, s * 0.5, 0.62],
        ],
        0.03,
        chrome,
        6,
      ),
    );
  }
  b.add('paint', box(0.1, 1.6, 0.14, ivory, 0.025), place(-4.7, 0, 0.6));

  // Tailgate rams, hoses and hinge.
  for (const s of sides) {
    const yr = s * 1.29;
    const foot: Vec3 = [-2.72, yr, 1.32];
    const top: Vec3 = [-3.62, yr, 3.08];
    const mid: Vec3 = [-3.12, yr, 2.1];
    metal.append(solidTube([foot, mid], 0.1, steel, 10));
    metal.append(solidTube([mid, top], 0.05, chrome, 8));
    for (const p of [foot, top])
      b.add('rubber', box(0.14, 0.12, 0.12, dark), place(p[0], s * 1.25, p[2] - 0.06));
    for (const [dz, dy] of [
      [0, 0.06],
      [0.5, 0.1],
    ] as const) {
      rubber.append(
        solidTube(
          bezier(
            [-2.78, yr, 1.42 + dz * 0.3],
            [-2.5, s * (1.29 + dy), 1.0 + dz],
            [-2.1, s * 1.27, 1.5 + dz * 0.6],
            4,
          ),
          0.022,
          tread,
          5,
        ),
      );
    }
    metal.append(
      solidTube(
        [
          [-4.3, s * 1.235, 1.12],
          [-4.3, s * 1.235, 1.86],
        ],
        0.022,
        chrome,
        6,
      ),
    );
  }
  metal.append(
    solidTube(
      [
        [-3.06, -1.1, 3.33],
        [-3.06, 1.1, 3.33],
      ],
      0.07,
      steel,
      8,
    ),
  );

  // Rear mudguards over both axles, liners dark, outer lip teal.
  for (const s of sides) {
    const arc: Vec2[] = [];
    for (let i = 0; i <= 4; i++) arc.push(polar(-3.1, Math.PI * (0.95 - i * 0.1125)));
    for (let i = 0; i <= 4; i++) arc.push(polar(-1.65, Math.PI * (0.5 - i * 0.1125)));
    for (let i = 0; i + 1 < arc.length; i++) {
      const [ax, az] = arc[i] ?? [0, 0];
      const [cx, cz] = arc[i + 1] ?? [0, 0];
      const centre = i < 4 ? -3.1 : -1.65;
      const grow = (x: number, z: number, k: number): Vec2 => {
        if (i === 4) return [x, z + k];
        const dx = x - centre,
          dz = z - 0.54,
          l = Math.hypot(dx, dz);
        return [x + (dx / l) * k, z + (dz / l) * k];
      };
      const [ox, oz] = grow(ax, az, 0.07);
      const [px, pz] = grow(cx, cz, 0.07);
      const out: Vec3 = [(ax + cx) / 2 - centre, 0, (az + cz) / 2 - 0.54];
      poly(
        rubber,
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
        body,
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
        body,
        [
          [ax, s * 1.3, az],
          [cx, s * 1.3, cz],
          [px, s * 1.3, pz],
          [ox, s * 1.3, oz],
        ],
        teal,
        [0, s, 0],
      );
    }
    // Riding step and its tread plate at the back corner.
    b.add('metal', box(0.28, 0.4, 0.05, steel), place(-4.7, s * 0.98, 0.55));
    poly(
      rubber,
      [
        [-4.82, s * 0.8, 0.602],
        [-4.58, s * 0.8, 0.602],
        [-4.58, s * 1.16, 0.602],
        [-4.82, s * 1.16, 0.602],
      ],
      tread,
      [0, 0, 1],
    );
  }

  // Livery: a broad ivory panel between the ribs, an angular fleet mark and
  // the seed's two-digit fleet number.
  const bars = 2 + Math.floor(random.float() * 3);
  const number = 10 + Math.floor(random.float() * 90);
  for (const s of sides) {
    const yp = s * 1.252;
    const side = (pts: Vec2[], paint: Paint, lift = 0): void => {
      poly(
        body,
        pts.map(([x, z]): Vec3 => [x, yp + s * lift, z]),
        paint,
        [0, s, 0],
      );
    };
    side(
      [
        [-2.25, 1.62],
        [1.18, 1.62],
        [1.18, 2.62],
        [-2.25, 2.62],
      ],
      ivory,
    );
    for (let i = 0; i < bars; i++) {
      const x = -2.0 + i * 0.34;
      side(
        [
          [x, 1.74],
          [x + 0.18, 1.74],
          [x + 0.58, 2.5],
          [x + 0.4, 2.5],
        ],
        shade,
        0.004,
      );
    }
    String(number)
      .split('')
      .forEach((digit, i) => {
        for (const [x0, x1, za, zb] of segments(Number(digit))) {
          // Seen from +y the truck's front is on the left: mirror so it reads.
          const m = (u: number): number => (s > 0 ? 1.16 - u : u);
          const x = 0.28 + i * 0.36;
          side(
            [
              [m(x + x0), za],
              [m(x + x1), za],
              [m(x + x1), zb],
              [m(x + x0), zb],
            ],
            deep,
            0.004,
          );
        }
      });
    // A pale rubbing strip low down and amber side markers.
    side(
      [
        [-2.95, 1.3],
        [1.8, 1.3],
        [1.8, 1.36],
        [-2.95, 1.36],
      ],
      steel,
      0.006,
    );
    for (const x of [-2.7, 0, 1.6]) {
      poly(
        glow,
        [
          [x, s * 1.262, 1.4],
          [x + 0.14, s * 1.262, 1.4],
          [x + 0.14, s * 1.262, 1.46],
          [x, s * 1.262, 1.46],
        ],
        { color: light(0xffa43e, 1.1) },
        [0, s, 0],
      );
    }
  }
  // Retrofit status screen on the kerb side.
  poly(
    rubber,
    [
      [-2.85, -1.258, 2.0],
      [-2.55, -1.258, 2.0],
      [-2.55, -1.258, 2.3],
      [-2.85, -1.258, 2.3],
    ],
    dark,
    [0, -1, 0],
  );
  poly(
    glow,
    [
      [-2.82, -1.262, 2.05],
      [-2.58, -1.262, 2.05],
      [-2.58, -1.262, 2.25],
      [-2.82, -1.262, 2.25],
    ],
    { color: light(0x45d9e7, 0.8) },
    [0, -1, 0],
  );

  // Roof: battery and compressor modules on a pale service deck, a conduit
  // to the tailgate, and amber beacons on the hinge housing.
  poly(
    body,
    [
      [-2.3, -0.5, 3.335],
      [1.3, -0.5, 3.335],
      [1.3, 0.5, 3.335],
      [-2.3, 0.5, 3.335],
    ],
    ivory,
    [0, 0, 1],
  );
  const podX = random.range(-1.6, 0.2);
  b.add('metal', box(1.1, 0.8, 0.22, dark, 0.05), place(podX, 0, 3.32));
  b.add('paint', box(0.5, 0.5, 0.12, teal, 0.04), place(podX + 1.0, 0.1, 3.32));
  poly(
    glow,
    [
      [podX - 0.3, -0.401, 3.42],
      [podX + 0.1, -0.401, 3.42],
      [podX + 0.1, -0.401, 3.46],
      [podX - 0.3, -0.401, 3.46],
    ],
    { color: light(0x45d9e7, 0.9) },
    [0, -1, 0],
  );
  metal.append(
    solidTube(
      bezier([podX - 0.55, 0.3, 3.4], [-2.6, 0.55, 3.45], [-3.1, 0.6, 3.38], 4),
      0.03,
      steel,
      6,
    ),
  );
  for (const s of sides) {
    b.add('metal', cylinder(0.08, 0.05, dark, 8), place(-3.22, s * 0.88, 3.33));
    b.add(
      'glow',
      cylinder(0.065, 0.11, { color: light(0xff9d25, 1.3) }, 8, 0.045),
      place(-3.22, s * 0.88, 3.38),
    );
  }

  // Rear lamp units: dark bezels with tail, indicator and reversing lenses.
  for (const s of sides) {
    const role = s > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight;
    const yc = s * 1.02;
    const lens = (z0: number, z1: number, paint: Paint, dx: number): void => {
      poly(
        glow,
        [
          [-4.5 - dx, yc - 0.1, z0],
          [-4.5 - dx, yc + 0.1, z0],
          [-4.5 - dx, yc + 0.1, z1],
          [-4.5 - dx, yc - 0.1, z1],
        ],
        paint,
        back,
      );
    };
    poly(
      rubber,
      [
        [-4.508, yc - 0.12, 1.2],
        [-4.508, yc + 0.12, 1.2],
        [-4.508, yc + 0.12, 1.74],
        [-4.508, yc - 0.12, 1.74],
      ],
      dark,
      back,
    );
    lens(1.5, 1.7, { color: light(0xff2a1c, 2), facade: [CarLamp.tail, 0, 0, 0] }, 0.014);
    lens(1.38, 1.47, { color: light(0xffa020, 0.15), facade: [role, 0, 0, 0] }, 0.014);
    lens(1.24, 1.34, { color: light(0xffffff, 0.12), facade: [CarLamp.reverse, 0, 0, 0] }, 0.014);
    // Amber strip under the lip, the working light of the loader.
    poly(
      glow,
      [
        [-4.52, s * 0.08, 1.786],
        [-4.52, s * 0.7, 1.786],
        [-4.43, s * 0.7, 1.786],
        [-4.43, s * 0.08, 1.786],
      ],
      { color: light(0xffa43e, 1) },
      [0, 0, -1],
    );
  }

  b.add('paint', body).add('metal', metal).add('rubber', rubber).add('glow', glow);
  return b.build();
}

/** A point on a mudguard's inner arc over the wheel at x. */
function polar(x: number, angle: number): Vec2 {
  return [x + 0.62 * Math.cos(angle), 0.54 + 0.62 * Math.sin(angle)];
}

/** Seven-segment strokes of a digit as x0, x1, z0, z1 in a 0.24 by 0.42 cell. */
function segments(digit: number): [number, number, number, number][] {
  const t = 0.055;
  const all: [number, number, number, number][] = [
    [0, 0.24, 2.47 - t, 2.47],
    [0.24 - t, 0.24, 2.26, 2.47],
    [0.24 - t, 0.24, 2.05, 2.26],
    [0, 0.24, 2.05, 2.05 + t],
    [0, t, 2.05, 2.26],
    [0, t, 2.26, 2.47],
    [0, 0.24, 2.26 - t / 2, 2.26 + t / 2],
  ];
  const on = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f][digit] ?? 0;
  return all.filter((_, i) => (on >> i) & 1);
}

/** A convex polygon fanned into triangles facing `out` (or toward it when `inward`). */
function poly(mesh: MeshData, pts: readonly Vec3[], paint: Paint, out: Vec3, inward = false): void {
  const a = pts[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < pts.length; i++) {
    let c = pts[i];
    let d = pts[i + 1];
    if (c === undefined || d === undefined) continue;
    let dir = out;
    if (inward) {
      const m = [(a[0] + c[0] + d[0]) / 3, (a[1] + c[1] + d[1]) / 3, (a[2] + c[2] + d[2]) / 3];
      dir = [out[0] - (m[0] ?? 0), out[1] - (m[1] ?? 0), out[2] - (m[2] ?? 0)];
    }
    const n = faceNormal(a, c, d);
    if (n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2] < 0) [c, d] = [d, c];
    mesh.tri(a, c, d, paint, [
      [a[0] + a[1], a[2]],
      [c[0] + c[1], c[2]],
      [d[0] + d[1], d[2]],
    ]);
  }
}

/**
 * Quads between rings of matching points, facing away from the line
 * y = 0, z = axisZ, with normals averaged across soft edges so the
 * shoulders read rounded while chamfers and ribs keep their crease.
 */
function sweep(
  mesh: MeshData,
  rings: readonly Vec3[][],
  paint: (segment: number) => Paint,
  axisZ: number,
): void {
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
    let x = 0,
      yy = 0,
      z = 0;
    for (const fi of [i - 1, i])
      for (const fj of [j - 1, j]) {
        const n = normals[fi]?.[fj];
        if (n === undefined || n[0] * own[0] + n[1] * own[1] + n[2] * own[2] < 0.8) continue;
        x += n[0];
        yy += n[1];
        z += n[2];
      }
    const l = Math.hypot(x, yy, z);
    return [x / l, yy / l, z / l];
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
        mesh.vertex(p, vertexNormal(ci, cj, own), [p[0], p[2]], paint(i));
      }
    }
}
