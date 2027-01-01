import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';

const PAINTS = [
  0x8a8572, 0x8e2a22, 0x55704c, 0x4d6a7a, 0x9a7a2c, 0x2d4566, 0x8f8f88, 0x5c605a,
] as const;
const color = (hex: number): Paint => ({ color: srgb(hex) });
const trim = color(0x17191a);
const glass = color(0x385460);
const tyre = color(0x111315);
const steel = color(0xd7d9d4);
const cladding = color(0x626568);
const lamp = (hex: number, strength: number, role: number): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});

/** Period solid colours, in linear vertex-colour space. */
export function sferaCuboPaints(): readonly Vec3[] {
  return PAINTS.map(srgb);
}

/** Sfera Cubo: an older, angular city hatchback, facing +X. */
export function sferaCubo(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const random = new Random(seed);
  const base = srgb(random.pick(PAINTS));
  const shade = random.range(0.9, 1.08);
  const body: Paint = { color: override ?? [base[0] * shade, base[1] * shade, base[2] * shade] };
  if (detail === 'low' || detail === 'lowest') return sferaCuboFar(body, detail === 'low');
  const ultra = detail === 'ultra';
  const close = ultra || detail === 'high';
  const mesh = new MeshData();
  const windows = new MeshData();
  const glow = new MeshData();
  const shiny = new MeshData();
  const plastic = new MeshData();
  const add = (material: 'rubber' | 'metal', size: Vec3, pos: Vec3, paint: Paint): void => {
    b.add(material, box(...size, paint), place(...pos));
  };
  const poly = (target: MeshData, points: readonly Vec3[], paint: Paint, inside: Vec3): void => {
    const a = points[0];
    if (!a) return;
    for (let i = 1; i + 1 < points.length; i++) {
      let c = points[i];
      let d = points[i + 1];
      if (!c || !d) continue;
      const n = faceNormal(a, c, d);
      if (n[0] * (a[0] - inside[0]) + n[1] * (a[1] - inside[1]) + n[2] * (a[2] - inside[2]) < 0)
        [c, d] = [d, c];
      target.tri(a, c, d, paint, [
        [0, 0],
        [1, 0],
        [1, 1],
      ]);
    }
  };
  const centre: Vec3 = [0, 0, 0.9];
  // One flat-sided prism: stub bonnet, flat upright windscreen, long flat roof, vertical hatch.
  const W = 0.73;
  const profile: readonly (readonly [number, number])[] = [
    [-1.69, 0.3],
    [1.69, 0.3],
    [1.69, 0.82],
    [0.95, 0.88],
    [0.55, 1.45],
    [-1.62, 1.45],
    [-1.69, 0.9],
  ];
  // The upper glasshouse tapers in, leaving a defined shoulder below it.
  const widthAt = (z: number): number => W - Math.max(0, z - 0.88) * 0.14;
  const outline = profile.map(([x, z]) => new Vector2(x, z));
  const triangles = ShapeUtils.triangulateShape(outline, []);
  for (const side of [-1, 1]) {
    for (const indices of triangles) {
      const points = indices.map((i): Vec3 => {
        const [x, z] = profile[i] ?? [0, 0];
        return [x, side * widthAt(z), z];
      });
      poly(mesh, points, body, centre);
    }
  }
  for (let i = 0; i < profile.length; i++) {
    const [x0, z0] = profile[i] ?? [0, 0];
    const [x1, z1] = profile[(i + 1) % profile.length] ?? [0, 0];
    poly(
      mesh,
      [
        [x0, -widthAt(z0), z0],
        [x0, widthAt(z0), z0],
        [x1, widthAt(z1), z1],
        [x1, -widthAt(z1), z1],
      ],
      body,
      centre,
    );
  }
  // The Mk1's grey plastic: wrap-round bumpers and a full-length sill band.
  for (const x of [-1.62, 1.62]) {
    if (ultra) b.add('rubber', box(0.24, 1.52, 0.2, cladding, 0.025), place(x, 0, 0.24));
    else add('rubber', [0.24, 1.52, 0.2], [x, 0, 0.24], cladding);
  }
  add('rubber', [1.5, 1.47, 0.18], [0, 0, 0.28], cladding);
  // Windscreen: a flat pane, as the real one was.
  const screen = (z: number, out: number): Vec3 => [0.95 - (z - 0.88) * 0.702 + out, 0, z];
  const [s0, s1] = [screen(0.92, 0.01), screen(1.41, 0.01)];
  poly(
    windows,
    [
      [s0[0], -0.66, s0[2]],
      [s0[0], 0.66, s0[2]],
      [s1[0], 0.59, s1[2]],
      [s1[0], -0.59, s1[2]],
    ],
    glass,
    centre,
  );
  if (close) {
    const w0 = screen(0.97, 0.018),
      w1 = screen(0.984, 0.018);
    poly(
      shiny,
      [
        [w0[0], -0.42, w0[2]],
        [w0[0], 0.22, w0[2]],
        [w1[0], 0.2, w1[2]],
        [w1[0], -0.42, w1[2]],
      ],
      trim,
      centre,
    );
  }
  // The near-vertical hatch glass.
  poly(
    windows,
    [
      [-1.695, -0.6, 0.95],
      [-1.695, 0.6, 0.95],
      [-1.63, 0.56, 1.41],
      [-1.63, -0.56, 1.41],
    ],
    glass,
    centre,
  );
  for (const side of [-1, 1]) {
    const y = side * (W + 0.005);
    const topY = side * (widthAt(1.4) + 0.005);
    // Two doors: a long door window and a rear quarter light behind a thick B-pillar.
    poly(
      windows,
      [
        [0.86, y, 0.92],
        [-0.33, y, 0.92],
        [-0.33, topY, 1.4],
        [screen(1.4, -0.04)[0], topY, 1.4],
      ],
      glass,
      centre,
    );
    poly(
      windows,
      [
        [-0.46, y, 0.92],
        [-1.58, y, 0.92],
        [-1.56, topY, 1.4],
        [-0.46, topY, 1.4],
      ],
      glass,
      centre,
    );
    // Continuous charcoal rocker and squared wheel-arch eyebrows.
    const surface = side * (W + 0.008);
    poly(
      plastic,
      [
        [-1.69, surface, 0.3],
        [1.69, surface, 0.3],
        [1.69, surface, 0.65],
        [-1.69, surface, 0.65],
      ],
      cladding,
      centre,
    );
    for (const axle of [-1.08, 1.08]) {
      const x0 = axle - 0.34,
        x1 = axle + 0.34;
      const lip = side * (W + 0.035);
      for (const [a, b, c, d] of [
        [
          [x0, 0.3],
          [x0 + 0.055, 0.3],
          [x0 + 0.055, 0.48],
          [x0, 0.45],
        ],
        [
          [x0, 0.45],
          [x0 + 0.055, 0.48],
          [x0 + 0.13, 0.55],
          [x0 + 0.11, 0.61],
        ],
        [
          [x0 + 0.11, 0.61],
          [x0 + 0.13, 0.55],
          [x1 - 0.13, 0.55],
          [x1 - 0.11, 0.61],
        ],
        [
          [x1 - 0.11, 0.61],
          [x1 - 0.13, 0.55],
          [x1 - 0.055, 0.48],
          [x1, 0.45],
        ],
        [
          [x1 - 0.055, 0.48],
          [x1 - 0.055, 0.3],
          [x1, 0.3],
          [x1, 0.45],
        ],
      ] as const)
        poly(
          plastic,
          [
            [a[0], lip, a[1]],
            [b[0], lip, b[1]],
            [c[0], lip, c[1]],
            [d[0], lip, d[1]],
          ],
          cladding,
          centre,
        );
    }
    for (const z of [0.37, 0.49, 0.61])
      poly(
        plastic,
        [
          [-1.68, side * (W + 0.009), z],
          [1.68, side * (W + 0.009), z],
          [1.68, side * (W + 0.009), z + 0.009],
          [-1.68, side * (W + 0.009), z + 0.009],
        ],
        trim,
        centre,
      );
    // Fine moulded shoulder crease.
    poly(
      plastic,
      [
        [-1.6, surface, 0.84],
        [0.92, surface, 0.84],
        [0.92, surface, 0.85],
        [-1.6, surface, 0.85],
      ],
      cladding,
      centre,
    );
    // Door shut line, handle and (close up) mirror.
    poly(
      shiny,
      [
        [-0.4, surface, 0.48],
        [-0.39, surface, 0.48],
        [-0.39, surface, 0.84],
        [-0.4, surface, 0.84],
      ],
      trim,
      centre,
    );
    poly(
      shiny,
      [
        [-0.31, surface, 0.8],
        [-0.19, surface, 0.8],
        [-0.19, surface, 0.83],
        [-0.31, surface, 0.83],
      ],
      trim,
      centre,
    );
    // Black glazing seals and a narrow painted roof lip.
    const sealBottom = side * (widthAt(0.92) + 0.009);
    const sealTop = side * (widthAt(1.4) + 0.009);
    poly(
      shiny,
      [
        [-1.58, sealBottom, 0.91],
        [0.86, sealBottom, 0.91],
        [0.86, sealBottom, 0.93],
        [-1.58, sealBottom, 0.93],
      ],
      trim,
      centre,
    );
    poly(
      shiny,
      [
        [-1.56, sealTop, 1.39],
        [0.56, sealTop, 1.39],
        [0.56, sealTop, 1.41],
        [-1.56, sealTop, 1.41],
      ],
      trim,
      centre,
    );
    poly(
      mesh,
      [
        [-1.62, sealTop, 1.43],
        [0.55, sealTop, 1.43],
        [0.55, sealTop, 1.46],
        [-1.62, sealTop, 1.46],
      ],
      body,
      centre,
    );
    if (close) add('rubber', [0.1, 0.12, 0.08], [0.86, side * (W + 0.06), 0.94], trim);
  }
  // The early nose is painted metal, with a small asymmetric group of dark slots.
  poly(
    shiny,
    [
      [1.697, -0.34, 0.57],
      [1.697, -0.02, 0.57],
      [1.697, -0.02, 0.78],
      [1.697, -0.34, 0.78],
    ],
    cladding,
    [0, 0, 0.68],
  );
  for (let i = 0; i < 5; i++) {
    const y0 = -0.32 + i * 0.055;
    poly(
      shiny,
      [
        [1.702, y0, 0.59],
        [1.702, y0 + 0.018, 0.59],
        [1.702, y0 + 0.038, 0.76],
        [1.702, y0 + 0.02, 0.76],
      ],
      trim,
      [0, 0, 0.68],
    );
  }
  poly(
    shiny,
    [
      [1.746, -0.15, 0.44],
      [1.746, 0.37, 0.44],
      [1.746, 0.37, 0.58],
      [1.746, -0.15, 0.58],
    ],
    trim,
    [0, 0, 0.5],
  );
  poly(
    shiny,
    [
      [1.748, -0.12, 0.46],
      [1.748, 0.34, 0.46],
      [1.748, 0.34, 0.56],
      [1.748, -0.12, 0.56],
    ],
    color(0xd0cec1),
    [0, 0, 0.5],
  );
  poly(
    shiny,
    [
      [-1.704, -0.26, 0.49],
      [-1.704, 0.26, 0.49],
      [-1.704, 0.26, 0.65],
      [-1.704, -0.26, 0.65],
    ],
    trim,
    centre,
  );
  poly(
    shiny,
    [
      [-1.708, -0.2, 0.52],
      [-1.708, 0.2, 0.52],
      [-1.708, 0.2, 0.61],
      [-1.708, -0.2, 0.61],
    ],
    color(0xd0cec1),
    centre,
  );
  poly(
    shiny,
    [
      [-1.705, -0.12, 0.75],
      [-1.705, 0.12, 0.75],
      [-1.705, 0.12, 0.78],
      [-1.705, -0.12, 0.78],
    ],
    trim,
    centre,
  );

  if (ultra) {
    // Fine seams: gutters, arch edges and glazing seals follow the existing shell.
    for (const side of [-1, 1]) {
      const y = side * (W + 0.013),
        roofY = side * (widthAt(1.45) + 0.007);
      poly(
        plastic,
        [
          [-1.6, roofY, 1.44],
          [0.55, roofY, 1.44],
          [0.55, roofY, 1.455],
          [-1.6, roofY, 1.455],
        ],
        cladding,
        centre,
      );
      for (const axle of [-1.08, 1.08]) {
        const lip = side * (W + 0.037);
        for (const [a, b] of [
          [-0.3, -0.22],
          [-0.22, 0.22],
          [0.22, 0.3],
        ] as const) {
          const z = (x: number): number => (Math.abs(x) > 0.25 ? 0.5 : 0.58);
          poly(
            plastic,
            [
              [axle + a, lip, z(a)],
              [axle + b, lip, z(b)],
              [axle + b, lip, z(b) + 0.012],
              [axle + a, lip, z(a) + 0.012],
            ],
            color(0x85898a),
            centre,
          );
        }
      }
      // The glass is flat, framed by thin vertical rubber gaskets.
      for (const x of [-0.46, -0.33])
        poly(
          plastic,
          [
            [x, y, 0.92],
            [x + 0.012, y, 0.92],
            [x + 0.012, side * (widthAt(1.4) + 0.01), 1.4],
            [x, side * (widthAt(1.4) + 0.01), 1.4],
          ],
          trim,
          centre,
        );
      // Mirror stalk and a slim reflective rear face.
      add('rubber', [0.045, 0.1, 0.035], [0.88, side * 0.77, 0.94], trim);
      add('metal', [0.008, 0.08, 0.055], [0.805, side * 0.79, 0.953], color(0x799095));
    }
    // Raised seal around the windscreen, following its flat sloping plane.
    for (const sign of [-1, 1]) {
      const a = screen(0.92, 0.018),
        c = screen(1.41, 0.018);
      poly(
        plastic,
        [
          [a[0], sign * 0.66, a[2]],
          [a[0], sign * 0.64, a[2]],
          [c[0], sign * 0.57, c[2]],
          [c[0], sign * 0.59, c[2]],
        ],
        trim,
        centre,
      );
    }
    for (const z of [0.92, 1.4]) {
      const a = screen(z, 0.018),
        c = screen(z + 0.012, 0.018),
        w = z < 1 ? 0.66 : 0.59;
      poly(
        plastic,
        [
          [a[0], -w, a[2]],
          [a[0], w, a[2]],
          [c[0], w, c[2]],
          [c[0], -w, c[2]],
        ],
        trim,
        centre,
      );
    }
    // Slim bevels along the inset vent slots and the plate surround.
    for (let i = 0; i < 5; i++) {
      const y = -0.32 + i * 0.055;
      poly(
        shiny,
        [
          [1.704, y - 0.007, 0.59],
          [1.704, y, 0.59],
          [1.704, y + 0.02, 0.76],
          [1.704, y + 0.013, 0.76],
        ],
        color(0x9a9c98),
        centre,
      );
    }
    for (const side of [-1, 1]) {
      const y = side * 0.6;
      poly(
        shiny,
        [
          [1.716, y - 0.115, 0.77],
          [1.716, y + 0.115, 0.77],
          [1.716, y + 0.115, 0.782],
          [1.716, y - 0.115, 0.782],
        ],
        color(0xa6aaa6),
        centre,
      );
    }
    // Two small hatch hinges and the grip below the rear window.
    for (const y of [-0.42, 0.42])
      add('metal', [0.035, 0.075, 0.025], [-1.64, y, 1.44], color(0x929996));
    add('rubber', [0.025, 0.18, 0.03], [-1.71, 0, 0.745], trim);
    // A black blade on a slender single wiper arm.
    const w0 = screen(0.965, 0.024),
      w1 = screen(1.012, 0.024);
    poly(
      plastic,
      [
        [w0[0], -0.42, w0[2]],
        [w0[0], -0.39, w0[2]],
        [w1[0], 0.13, w1[2]],
        [w1[0], 0.1, w1[2]],
      ],
      trim,
      centre,
    );
  }
  const faceLamp = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    p: Paint,
    direction: number,
  ): void => {
    poly(
      glow,
      [
        [x, y - w / 2, z - h / 2],
        [x, y + w / 2, z - h / 2],
        [x, y + w / 2, z + h / 2],
        [x, y - w / 2, z + h / 2],
      ],
      p,
      [x - direction, 0, z],
    );
  };
  for (const side of [-1, 1]) {
    const indicator = lamp(
      0xffa32d,
      0.3,
      side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight,
    );
    // Thin dark surrounds against the body-colour front and tall rear clusters.
    add('rubber', [0.012, 0.23, 0.2], [1.698, side * 0.6, 0.58], trim);
    if (close) add('rubber', [0.012, 0.19, 0.3], [-1.698, side * 0.6, 0.52], trim);
    // Square headlamps at the corners, indicators under them; tall rear clusters.
    faceLamp(1.715, side * 0.6, 0.68, 0.2, 0.17, lamp(0xe2f2ff, 2.8, CarLamp.head), 1);
    faceLamp(1.715, side * 0.6, 0.5, 0.2, 0.06, indicator, 1);
    faceLamp(-1.71, side * 0.6, 0.76, 0.16, 0.12, lamp(0xff1830, 2.3, CarLamp.tail), -1);
    faceLamp(-1.71, side * 0.6, 0.64, 0.16, 0.08, indicator, -1);
    faceLamp(-1.71, side * 0.6, 0.55, 0.16, 0.06, lamp(0xdfe8ff, 0.35, CarLamp.reverse), -1);
    for (const x of [-1.08, 1.08]) {
      const n = detail === 'ultra' ? 12 : close ? 10 : 8;
      const wheel = new MeshData();
      const circle = (r: number, yy: number): Vec3[] =>
        Array.from({ length: n }, (_, i) => {
          const a = (2 * Math.PI * i) / n;
          return [x + r * Math.cos(a), yy, 0.27 + r * Math.sin(a)];
        });
      const outer = circle(0.27, side * 0.74),
        inner = circle(0.27, side * 0.6);
      poly(wheel, outer, tyre, [x, 0, 0.27]);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const a = outer[i],
          c = inner[i],
          d = inner[j],
          e = outer[j];
        if (close && a && c && d && e && (a[2] + e[2]) / 2 < 0.3)
          poly(wheel, [a, c, d, e], tyre, [x, 0, 0.27]);
      }
      poly(shiny, circle(0.165, side * 0.756), steel, [x, 0, 0.27]);
      poly(wheel, circle(0.052, side * 0.76), trim, [x, 0, 0.27]);
      if (ultra) {
        const segments = 16;
        const point = (r: number, a: number, y: number): Vec3 => [
          x + r * Math.cos(a),
          side * y,
          0.27 + r * Math.sin(a),
        ];
        const ring = (
          target: MeshData,
          r0: number,
          y0: number,
          r1: number,
          y1: number,
          p: Paint,
        ): void => {
          for (let i = 0; i < segments; i++) {
            const a = (i * 2 * Math.PI) / segments,
              c = ((i + 1) * 2 * Math.PI) / segments;
            poly(
              target,
              [point(r0, a, y0), point(r0, c, y0), point(r1, c, y1), point(r1, a, y1)],
              p,
              [x, 0, 0.27],
            );
          }
        };
        // Rounded shoulder and dished, rolled steel rim.
        ring(wheel, 0.27, 0.739, 0.238, 0.756, tyre);
        ring(wheel, 0.238, 0.756, 0.174, 0.763, tyre);
        ring(shiny, 0.174, 0.765, 0.15, 0.769, steel);
        ring(shiny, 0.15, 0.769, 0.065, 0.76, color(0xb7bbb8));
        // Six recessed openings with a bevel on the stamped edge.
        for (let hole = 0; hole < 6; hole++) {
          const angle = (hole * Math.PI) / 3;
          const cx = x + 0.113 * Math.cos(angle),
            cz = 0.27 + 0.113 * Math.sin(angle);
          const holePoint = (radius: number, a: number, y: number): Vec3 => [
            cx + radius * Math.cos(a),
            side * y,
            cz + radius * Math.sin(a),
          ];
          const cut = Array.from({ length: 6 }, (_, i) =>
            holePoint(0.019, (i * Math.PI) / 3, 0.772),
          );
          poly(wheel, cut, trim, [x, 0, 0.27]);
          for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3,
              c = ((i + 1) * Math.PI) / 3;
            poly(
              shiny,
              [
                holePoint(0.024, a, 0.773),
                holePoint(0.024, c, 0.773),
                holePoint(0.019, c, 0.772),
                holePoint(0.019, a, 0.772),
              ],
              steel,
              [x, 0, 0.27],
            );
          }
        }
        // Raised centre cap and four tiny lug bolts.
        poly(shiny, circle(0.04, side * 0.777), color(0x929996), [x, 0, 0.27]);
        for (let bolt = 0; bolt < 4; bolt++) {
          const a = (bolt * Math.PI) / 2;
          const bx = x + 0.055 * Math.cos(a),
            bz = 0.27 + 0.055 * Math.sin(a);
          poly(
            shiny,
            Array.from({ length: 5 }, (_, i): Vec3 => [
              bx + 0.006 * Math.cos((i * 2 * Math.PI) / 5),
              side * 0.778,
              bz + 0.006 * Math.sin((i * 2 * Math.PI) / 5),
            ]),
            steel,
            [x, 0, 0.27],
          );
        }
      }
      b.add('rubber', wheel);
    }
  }
  b.add('paint', mesh)
    .add('glass', windows)
    .add('metal', shiny)
    .add('rubber', plastic)
    .add('glow', glow);
  return b.build();
}

