import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild, MaterialName } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import type { Vec2 } from '../kit/polygon.ts';
import { box } from '../kit/shapes.ts';
import { light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import type { CarDetail } from './car.ts';
import { solidTube } from './vehicle-tube.ts';

const paint = (hex: number): Paint => ({ color: srgb(hex) });
const ivory = paint(0x9ca9a2);
const dark = paint(0x202c30);
const glass = paint(0x224653);
const blue = paint(0x285e83);
const metal = paint(0x788b8b);
const rubber = paint(0x171b1c);

/** Retrofitted high-roof ambulance, facing +X with its wheels on the road. */
export function ambulance(detail: CarDetail | 'ultra', seed = 1): AssetBuild {
  if (detail === 'ultra') return ambulanceUltra(seed);
  const shade = new Random(seed).range(0.9, 1.1);
  const lemon: Paint = { color: scale(srgb(0xc3bb35), shade) };
  const teal: Paint = { color: scale(srgb(0x087b73), shade) };
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const lowest = detail === 'lowest';
  const parts: Record<'paint' | 'glass' | 'rubber' | 'metal' | 'glow', MeshData> = {
    paint: new MeshData(),
    glass: new MeshData(),
    rubber: new MeshData(),
    metal: new MeshData(),
    glow: new MeshData(),
  };
  const { paint: body, glass: glazing, rubber: tyres, metal: trim, glow } = parts;

  // A single closed side profile, with a steep windscreen and short bonnet.
  const profile: [number, number][] = lowest
    ? [
        [-2.8, 0.34],
        [2.8, 0.34],
        [2.8, 1.05],
        [1.2, 2.5],
        [-2.8, 2.5],
      ]
    : [
        [-2.8, 0.34],
        [2.65, 0.34],
        [2.8, 0.55],
        [2.76, 0.98],
        [1.9, 1.24],
        [1.25, 2.35],
        [0.85, 2.5],
        [-2.8, 2.5],
      ];
  const contour = profile.map(([x, z]) => new Vector2(x, z));
  for (const side of [-1, 1]) {
    for (const triangle of ShapeUtils.triangulateShape(contour, [])) {
      face(
        body,
        triangle.map((i): Vec3 => {
          const [x, z] = profile[i] ?? [0, 0];
          return [x, side, z];
        }),
        ivory,
        [0, 0, 1.2],
      );
    }
  }
  for (let i = 0; i < profile.length; i++) {
    const [x, z] = profile[i] ?? [0, 0];
    const [xx, zz] = profile[(i + 1) % profile.length] ?? [0, 0];
    face(
      body,
      [
        [x, -1, z],
        [xx, -1, zz],
        [xx, 1, zz],
        [x, 1, z],
      ],
      ivory,
      [0, 0, 1.2],
    );
  }

  const screen: Vec3[] = lowest
    ? [
        [1.31, -0.85, 2.42],
        [1.31, 0.85, 2.42],
        [2.55, 0.85, 1.3],
        [2.55, -0.85, 1.3],
      ]
    : [
        [1.27, -0.85, 2.34],
        [1.27, 0.85, 2.34],
        [1.87, 0.85, 1.31],
        [1.87, -0.85, 1.31],
      ];
  face(glazing, screen, glass, [0, 0, 1]);
  for (const side of [-1, 1]) {
    const y = side * 1.008;
    face(
      glazing,
      [
        [0.38, y, 1.36],
        [1.72, y, 1.36],
        [1.17, y, 2.29],
        [0.38, y, 2.29],
      ],
      glass,
      [0, 0, 1],
    );
    face(
      body,
      [
        [-2.8, y, 0.78],
        [0.35, y, 0.78],
        [0.35, y, 1.28],
        [-2.8, y, 1.28],
      ],
      lemon,
      [0, 0, 1],
    );
    if (!lowest) {
      const count = near ? 4 : 1;
      for (let i = 0; i < count; i++) {
        const x = -2.7 + i * (2.7 / count);
        face(
          body,
          [
            [x, y + side * 0.002, 0.79],
            [x + 0.27, y + side * 0.002, 0.79],
            [x + 0.57, y + side * 0.002, 1.27],
            [x + 0.3, y + side * 0.002, 1.27],
          ],
          teal,
          [0, 0, 1],
        );
      }
      if (near)
        face(
          body,
          [
            [0.35, y, 0.95],
            [2.4, y, 0.95],
            [2.4, y, 1.12],
            [0.35, y, 1.12],
          ],
          blue,
          [0, 0, 1],
        );
    }
    for (const x of [-1.75, 1.75]) {
      wheel(tyres, x, side, detail);
      if (near) arch(trim, x, side);
    }
    if (near) {
      // Side window, door cross, seam and mirror are planes, not six-sided boxes.
      face(
        glazing,
        [
          [-2.22, y, 1.47],
          [-1.12, y, 1.47],
          [-1.12, y, 2.18],
          [-2.22, y, 2.18],
        ],
        glass,
        [0, 0, 1],
      );
      sideCross(body, -0.55, y, 1.72, teal);
      face(
        trim,
        [
          [-1.05, y + side * 0.003, 1.38],
          [-1.01, y + side * 0.003, 1.38],
          [-1.01, y + side * 0.003, 2.38],
          [-1.05, y + side * 0.003, 2.38],
        ],
        dark,
        [0, 0, 1],
      );
      face(
        trim,
        [
          [0.9, side * 1.025, 1.36],
          [1.22, side * 1.025, 1.36],
          [1.22, side * 1.025, 1.52],
          [0.9, side * 1.025, 1.52],
        ],
        dark,
        [0, 0, 1],
      );
      if (high) {
        face(
          trim,
          [
            [-0.98, y, 1.37],
            [-0.2, y, 1.37],
            [-0.2, y, 1.42],
            [-0.98, y, 1.42],
          ],
          metal,
          [0, 0, 1],
        );
        face(
          glow,
          [
            [0.02, side * 1.01, 2.33],
            [0.5, side * 1.01, 2.33],
            [0.5, side * 1.01, 2.45],
            [0.02, side * 1.01, 2.45],
          ],
          { color: light(0x268cff, 1.8) },
          [0, 0, 1],
        );
      }
    }
  }

  // Roof medical cross and a blue lightbar, both readable from the game camera.
  face(
    body,
    [
      [-1.95, -0.22, 2.505],
      [-0.55, -0.22, 2.505],
      [-0.55, 0.22, 2.505],
      [-1.95, 0.22, 2.505],
    ],
    teal,
    [0, 0, 1],
  );
  face(
    body,
    [
      [-1.47, -0.7, 2.506],
      [-1.03, -0.7, 2.506],
      [-1.03, 0.7, 2.506],
      [-1.47, 0.7, 2.506],
    ],
    teal,
    [0, 0, 1],
  );
  face(
    glow,
    [
      [0.28, -0.76, near ? 2.64 : 2.52],
      [0.62, -0.76, near ? 2.64 : 2.52],
      [0.62, 0.76, near ? 2.64 : 2.52],
      [0.28, 0.76, near ? 2.64 : 2.52],
    ],
    { color: light(0x278fff, 2.5) },
    [0, 0, 1],
  );
  if (near) {
    // Blue-white lightbar fascia and a low filter cassette on the roof.
    face(
      glow,
      [
        [0.63, -0.75, 2.51],
        [0.63, 0.75, 2.51],
        [0.63, 0.75, 2.64],
        [0.63, -0.75, 2.64],
      ],
      { color: light(0x55baff, 2.3) },
      [0, 0, 1],
    );
    face(
      glow,
      [
        [0.635, -0.12, 2.51],
        [0.635, 0.12, 2.51],
        [0.635, 0.12, 2.64],
        [0.635, -0.12, 2.64],
      ],
      { color: light(0xc3e7ff, 2.2) },
      [0, 0, 1],
    );
    face(
      trim,
      [
        [-2.62, -0.42, 2.515],
        [-2.02, -0.42, 2.515],
        [-2.02, 0.42, 2.515],
        [-2.62, 0.42, 2.515],
      ],
      dark,
      [0, 0, 1],
    );
    face(
      trim,
      [
        [-2.55, -0.34, 2.52],
        [-2.09, -0.34, 2.52],
        [-2.09, 0.34, 2.52],
        [-2.55, 0.34, 2.52],
      ],
      metal,
      [0, 0, 1],
    );
    for (let i = 0; i < (high ? 5 : 2); i++) {
      const x = -2.5 + i * 0.08;
      face(
        trim,
        [
          [x, -0.3, 2.525],
          [x + 0.025, -0.3, 2.525],
          [x + 0.025, 0.3, 2.525],
          [x, 0.3, 2.525],
        ],
        dark,
        [0, 0, 1],
      );
    }
    if (high) {
      for (const side of [-1, 1]) {
        face(
          trim,
          [
            [-2.62, side * 0.42, 2.5],
            [-2.02, side * 0.42, 2.5],
            [-2.02, side * 0.42, 2.57],
            [-2.62, side * 0.42, 2.57],
          ],
          dark,
          [0, 0, 1],
        );
        face(
          glow,
          [
            [0.28, side * 0.76, 2.5],
            [0.62, side * 0.76, 2.5],
            [0.62, side * 0.76, 2.64],
            [0.28, side * 0.76, 2.64],
          ],
          { color: light(0x278fff, 2.0) },
          [0, 0, 1],
        );
        face(
          trim,
          [
            [1.94, side * 0.52, 1.241],
            [2.46, side * 0.52, 1.151],
            [2.46, side * 0.57, 1.151],
            [1.94, side * 0.57, 1.241],
          ],
          metal,
          [0, 0, 1],
        );
      }
    }
    // Grille, plate, bumper and rear doors, all surface details.
    face(
      trim,
      [
        [2.805, -0.52, 0.67],
        [2.805, 0.52, 0.67],
        [2.805, 0.52, 0.86],
        [2.805, -0.52, 0.86],
      ],
      dark,
      [0, 0, 1],
    );
    face(
      trim,
      [
        [2.81, -0.45, 0.73],
        [2.81, 0.45, 0.73],
        [2.81, 0.45, 0.77],
        [2.81, -0.45, 0.77],
      ],
      metal,
      [0, 0, 1],
    );
    face(
      trim,
      [
        [2.81, -0.9, 0.43],
        [2.81, 0.9, 0.43],
        [2.81, 0.9, 0.52],
        [2.81, -0.9, 0.52],
      ],
      metal,
      [0, 0, 1],
    );
    face(
      trim,
      [
        [2.815, -0.22, 0.45],
        [2.815, 0.22, 0.45],
        [2.815, 0.22, 0.53],
        [2.815, -0.22, 0.53],
      ],
      ivory,
      [0, 0, 1],
    );
    for (const side of [-1, 1]) {
      face(
        glazing,
        [
          [-2.81, side * 0.17, 1.77],
          [-2.81, side * 0.68, 1.77],
          [-2.81, side * 0.68, 2.2],
          [-2.81, side * 0.17, 2.2],
        ],
        glass,
        [0, 0, 1],
      );
      face(
        glow,
        [
          [-2.81, side * 0.38, 2.28],
          [-2.81, side * 0.7, 2.28],
          [-2.81, side * 0.7, 2.35],
          [-2.81, side * 0.38, 2.35],
        ],
        { color: light(0xbde9ff, 1) },
        [0, 0, 1],
      );
    }
    face(
      trim,
      [
        [-2.812, -0.025, 1.05],
        [-2.812, 0.025, 1.05],
        [-2.812, 0.025, 2.3],
        [-2.812, -0.025, 2.3],
      ],
      dark,
      [0, 0, 1],
    );
    face(
      body,
      [
        [-2.814, -0.69, 1.39],
        [-2.814, -0.22, 1.39],
        [-2.814, -0.22, 1.55],
        [-2.814, -0.69, 1.55],
      ],
      teal,
      [0, 0, 1],
    );
    face(
      body,
      [
        [-2.815, -0.535, 1.23],
        [-2.815, -0.375, 1.23],
        [-2.815, -0.375, 1.71],
        [-2.815, -0.535, 1.71],
      ],
      teal,
      [0, 0, 1],
    );
    if (high) {
      for (const side of [-1, 1]) {
        face(
          trim,
          [
            [1.853, side * 0.12, 1.36],
            [1.818, side * 0.73, 1.42],
            [1.806, side * 0.73, 1.44],
            [1.841, side * 0.12, 1.38],
          ],
          dark,
          [0, 0, 1],
        );
      }
    }
  }

  // One lamp bar at a distance; separate lenses when close.
  for (const facing of [-1, 1]) {
    const color: Paint = { color: light(facing > 0 ? 0xdcecff : 0xe52e22, 1.5) };
    const x = facing * 2.805;
    if (near) {
      for (const side of [-1, 1]) {
        face(
          glow,
          [
            [x, side * 0.52, 0.86],
            [x, side * 0.87, 0.86],
            [x, side * 0.87, 1.02],
            [x, side * 0.52, 1.02],
          ],
          color,
          [0, 0, 1],
        );
      }
    } else {
      face(
        glow,
        [
          [x, -0.85, 0.86],
          [x, 0.85, 0.86],
          [x, 0.85, 1.02],
          [x, -0.85, 1.02],
        ],
        color,
        [0, 0, 1],
      );
    }
  }

  const b = new AssetBuilder();
  for (const [material, mesh] of Object.entries(parts) as [MaterialName, MeshData][]) {
    if (mesh.vertexCount > 0) b.add(material, mesh);
  }
  return b.build();
}

const tyre = paint(0x101215);
const chrome = paint(0xc3d2d0);
const plate = paint(0xc5d5d4);
const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});

/** Close-up model: rolled body edges, recessed glazing and open wheel wells. */
function ambulanceUltra(seed: number): AssetBuild {
  const shade = new Random(seed).range(0.9, 1.1);
  const lemon: Paint = { color: scale(srgb(0xc3bb35), shade) };
  const teal: Paint = { color: scale(srgb(0x087b73), shade) };
  const b = new AssetBuilder();
  const shell = new MeshData();
  const panes = new MeshData();
  const black = new MeshData();
  const bright = new MeshData();
  const glow = new MeshData();
  const sides = [-1, 1] as const;
  const W = 1;
  const R = 0.13;
  const K = 3;
  const addBox = (
    material: 'metal' | 'rubber' | 'glow',
    size: Vec3,
    [x, y, z]: Vec3,
    color: Paint,
    bevel = 0,
  ): void => {
    b.add(material, box(...size, color, bevel), place(x, y, z - size[2] / 2));
  };
  /** A flat quad on a plane of constant x, y or z: `at` maps (u, v) into it. */
  const rect = (
    mesh: MeshData,
    at: (u: number, v: number) => Vec3,
    [u0, u1, v0, v1]: readonly [number, number, number, number],
    color: Paint,
    centre: Vec3,
  ): void => {
    face(mesh, [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)], color, centre);
  };
  const front =
    (x: number) =>
    (y: number, z: number): Vec3 => [x, y, z];
  const flank =
    (y: number) =>
    (x: number, z: number): Vec3 => [x, y, z];

  // True silhouette from the rear sill over the high roof to the nose. Each
  // point becomes a cross-section whose side edges roll round with radius R.
  const outline: Vec2[] = [
    [-2.78, 0.4],
    [-2.78, 0.9],
    [-2.78, 1.32],
    ...Array.from({ length: 4 }, (_, i): Vec2 => {
      const a = Math.PI - (i * Math.PI) / 6;
      return [-2.62 + 0.16 * Math.cos(a), 2.34 + 0.16 * Math.sin(a)];
    }),
    [0.62, 2.5],
    [0.97, 2.485],
    [1.19, 2.43],
    [1.32, 2.33],
    [1.9, 1.36],
    [2.5, 1.2],
    [2.68, 1.17],
    [2.79, 1.12],
    [2.82, 1.06],
    [2.82, 0.9],
    [2.82, 0.4],
  ];
  const screen = outline.findIndex(([x]) => x === 1.32);
  const point = (i: number): Vec2 => outline[i] ?? [0, 0];
  const normal = (i: number): Vec2 => {
    const [ax, az] = point(i);
    const [cx, cz] = point(i + 1);
    const l = Math.hypot(cx - ax, cz - az);
    return [(az - cz) / l, (cx - ax) / l];
  };
  const frames = outline.map((p, i) => {
    const [ax, az] = normal(Math.max(0, i - 1));
    const [cx, cz] = normal(Math.min(outline.length - 2, i));
    const l = Math.hypot(ax + cx, az + cz);
    const n: Vec2 = [(ax + cx) / l, (az + cz) / l];
    return { p, n, off: R / (n[0] * cx + n[1] * cz) };
  });
  const rings = frames.map(({ p, n, off }): Vec3[] => {
    const at = (s: number, j: number): Vec3 => {
      const t = (j * Math.PI) / (2 * K);
      const k = off * (Math.sin(t) - 1);
      return [p[0] + n[0] * k, s * (W - R + R * Math.cos(t)), p[1] + n[1] * k];
    };
    const crown = n[1] > 0.7 ? 0.014 : 0;
    return [
      ...Array.from({ length: K + 1 }, (_, j) => at(-1, j)),
      [p[0] + n[0] * crown, 0, p[1] + n[1] * crown],
      ...Array.from({ length: K + 1 }, (_, j) => at(1, K - j)),
    ];
  });
  const sweepStart = shell.vertexCount;
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [];
    const c = rings[i + 1] ?? [];
    const [ax, az] = point(i);
    const [cx, cz] = point(i + 1);
    const [nx, nz] = normal(i);
    const z = (az + cz) / 2;
    // The lemon belt wraps round the tail, the blue cab stripe round the nose.
    const color =
      Math.abs(nx) > 0.99 && z > 0.9 && z < 1.32
        ? nx < 0
          ? lemon
          : z < 1.1
            ? blue
            : ivory
        : ivory;
    const centre: Vec3 = [(ax + cx) / 2 - nx * 0.4, 0, z - nz * 0.4];
    for (let j = 0; j + 1 < a.length; j++) {
      if (i === screen && (j === K || j === K + 1)) continue;
      const p = a[j];
      const q = a[j + 1];
      const r = c[j + 1];
      const t = c[j];
      if (p && q && r && t) face(shell, [p, q, r, t], color, centre);
    }
  }
  smooth(shell, sweepStart, shell.vertexCount);

  /** Glass set back behind a dark reveal and seal; side windows add a proud gasket. */
  const recess = (corners: Vec3[], n: Vec3, depth: number, gasket: boolean): Vec3[] => {
    const shift = (p: Vec3, d: number): Vec3 => [p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d];
    const mid = centroid(corners);
    const inside = shift(mid, -1);
    const back = corners.map((p) => shift(p, -depth));
    const seal = shrink(back, 0.03);
    const ring = (outer: Vec3[], inner: Vec3[], centre: (i: number) => Vec3): void => {
      for (let i = 0; i < outer.length; i++) {
        const j = (i + 1) % outer.length;
        const [a, c, d, e] = [outer[i], outer[j], inner[j], inner[i]];
        if (a && c && d && e) face(black, [a, c, d, e], rubber, centre(i));
      }
    };
    ring(corners, back, (i) => {
      const e = centroid([corners[i] ?? mid, corners[(i + 1) % corners.length] ?? mid]);
      return [2 * e[0] - mid[0], 2 * e[1] - mid[1], 2 * e[2] - mid[2]];
    });
    ring(back, seal, () => inside);
    if (gasket)
      ring(
        corners.map((p) => shift(p, 0.004)),
        shrink(corners, -0.025).map((p) => shift(p, 0.004)),
        () => inside,
      );
    const start = panes.vertexCount;
    const pane = seal.map((p) => shift(p, 0.002));
    face(panes, pane, glass, inside);
    bow(panes, start);
    return back;
  };

  // Windscreen: the roof cap and cowl stop at a dark reveal between rolled pillars.
  {
    const a = rings[screen] ?? [];
    const c = rings[screen + 1] ?? [];
    const [nx, nz] = normal(screen);
    const corners = [a[K], a[K + 2], c[K + 2], c[K]].filter((p) => p !== undefined);
    const [tl, tr, br, bl] = recess(corners, [nx, 0, nz], 0.04, false);
    const on = (u: number, t: number): Vec3 => {
      const lerp = (p: Vec3 = [0, 0, 0], q: Vec3 = [0, 0, 0], k: number): Vec3 => [
        p[0] + (q[0] - p[0]) * k,
        p[1] + (q[1] - p[1]) * k,
        p[2] + (q[2] - p[2]) * k,
      ];
      const p = lerp(lerp(bl, br, u), lerp(tl, tr, u), t);
      return [p[0] + nx * 0.008, p[1], p[2] + nz * 0.008];
    };
    for (const u of [0.16, 0.56])
      face(
        black,
        [on(u, 0.06), on(u + 0.27, 0.32), on(u + 0.27, 0.34), on(u, 0.08)],
        rubber,
        [0, 0, 1.2],
      );
  }

  // Planar flanks cut round the open wheel arches and the window holes.
  const sill = 0.4;
  const archR = 0.45;
  const archN = 10;
  const axles = [1.75, -1.75];
  const contour: Vec2[] = frames.map(({ p, n, off }) => [p[0] - n[0] * off, p[1] - n[1] * off]);
  for (const x of axles)
    for (let i = 0; i <= archN; i++) {
      const a = (i * Math.PI) / archN;
      contour.push([x + archR * Math.cos(a), sill + archR * Math.sin(a)]);
    }
  const windows: Vec2[][] = [
    [
      [0.48, 1.4],
      [1.62, 1.4],
      [1.16, 2.18],
      [0.48, 2.18],
      [0.42, 2.12],
      [0.42, 1.46],
    ],
    [
      [-2.16, 1.47],
      [-1.18, 1.47],
      [-1.12, 1.53],
      [-1.12, 2.12],
      [-1.18, 2.18],
      [-2.16, 2.18],
      [-2.22, 2.12],
      [-2.22, 1.53],
    ],
  ];
  const flat = [contour, ...windows].flat();
  const flankTris = ShapeUtils.triangulateShape(
    contour.map(([x, z]) => new Vector2(x, z)),
    windows.map((hole) => hole.map(([x, z]) => new Vector2(x, z))),
  );
  for (const side of sides) {
    const y = side * W;
    const decal = flank(side * (W + 0.003));
    const over = flank(side * (W + 0.006));
    for (const tri of flankTris)
      face(
        shell,
        tri.map((i): Vec3 => {
          const [x, z] = flat[i] ?? [0, 0];
          return [x, y, z];
        }),
        ivory,
        [0, 0, 1.2],
      );
    for (const hole of windows)
      recess(
        hole.map(([x, z]): Vec3 => [x, y, z]),
        [0, side, 0],
        0.035,
        true,
      );
    // Livery: lemon belt with raked teal blocks on the box, blue stripe on the cab.
    rect(shell, decal, [-2.65, 0.36, 0.9, 1.32], lemon, [0, 0, 1.2]);
    for (let i = 0; i < 4; i++) {
      const x = -2.6 + i * 0.75;
      face(
        shell,
        [over(x, 0.905), over(x + 0.3, 0.905), over(x + 0.55, 1.315), over(x + 0.25, 1.315)],
        teal,
        [0, 0, 1.2],
      );
    }
    rect(shell, decal, [0.36, 2.69, 0.9, 1.1], blue, [0, 0, 1.2]);
    sideCross(shell, -0.55, side * (W + 0.004), 1.75, teal);
    // Shut lines, sill shadow, door handles and the box's blue corner strobes.
    for (const x of [0.36, -1.03])
      rect(black, flank(side * (W + 0.008)), [x, x + 0.012, 0.44, 2.3], rubber, [0, 0, 1.2]);
    rect(black, decal, [-1.3, 1.3, sill, 0.47], rubber, [0, 0, 1.2]);
    addBox('rubber', [2.5, 0.03, 0.08], [0, side * (W + 0.012), 0.7], rubber);
    for (const x of [0.55, -0.88])
      addBox('metal', [0.15, 0.025, 0.03], [x, side * (W + 0.012), 1.25], chrome);
    for (const x of [0.04, -2.6])
      rect(glow, decal, [x, x + 0.42, 2.22, 2.31], { color: light(0x278fff, 2) }, [0, 0, 1.2]);
    rect(
      glow,
      decal,
      [2.32, 2.44, 0.8, 0.86],
      lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight),
      [0, 0, 1.2],
    );
    // Wheel wells: a dark liner, a moulded flare and a back wall behind the tyre.
    for (const x of axles) {
      const start = black.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = (i * Math.PI) / archN;
        const c = ((i + 1) * Math.PI) / archN;
        const m = (a + c) / 2;
        const p = (r: number, angle: number, yy: number): Vec3 => [
          x + r * Math.cos(angle),
          side * yy,
          sill + r * Math.sin(angle),
        ];
        face(
          black,
          [p(archR, a, W), p(archR, c, W), p(archR, c, 0.76), p(archR, a, 0.76)],
          rubber,
          [x + 2 * archR * Math.cos(m), 0, sill + 2 * archR * Math.sin(m)],
        );
        face(
          black,
          [
            p(archR, a, W),
            p(archR, c, W),
            p(archR + 0.06, c, W + 0.025),
            p(archR + 0.06, a, W + 0.025),
          ],
          rubber,
          [x, 0, sill],
        );
        face(
          black,
          [
            p(archR + 0.06, a, W + 0.025),
            p(archR + 0.06, c, W + 0.025),
            p(archR + 0.075, c, W),
            p(archR + 0.075, a, W),
          ],
          rubber,
          [x, 0, sill],
        );
      }
      smooth(black, start, black.vertexCount);
      rect(black, flank(side * 0.78), [x - 0.55, x + 0.55, sill - 0.02, 0.88], rubber, [x, 0, 0.6]);
      wheelUltra(black, bright, x, side);
    }
    // Mirror on a tubular arm, its glass facing back.
    b.add(
      'rubber',
      solidTube(
        [
          [1.66, side * 0.99, 1.47],
          [1.66, side * 1.12, 1.5],
          [1.6, side * 1.2, 1.57],
        ],
        0.016,
        rubber,
        5,
      ),
    );
    addBox('rubber', [0.07, 0.2, 0.3], [1.59, side * 1.22, 1.69], rubber, 0.02);
    face(
      panes,
      [
        [1.553, side * 1.135, 1.57],
        [1.553, side * 1.305, 1.57],
        [1.553, side * 1.305, 1.81],
        [1.553, side * 1.135, 1.81],
      ],
      glass,
      [1.7, side * 1.22, 1.69],
    );
  }
  // The flanks stop at the sill; close the underside.
  rect(black, (x, y) => [x, y, sill], [-2.78, 2.82, -W, W], rubber, [0, 0, 1.2]);

  // Nose: rubber bumper, plate, slatted grille, lamp units and a retrofit DRL strip.
  const face0 = front(2.823);
  const face1 = front(2.828);
  addBox('rubber', [0.18, 2, 0.22], [2.86, 0, 0.47], rubber, 0.04);
  rect(bright, front(2.952), [-0.25, 0.25, 0.42, 0.52], plate, [0, 0, 1.2]);
  for (let i = 0; i < 5; i++)
    rect(
      black,
      front(2.956),
      [-0.17 + i * 0.07, -0.13 + i * 0.07, 0.445, 0.495],
      rubber,
      [0, 0, 1.2],
    );
  rect(black, face0, [-0.44, 0.44, 0.615, 0.875], rubber, [0, 0, 1.2]);
  for (const z of [0.665, 0.725, 0.785])
    rect(bright, face1, [-0.3, 0.3, z, z + 0.02], chrome, [0, 0, 1.2]);
  for (const z of [0.615, 0.86])
    rect(bright, front(2.826), [-0.44, 0.44, z, z + 0.015], chrome, [0, 0, 1.2]);
  face(
    bright,
    [
      [2.834, 0, 0.7],
      [2.834, 0.045, 0.745],
      [2.834, 0, 0.79],
      [2.834, -0.045, 0.745],
    ],
    chrome,
    [0, 0, 1.2],
  );
  for (const side of sides) {
    const span = (a: number, c: number): [number, number] => (side > 0 ? [a, c] : [-c, -a]);
    rect(
      glow,
      face1,
      [...span(0.33, 0.41), 0.65, 0.83],
      { color: light(0x278fff, 2.2) },
      [0, 0, 1.2],
    );
    rect(black, face0, [...span(0.47, 0.84), 0.615, 0.875], rubber, [0, 0, 1.2]);
    const bezel = [0.49, 0.71].flatMap((y) => [0.64, 0.85].map((z): Vec3 => [2.826, side * y, z]));
    const [b0, b1, b2, b3] = bezel;
    if (b0 && b1 && b2 && b3) {
      const frame = [b0, b2, b3, b1];
      const inner = shrink(frame, 0.012);
      for (let i = 0; i < 4; i++) {
        const [a, c, d, e] = [frame[i], frame[(i + 1) % 4], inner[(i + 1) % 4], inner[i]];
        if (a && c && d && e) face(bright, [a, c, d, e], chrome, [0, 0, 1.2]);
      }
    }
    rect(
      glow,
      face1,
      [...span(0.5, 0.7), 0.65, 0.84],
      lamp(0xdcecff, 1.6, CarLamp.head),
      [0, 0, 1.2],
    );
    rect(
      glow,
      face1,
      [...span(0.73, 0.81), 0.65, 0.84],
      lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight),
      [0, 0, 1.2],
    );
    rect(glow, face0, [...span(0.5, 0.81), 0.592, 0.605], lamp(0xcfeaff, 1.2), [0, 0, 1.2]);
  }
  // Dark cowl vent at the foot of the windscreen.
  const bonnet = (x: number): number => 1.36 - ((x - 1.9) * 0.16) / 0.6 + 0.006;
  face(
    black,
    [
      [1.94, -0.8, bonnet(1.94)],
      [2.06, -0.8, bonnet(2.06)],
      [2.06, 0.8, bonnet(2.06)],
      [1.94, 0.8, bonnet(1.94)],
    ],
    rubber,
    [0, 0, 1.2],
  );

  // Tail: split rear doors on hinges, chevrons on the wrapped belt, lamp pillars and a step.
  const door = front(-2.784);
  const doorTop = front(-2.787);
  addBox('rubber', [0.16, 1.96, 0.2], [-2.83, 0, 0.48], rubber, 0.03);
  addBox('metal', [0.16, 0.9, 0.04], [-2.98, 0, 0.42], metal);
  for (let i = 0; i < 3; i++)
    rect(
      black,
      (x, y) => [x, y, 0.441],
      [-3.04 + i * 0.05, -3.02 + i * 0.05, -0.42, 0.42],
      rubber,
      [0, 0, 0],
    );
  rect(bright, front(-2.912), [-0.22, 0.22, 0.43, 0.53], plate, [0, 0, 1.2]);
  rect(black, door, [-0.008, 0.008, 0.6, 2.3], rubber, [0, 0, 1.2]);
  for (const z of [0.6, 2.3])
    rect(black, door, [-0.64, 0.64, z - 0.005, z + 0.005], rubber, [0, 0, 1.2]);
  for (const side of sides) {
    const span = (a: number, c: number): [number, number] => (side > 0 ? [a, c] : [-c, -a]);
    rect(black, door, [...span(0.636, 0.646), 0.6, 2.3], rubber, [0, 0, 1.2]);
    // Window: a dark gasket with the glass set into it.
    rect(black, door, [...span(0.16, 0.56), 1.74, 2.18], rubber, [0, 0, 1.2]);
    rect(panes, doorTop, [...span(0.185, 0.535), 1.765, 2.155], glass, [0, 0, 1.2]);
    for (let i = 0; i < 2; i++) {
      const y = 0.12 + i * 0.3;
      face(
        shell,
        [
          door(side * y, 0.905),
          door(side * (y + 0.15), 0.905),
          door(side * (y + 0.3), 1.315),
          door(side * (y + 0.15), 1.315),
        ],
        teal,
        [0, 0, 1.2],
      );
    }
    for (const z of [0.85, 2.05])
      addBox('metal', [0.04, 0.06, 0.12], [-2.8, side * 0.61, z], metal);
    addBox('metal', [0.03, 0.03, 0.15], [-2.8, side * 0.06, 1.45], chrome);
    // Lamp pillar: reverse, tail and indicator stacked in one housing.
    rect(black, door, [...span(0.66, 0.85), 0.62, 1.3], rubber, [0, 0, 1.2]);
    for (const [z0, z1, color] of [
      [0.65, 0.83, lamp(0xe8f2ff, 0.25, CarLamp.reverse)],
      [0.86, 1.1, lamp(0xff1f2a, 1.6, CarLamp.tail)],
      [1.13, 1.27, lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight)],
    ] as const)
      rect(glow, doorTop, [...span(0.68, 0.83), z0, z1], color, [0, 0, 1.2]);
    rect(glow, doorTop, [...span(0.2, 0.5), 2.24, 2.3], { color: light(0xbde9ff, 1) }, [0, 0, 1.2]);
    rect(
      glow,
      doorTop,
      [...span(0.66, 0.84), 2.2, 2.31],
      { color: light(0x278fff, 2) },
      [0, 0, 1.2],
    );
  }
  // Medical cross on the left door.
  rect(shell, doorTop, [-0.51, -0.21, 1.465, 1.575], teal, [0, 0, 1.2]);
  rect(shell, door, [-0.415, -0.305, 1.37, 1.67], teal, [0, 0, 1.2]);

  // Roof: crown-following medical cross, lightbar with wrapped blue ends, HVAC and filter.
  const roof = (x: number, y: number): Vec3 => [x, y, 2.504 + 0.014 * (1 - Math.abs(y) / (W - R))];
  for (const [x0, x1, y0] of [
    [-1.95, -0.55, 0.22],
    [-1.47, -1.03, 0.7],
  ] as const)
    for (const [a, c] of [
      [-y0, 0],
      [0, y0],
    ] as const)
      rect(shell, roof, [x0, x1, a, c], teal, [0, 0, 1.2]);
  addBox('rubber', [0.4, 1.6, 0.05], [0.45, 0, 2.53], rubber);
  for (const [y0, y1, color] of [
    [-0.8, -0.42, light(0x278fff, 2.5)],
    [-0.42, -0.13, light(0x55baff, 2.3)],
    [-0.13, 0.13, light(0xc3e7ff, 2.2)],
    [0.13, 0.42, light(0x55baff, 2.3)],
    [0.42, 0.8, light(0x278fff, 2.5)],
  ] as const)
    addBox('glow', [0.32, y1 - y0, 0.11], [0.45, (y0 + y1) / 2, 2.61], { color });
  for (const y of [-0.42, -0.13, 0.13, 0.42])
    addBox('rubber', [0.33, 0.02, 0.115], [0.45, y, 2.61], rubber);
  addBox('metal', [0.34, 1.62, 0.025], [0.45, 0, 2.6775], metal);
  addBox('rubber', [0.12, 0.2, 0.05], [0.4, 0, 2.715], rubber, 0.015);
  rect(panes, front(0.462), [-0.08, 0.08, 2.7, 2.73], glass, [0, 0, 2.7]);
  b.add(
    'rubber',
    solidTube(
      [
        [-0.3, 0.45, 2.5],
        [-0.32, 0.45, 2.8],
      ],
      0.008,
      rubber,
      4,
    ),
  );
  addBox('rubber', [0.62, 0.86, 0.12], [-2.32, 0, 2.565], dark, 0.03);
  addBox('metal', [0.5, 0.74, 0.015], [-2.32, 0, 2.6325], metal);
  const top = (x: number, y: number): Vec3 => [x, y, 2.642];
  for (let i = 0; i < 5; i++)
    rect(black, top, [-2.55 + i * 0.03, -2.535 + i * 0.03, -0.32, 0.32], rubber, [0, 0, 0]);
  const fan = (r: number, n: number, z: number): Vec3[] =>
    Array.from({ length: n }, (_, i): Vec3 => [
      -2.22 + r * Math.cos((i * 2 * Math.PI) / n),
      r * Math.sin((i * 2 * Math.PI) / n),
      z,
    ]);
  face(black, fan(0.15, 12, 2.643), rubber, [-2.22, 0, 0]);
  face(bright, fan(0.04, 6, 2.646), chrome, [-2.22, 0, 0]);
  rect(bright, (x, y) => [x, y, 2.645], [-2.36, -2.08, -0.008, 0.008], chrome, [0, 0, 0]);
  rect(bright, (x, y) => [x, y, 2.645], [-2.228, -2.212, -0.14, 0.14], chrome, [0, 0, 0]);

  b.add('paint', shell)
    .add('glass', panes)
    .add('rubber', black)
    .add('metal', bright)
    .add('glow', glow);
  return b.build();
}