/** The distant silhouette keeps the tall roof and four lamp roles. */
function sferaCuboFar(body: Paint, low: boolean): AssetBuild {
  const b = new AssetBuilder();
  b.add('paint', box(3.38, 1.46, 0.48, body), place(0, 0, 0.42));
  const shell = new MeshData();
  const windows = new MeshData();
  const wheels = new MeshData();
  const lamps = new MeshData();
  const quad = (m: MeshData, a: Vec3, c: Vec3, d: Vec3, e: Vec3, p: Paint): void => {
    m.tri(a, c, d, p, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    m.tri(a, d, e, p, [
      [0, 0],
      [1, 1],
      [0, 1],
    ]);
  };
  for (const side of [-1, 1]) {
    const y = side * 0.69;
    // Reverse the winding on the right-hand side.
    const a: Vec3 = [-1.6, y, 0.88],
      c: Vec3 = [0.95, y, 0.88];
    const d: Vec3 = [0.55, y, 1.46],
      e: Vec3 = [-1.62, y, 1.46];
    if (side < 0) quad(shell, a, c, d, e, body);
    else quad(shell, e, d, c, a, body);
    const wy = side * 0.695;
    const wa: Vec3 = [-1.49, wy, 0.94],
      wc: Vec3 = [0.86, wy, 0.94];
    const wd: Vec3 = [0.53, wy, 1.39],
      we: Vec3 = [-1.39, wy, 1.39];
    if (side < 0) quad(windows, wa, wc, wd, we, glass);
    else quad(windows, we, wd, wc, wa, glass);
    for (const x of [-1.08, 1.08]) {
      const p: Vec3 = [x - 0.27, side * 0.755, 0],
        q: Vec3 = [x + 0.27, side * 0.755, 0],
        r: Vec3 = [x, side * 0.755, 0.54];
      if (side < 0)
        wheels.tri(p, q, r, tyre, [
          [0, 0],
          [1, 0],
          [0.5, 1],
        ]);
      else
        wheels.tri(r, q, p, tyre, [
          [0, 0],
          [1, 0],
          [0.5, 1],
        ]);
    }
    const ind = lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight);
    const y0 = side * 0.57;
    // Each coloured triangle is visible from its respective end.
    lamps.tri(
      [1.7, y0 - 0.1, 0.64],
      [1.7, y0 + 0.1, 0.64],
      [1.7, y0, 0.82],
      lamp(0xe2f2ff, 2.8, CarLamp.head),
      [
        [0, 0],
        [1, 0],
        [0.5, 1],
      ],
    );
    lamps.tri(
      [-1.7, y0 + 0.1, 0.64],
      [-1.7, y0 - 0.1, 0.64],
      [-1.7, y0, 0.82],
      lamp(0xff1830, 2.3, CarLamp.tail),
      [
        [0, 0],
        [1, 0],
        [0.5, 1],
      ],
    );
    lamps.tri([1.701, y0 - 0.04, 0.61], [1.701, y0 + 0.04, 0.61], [1.701, y0, 0.67], ind, [
      [0, 0],
      [1, 0],
      [0.5, 1],
    ]);
  }
  quad(
    shell,
    [-1.62, -0.69, 1.46],
    [0.55, -0.69, 1.46],
    [0.55, 0.69, 1.46],
    [-1.62, 0.69, 1.46],
    body,
  );
  quad(
    windows,
    [0.95, -0.69, 0.88],
    [0.95, 0.69, 0.88],
    [0.55, 0.69, 1.46],
    [0.55, -0.69, 1.46],
    glass,
  );
  quad(
    windows,
    [-1.6, 0.69, 0.88],
    [-1.6, -0.69, 0.88],
    [-1.62, -0.69, 1.46],
    [-1.62, 0.69, 1.46],
    glass,
  );
  if (low) {
    // Bumpers help the front and back read at middle distance.
    b.add('rubber', box(0.1, 1.5, 0.1, trim), place(1.72, 0, 0.35));
  }
  return b
    .add('paint', shell)
    .add('glass', windows)
    .add('rubber', wheels)
    .add('glow', lamps)
    .build();
}