/** Steel van wheel: tyre with sidewall, a dished rim with vent holes and a hub cap. */
function wheelUltra(black: MeshData, bright: MeshData, x: number, side: number): void {
  const n = 14;
  const y = side * 0.985;
  const z = 0.38;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  // The dish falls 3.5 cm from the rim lip to the hub cap.
  const dish = (r: number): number => y - side * (0.015 + ((0.235 - r) / 0.105) * 0.02);
  const centre: Vec3 = [x, 0, z];
  const start = black.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n;
    const c = ((i + 1) * 2 * Math.PI) / n;
    face(
      black,
      [p(0.38, a), p(0.38, c), p(0.38, c, side * 0.76), p(0.38, a, side * 0.76)],
      tyre,
      centre,
    );
  }
  smooth(black, start, black.vertexCount);
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n;
    const c = ((i + 1) * 2 * Math.PI) / n;
    face(black, [p(0.38, a), p(0.38, c), p(0.26, c), p(0.26, a)], tyre, centre);
    face(
      bright,
      [
        p(0.26, a, y + side * 0.004),
        p(0.26, c, y + side * 0.004),
        p(0.235, c, dish(0.235)),
        p(0.235, a, dish(0.235)),
      ],
      chrome,
      centre,
    );
    face(
      bright,
      [
        p(0.235, a, dish(0.235)),
        p(0.235, c, dish(0.235)),
        p(0.13, c, dish(0.13)),
        p(0.13, a, dish(0.13)),
      ],
      metal,
      centre,
    );
  }
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + 0.26;
    const q = (r: number, da: number): Vec3 => p(r, a + da, dish(r) + side * 0.003);
    face(black, [q(0.155, -0.18), q(0.215, -0.14), q(0.215, 0.14), q(0.155, 0.18)], rubber, centre);
  }
  face(
    bright,
    Array.from({ length: 8 }, (_, i) => p(0.13, (i * Math.PI) / 4, dish(0.13) + side * 0.008)),
    chrome,
    centre,
  );
  face(
    black,
    Array.from({ length: 6 }, (_, i) => p(0.045, (i * Math.PI) / 3, dish(0.13) + side * 0.014)),
    dark,
    centre,
  );
}

/** Average adjoining normals within a surface, keeping creases sharper than ~40 degrees. */
function smooth(mesh: MeshData, start: number, end: number): void {
  const groups = new Map<string, number[]>();
  const originals = mesh.normals.slice();
  for (let i = start; i < end; i++) {
    const key = [0, 1, 2].map((k) => Math.round((mesh.positions[i * 3 + k] ?? 0) * 1e5)).join(',');
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const n = (i: number): Vec3 => [
    originals[i * 3] ?? 0,
    originals[i * 3 + 1] ?? 0,
    originals[i * 3 + 2] ?? 0,
  ];
  for (const group of groups.values())
    for (const i of group) {
      const [nx, ny, nz] = n(i);
      let [x, y, z] = [0, 0, 0];
      for (const j of group) {
        const [ax, ay, az] = n(j);
        if (nx * ax + ny * ay + nz * az < 0.75) continue;
        x += ax;
        y += ay;
        z += az;
      }
      const l = Math.hypot(x, y, z);
      mesh.normals[i * 3] = x / l;
      mesh.normals[i * 3 + 1] = y / l;
      mesh.normals[i * 3 + 2] = z / l;
    }
}

/** Bow a pane's normals away from its centre, for gently curved glass. */
function bow(mesh: MeshData, start: number): void {
  const at = (i: number): Vec3 => [
    mesh.positions[i * 3] ?? 0,
    mesh.positions[i * 3 + 1] ?? 0,
    mesh.positions[i * 3 + 2] ?? 0,
  ];
  const mid = centroid(Array.from({ length: mesh.vertexCount - start }, (_, i) => at(start + i)));
  for (let i = start; i < mesh.vertexCount; i++) {
    const p = at(i);
    const v = [0, 1, 2].map((k) => {
      const nk = mesh.normals[i * 3 + k] ?? 0;
      return nk + 0.06 * ((p[k] ?? 0) - (mid[k] ?? 0));
    });
    const l = Math.hypot(...v);
    for (let k = 0; k < 3; k++) mesh.normals[i * 3 + k] = (v[k] ?? 0) / l;
  }
}

function centroid(points: readonly Vec3[]): Vec3 {
  const s = points.reduce<Vec3>((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
  return [s[0] / points.length, s[1] / points.length, s[2] / points.length];
}

/** Move a convex polygon's corners in along their bisectors, so each edge moves by d. */
function shrink(points: readonly Vec3[], d: number): Vec3[] {
  const unit = (v: Vec3): Vec3 => {
    const l = Math.hypot(...v);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  return points.map((p, i) => {
    const a = points[(i + points.length - 1) % points.length] ?? p;
    const c = points[(i + 1) % points.length] ?? p;
    const e1 = unit([a[0] - p[0], a[1] - p[1], a[2] - p[2]]);
    const e2 = unit([c[0] - p[0], c[1] - p[1], c[2] - p[2]]);
    const m = unit([e1[0] + e2[0], e1[1] + e2[1], e1[2] + e2[2]]);
    const sin = Math.hypot(
      e1[1] * m[2] - e1[2] * m[1],
      e1[2] * m[0] - e1[0] * m[2],
      e1[0] * m[1] - e1[1] * m[0],
    );
    return [p[0] + (m[0] * d) / sin, p[1] + (m[1] * d) / sin, p[2] + (m[2] * d) / sin];
  });
}

function sideCross(mesh: MeshData, x: number, y: number, z: number, color: Paint): void {
  face(
    mesh,
    [
      [x - 0.26, y, z - 0.09],
      [x + 0.26, y, z - 0.09],
      [x + 0.26, y, z + 0.09],
      [x - 0.26, y, z + 0.09],
    ],
    color,
    [0, 0, 1],
  );
  const yy = y + Math.sign(y) * 0.002;
  face(
    mesh,
    [
      [x - 0.09, yy, z - 0.26],
      [x + 0.09, yy, z - 0.26],
      [x + 0.09, yy, z + 0.26],
      [x - 0.09, yy, z + 0.26],
    ],
    color,
    [0, 0, 1],
  );
}

/** Flat-sided wheels: add a tread and spokes only where the camera can see them. */
function wheel(mesh: MeshData, x: number, side: number, detail: CarDetail): void {
  const y = side * 1.025;
  const n = detail === 'high' ? 12 : detail === 'standard' ? 8 : detail === 'low' ? 5 : 3;
  const ring: Vec3[] =
    detail === 'lowest'
      ? [
          [x - 0.32, y, 0],
          [x + 0.32, y, 0],
          [x, y, 0.65],
        ]
      : Array.from({ length: n }, (_, i): Vec3 => {
          const a = (i * Math.PI * 2) / n - Math.PI / 2;
          return [x + Math.cos(a) * 0.38, y, 0.38 + Math.sin(a) * 0.38];
        });
  face(mesh, ring, rubber, [x, 0, 0.38]);
  if (detail === 'high' || detail === 'standard') {
    const inner = ring.map(([px, , pz]): Vec3 => [
      x + (px - x) * 0.52,
      y + side * 0.003,
      0.38 + (pz - 0.38) * 0.52,
    ]);
    face(mesh, inner, metal, [x, 0, 0.38]);
    if (detail === 'high') {
      for (let i = 0; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if (a !== undefined && b !== undefined)
          face(mesh, [a, b, [b[0], side * 0.92, b[2]], [a[0], side * 0.92, a[2]]], rubber, [
            x,
            0,
            0.38,
          ]);
      }
      const hub = ring.map(([px, , pz]): Vec3 => [
        x + (px - x) * 0.2,
        y + side * 0.006,
        0.38 + (pz - 0.38) * 0.2,
      ]);
      face(mesh, hub, dark, [x, 0, 0.38]);
      for (let i = 0; i < 5; i++) {
        const a = (i * Math.PI * 2) / 5;
        const p = (r: number, angle: number): Vec3 => [
          x + r * Math.cos(angle),
          y + side * 0.008,
          0.38 + r * Math.sin(angle),
        ];
        face(
          mesh,
          [p(0.06, a - 0.3), p(0.18, a - 0.12), p(0.18, a + 0.12), p(0.06, a + 0.3)],
          dark,
          [x, 0, 0.38],
        );
      }
    }
  }
}

/** Slim fender moulding, visible without hidden wheel-arch geometry. */
function arch(mesh: MeshData, x: number, side: number): void {
  const y = side * 1.012;
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 6;
    const b = ((i + 1) * Math.PI) / 6;
    const p = (angle: number, r: number): Vec3 => [
      x + Math.cos(angle) * r,
      y,
      0.38 + Math.sin(angle) * r,
    ];
    face(mesh, [p(a, 0.42), p(b, 0.42), p(b, 0.49), p(a, 0.49)], dark, [x, 0, 0.38]);
  }
}

/** A convex polygon facing away from the vehicle centre. */
function face(mesh: MeshData, points: readonly Vec3[], color: Paint, centre: Vec3): void {
  const a = points[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < points.length; i++) {
    let b = points[i];
    let c = points[i + 1];
    if (b === undefined || c === undefined) continue;
    const n = faceNormal(a, b, c);
    const mid: Vec3 = [
      (a[0] + b[0] + c[0]) / 3 - centre[0],
      (a[1] + b[1] + c[1]) / 3 - centre[1],
      (a[2] + b[2] + c[2]) / 3 - centre[2],
    ];
    if (n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] < 0) [b, c] = [c, b];
    mesh.tri(a, b, c, color, [
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
  }
}
