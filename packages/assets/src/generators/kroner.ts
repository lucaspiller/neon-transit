import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import type { CarDetail } from './car.ts';

const color = (hex: number): Paint => ({ color: srgb(hex) });
const dark = color(0x171b20);
const tyre = color(0x101215);
const silver = color(0x9caeb2);
const brightSilver = color(0xe4f1ef);
const hub = color(0x536970);
const slat = color(0x4a5058);
const glass = color(0x416575);
const red = color(0x761729);
const pale = color(0xc5d5d4);
const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});

/** Period executive-saloon finishes, muted for a Baltic street. Seed 1 is burgundy. */
const KRONER_COLOURS = [
  0x833047, // burgundy
  0x1f2a44, // midnight blue
  0x3a3d42, // anthracite
  0x8a9a8c, // silver-green metallic
  0xb9a682, // champagne
  0x15161a, // black
  0xd8d0b8, // ivory
  0x1f4f57, // petrol
  0x6e7277, // smoke grey
  0x2c4a36, // forest green
] as const;

/** The palette's base body colours, linear, as the vertex colours use them. */
export function kronerPaints(): readonly Vec3[] {
  return KRONER_COLOURS.map(srgb);
}

/**
 * The body colour for a seed, the same at every level of detail. `override`
 * replaces it exactly (the game passes white and tints each car).
 */
function kronerPaint(seed: number, override?: Vec3): Paint {
  if (override) return { color: [override[0], override[1], override[2]] };
  const n = KRONER_COLOURS.length;
  const index = (((Math.trunc(seed) - 1) % n) + n) % n;
  const base = srgb(KRONER_COLOURS[index] ?? 0x833047);
  const shade = new Random(seed).range(0.92, 1.08);
  // A small lift as well as a scale, so near-black finishes still vary.
  const tone = (c: number): number => c * shade + (shade - 1) * 0.06;
  return { color: [tone(base[0]), tone(base[1]), tone(base[2])] };
}

/**
 * A 1980s executive saloon, refitted for Vilnius, facing +X. `override` sets
 * the body paint exactly; trim, glass and lamps keep their colours.
 */
export function kroner(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  if (detail === 'ultra') return kronerUltra(seed, override);
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const low = detail === 'low';
  const paint = kronerPaint(seed, override);
  const sides = [-1, 1] as const;

  // Chamfered, tapered sections give the bonnet, shoulder and boot their own planes.
  const sections: readonly (readonly [number, number, number])[] = near
    ? [
        [-2.4, 0.79, 0.83],
        [-2.2, 0.88, 0.92],
        [-1.22, 0.91, 0.96],
        [1.0, 0.91, 0.93],
        [2.2, 0.86, 0.86],
        [2.4, 0.79, 0.78],
      ]
    : [
        [-2.4, 0.82, 0.87],
        [2.4, 0.82, 0.79],
      ];
  const ring = ([x, w, top]: readonly [number, number, number]): Vec3[] =>
    near
      ? [
          [x, -w * 0.87, 0.36],
          [x, -w, 0.46],
          [x, -w, top - 0.12],
          [x, -w * 0.88, top],
          [x, w * 0.88, top],
          [x, w, top - 0.12],
          [x, w, 0.46],
          [x, w * 0.87, 0.36],
        ]
      : [
          [x, -w, 0.34],
          [x, -w, top],
          [x, w, top],
          [x, w, 0.34],
        ];
  const rings = (near && !high ? sections.filter((_, i) => i !== 1 && i !== 4) : sections).map(
    ring,
  );
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [];
    const c = rings[i + 1] ?? [];
    for (let j = 0; j < a.length; j++) {
      // The underside cannot be seen in normal views.
      if (j === a.length - 1) continue;
      const p = a[j],
        q = a[(j + 1) % a.length],
        r = c[(j + 1) % a.length],
        t = c[j];
      if (p && q && r && t) quad(body, [p, q, r, t], paint, [0, 0, 0.6]);
    }
  }
  for (const [index, direction] of [
    [0, -1],
    [rings.length - 1, 1],
  ] as const) {
    // Far away the whole nose is the dark lamp band.
    const nose = direction > 0 && !near;
    polygon(nose ? rubber : body, rings[index] ?? [], nose ? dark : paint, [
      direction * -3,
      0,
      0.6,
    ]);
  }

  // Glass is inset into a painted shell, leaving swept A, B and C pillars.
  const sidePoint = (side: number, t: number, h: number, offset = 0): Vec3 => {
    const back = -1.42 + 0.54 * h;
    const front = 1.01 - 0.49 * h;
    return [
      back + (front - back) * t,
      side * (0.78 - 0.1 * h + offset),
      0.955 + 0.465 * h - 0.035 * t * (1 - h),
    ];
  };
  for (const side of sides) {
    quad(
      body,
      [sidePoint(side, 0, 0), sidePoint(side, 1, 0), sidePoint(side, 1, 1), sidePoint(side, 0, 1)],
      paint,
      [0, 0, 1],
    );
    if (near) {
      for (const [a, c] of [
        [0.08, 0.48],
        [0.52, 0.93],
      ] as const)
        quad(
          windows,
          [
            sidePoint(side, a, 0.08, 0.004),
            sidePoint(side, c, 0.08, 0.004),
            sidePoint(side, c, 0.91, 0.004),
            sidePoint(side, a, 0.91, 0.004),
          ],
          glass,
          [0, 0, 1],
        );
      quad(
        metal,
        [
          sidePoint(side, 0.04, 0.035, 0.01),
          sidePoint(side, 0.96, 0.035, 0.01),
          sidePoint(side, 0.96, 0.065, 0.01),
          sidePoint(side, 0.04, 0.065, 0.01),
        ],
        silver,
        [0, 0, 1],
      );
    } else {
      quad(
        windows,
        [
          sidePoint(side, 0.08, 0.1, 0.005),
          sidePoint(side, 0.92, 0.1, 0.005),
          sidePoint(side, 0.92, 0.9, 0.005),
          sidePoint(side, 0.08, 0.9, 0.005),
        ],
        glass,
        [0, 0, 1],
      );
    }
  }
  for (const t of [0, 1]) {
    const screen = (u: number, v: number, offset = 0): Vec3 => {
      const a = sidePoint(-1, t, v);
      const c = sidePoint(1, t, v);
      return [a[0] + (t === 1 ? offset : -offset), a[1] + (c[1] - a[1]) * u, a[2]];
    };
    // The full-size glass itself reaches the roof; a painted border is left on the sides.
    quad(
      windows,
      [screen(0.04, 0), screen(0.96, 0), screen(0.96, 1), screen(0.04, 1)],
      glass,
      [0, 0, 1],
    );
  }
  if (near) {
    for (const side of sides)
      quad(
        body,
        [sidePoint(side, 0, 1), sidePoint(side, 1, 1), [0.52, 0, 1.46], [-0.88, 0, 1.46]],
        paint,
        [0, 0, 0],
      );
  } else
    quad(
      body,
      [sidePoint(-1, 0, 1), sidePoint(-1, 1, 1), sidePoint(1, 1, 1), sidePoint(1, 0, 1)],
      paint,
      [0, 0, 0],
    );

  // Wheels sit outside the shell; the dark upper arc reads as a flared arch.
  for (const side of sides)
    for (const x of [-1.45, 1.45]) {
      if (near) wheel(rubber, metal, x, side, high ? 10 : 8, high);
      else if (low) wheelFar(rubber, x, side, 6);
      else wheelFar(rubber, x, side, 4);
      if (high) {
        const arch = (r: number, a: number): Vec3 => [
          x + r * Math.cos(a),
          side * 0.929,
          0.34 + r * Math.sin(a),
        ];
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 4,
            c = ((i + 1) * Math.PI) / 4;
          quad(body, [arch(0.36, a), arch(0.36, c), arch(0.405, c), arch(0.405, a)], paint, [
            x,
            0,
            0.34,
          ]);
        }
      }
    }
  const panel = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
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
      p,
      [x - direction, 0, 0.7],
    );
  };
  const head = lamp(0xdceeff, 2.8, CarLamp.head);
  const tail = lamp(0xff1732, 2.3, CarLamp.tail);
  for (const side of sides) {
    if (near) {
      // Quad round lamps at the Ultra positions, the outer one larger.
      for (const [y, r] of [
        [0.3, 0.07],
        [0.5, 0.08],
      ] as const)
        disc(glow, 2.406, side * y, 0.655, r, head, 1, high ? 8 : 6);
      if (high)
        panel(
          glow,
          2.406,
          side * 0.62,
          side * 0.72,
          0.6,
          0.7,
          lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight),
          1,
        );
      panel(body, -2.405, side * 0.32, side * 0.78, 0.66, 0.8, red, -1);
      for (let i = 0; i < (high ? 3 : 1); i++)
        panel(
          glow,
          -2.41,
          side * 0.34,
          side * 0.76,
          0.675 + i * 0.038,
          0.695 + i * 0.038,
          tail,
          -1,
        );
      // Side battery cassette: a silver plate and dark louvres, not a stack of boxes.
      const y = side * 0.92;
      quad(
        metal,
        [
          [-0.58, y, 0.35],
          [0.48, y, 0.35],
          [0.48, y, 0.49],
          [-0.58, y, 0.49],
        ],
        silver,
        [0, 0, 0.5],
      );
      // Louvres only at high detail; standard keeps the plain plate.
      const count = high ? 6 : 0;
      for (let i = 0; i < count; i++) {
        const x = -0.5 + i * (0.88 / count);
        quad(
          rubber,
          [
            [x, side * 0.924, 0.37],
            [x + 0.06, side * 0.924, 0.37],
            [x + 0.06, side * 0.924, 0.46],
            [x, side * 0.924, 0.46],
          ],
          dark,
          [0, 0, 0.5],
        );
      }
      quad(
        metal,
        [
          [-1.08, side * 0.918, 0.72],
          [1.02, side * 0.918, 0.72],
          [1.02, side * 0.918, 0.74],
          [-1.08, side * 0.918, 0.74],
        ],
        silver,
        [0, 0, 0.5],
      );
      if (high) {
        // Chrome belt, two door handles, and the mirror on its short stalk.
        quad(
          metal,
          [
            [-1.08, side * 0.915, 0.79],
            [1.01, side * 0.915, 0.79],
            [1.01, side * 0.915, 0.805],
            [-1.08, side * 0.915, 0.805],
          ],
          brightSilver,
          [0, 0, 0.5],
        );
        for (const x of [-0.62, 0.45])
          quad(
            metal,
            [
              [x, side * 0.92, 0.825],
              [x + 0.17, side * 0.92, 0.825],
              [x + 0.17, side * 0.92, 0.848],
              [x, side * 0.92, 0.848],
            ],
            brightSilver,
            [0, 0, 0.5],
          );
        quad(
          rubber,
          [
            [0.72, side * 0.78, 0.96],
            [0.83, side * 0.78, 0.96],
            [0.83, side * 0.91, 0.98],
            [0.72, side * 0.91, 0.98],
          ],
          dark,
          [0, 0, 0.5],
        );
        quad(
          metal,
          [
            [0.68, side * 0.91, 0.97],
            [0.87, side * 0.91, 0.97],
            [0.87, side * 0.91, 1.035],
            [0.68, side * 0.91, 1.035],
          ],
          silver,
          [0, 0, 0.5],
        );
      }
      panel(glow, -2.405, side * 0.3, side * 0.56, 0.35, 0.395, lamp(0x9deaff, 2.5), -1);
    } else if (low) {
      panel(glow, 2.406, side * 0.22, side * 0.58, 0.6, 0.71, head, 1);
      panel(glow, -2.405, side * 0.35, side * 0.75, 0.67, 0.78, tail, -1);
    }
  }
  if (!near && !low) {
    panel(glow, 2.406, -0.58, 0.58, 0.6, 0.71, head, 1);
    panel(glow, -2.405, -0.75, 0.75, 0.67, 0.78, tail, -1);
  }
  if (!near) {
    // A chrome block hints at the kidneys; low adds the body-colour bumper.
    panel(metal, 2.409, -0.15, 0.15, 0.57, 0.74, silver, 1);
    if (low) panel(body, 2.405, -0.82, 0.82, 0.34, 0.55, paint, 1);
  }
  if (near) {
    // Dark lamp band and twin kidneys, as on the Ultra nose.
    if (high)
      polygon(
        rubber,
        [
          [2.403, -0.76, 0.56],
          [2.403, 0.76, 0.56],
          [2.403, 0.76, 0.66],
          [2.403, 0.69, 0.745],
          [2.403, -0.69, 0.745],
          [2.403, -0.76, 0.66],
        ],
        dark,
        [1.4, 0, 0.65],
      );
    else panel(rubber, 2.403, -0.72, 0.72, 0.56, 0.735, dark, 1);
    if (high)
      for (const side of sides) {
        panel(metal, 2.407, side * 0.014, side * 0.144, 0.565, 0.735, silver, 1);
        panel(rubber, 2.409, side * 0.028, side * 0.13, 0.579, 0.721, dark, 1);
        panel(metal, 2.411, side * 0.074, side * 0.084, 0.59, 0.71, silver, 1);
      }
    else {
      panel(metal, 2.407, -0.144, 0.144, 0.565, 0.735, silver, 1);
      for (const side of sides)
        panel(rubber, 2.409, side * 0.024, side * 0.13, 0.579, 0.721, dark, 1);
    }
    if (high) {
      // Deep bumper standing proud, with a rubbing strip, plate and low intake.
      panel(body, 2.46, -0.78, 0.78, 0.34, 0.56, paint, 1);
      quad(
        body,
        [
          [2.4, -0.78, 0.56],
          [2.46, -0.78, 0.56],
          [2.46, 0.78, 0.56],
          [2.4, 0.78, 0.56],
        ],
        paint,
        [2.43, 0, 0],
      );
      for (const side of sides)
        quad(
          body,
          [
            [2.4, side * 0.78, 0.34],
            [2.46, side * 0.78, 0.34],
            [2.46, side * 0.78, 0.56],
            [2.4, side * 0.78, 0.56],
          ],
          paint,
          [2.43, 0, 0.45],
        );
      panel(rubber, 2.462, -0.78, 0.78, 0.5, 0.545, dark, 1);
      panel(metal, 2.464, -0.2, 0.2, 0.39, 0.49, pale, 1);
      panel(rubber, 2.462, -0.45, 0.45, 0.35, 0.38, dark, 1);
    } else {
      panel(rubber, 2.409, -0.78, 0.78, 0.5, 0.545, dark, 1);
      panel(metal, 2.41, -0.2, 0.2, 0.39, 0.49, pale, 1);
    }
    panel(metal, -2.409, -0.8, 0.8, 0.51, 0.55, silver, -1);
    panel(metal, -2.412, -0.19, 0.19, 0.63, 0.71, pale, -1);
    if (high) {
      // Painted top rail covers the meeting of glass and crowned roof.
      quad(
        body,
        [
          [0.52, -0.68, 1.42],
          [0.52, 0.68, 1.42],
          [0.56, 0.688, 1.382],
          [0.56, -0.688, 1.382],
        ],
        paint,
        [0, 0, 1],
      );
    }
  }
  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

export function polygon(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
  const a = points[0];
  if (a === undefined) return;
  for (let i = 1; i + 1 < points.length; i++) {
    let c = points[i];
    let d = points[i + 1];
    if (c === undefined || d === undefined) continue;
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
export function quad(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
  polygon(mesh, points, paint, centre);
}
export function disc(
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
function wheelFar(mesh: MeshData, x: number, side: number, n: number): void {
  polygon(
    mesh,
    Array.from({ length: n }, (_, i): Vec3 => [
      x + 0.34 * Math.cos(((i + 0.5) * 2 * Math.PI) / n),
      side * 0.84,
      0.34 + 0.34 * Math.sin(((i + 0.5) * 2 * Math.PI) / n),
    ]),
    tyre,
    [x, 0, 0.34],
  );
}
function wheel(
  mesh: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  n: number,
  high: boolean,
): void {
  const y = side * 0.925;
  const p = (r: number, a: number, yy = y): Vec3 => [
    x + r * Math.cos(a),
    yy,
    0.34 + r * Math.sin(a),
  ];
  polygon(
    mesh,
    Array.from({ length: n }, (_, i) => p(0.35, (i * 2 * Math.PI) / n)),
    tyre,
    [x, 0, 0.34],
  );
  polygon(
    metal,
    Array.from({ length: n }, (_, i) => p(0.23, (i * 2 * Math.PI) / n, y + side * 0.004)),
    hub,
    [x, 0, 0.34],
  );
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n;
    const c = ((i + 1) * 2 * Math.PI) / n;
    // Upper tread is hidden in the arch at standard detail.
    if (high || i !== 1)
      quad(mesh, [p(0.35, a), p(0.35, c), p(0.35, c, side * 0.79), p(0.35, a, side * 0.79)], tyre, [
        x,
        0,
        0.34,
      ]);
    if (high)
      quad(
        metal,
        [
          p(0.04, a - 0.2, y + side * 0.008),
          p(0.21, a - 0.08, y + side * 0.008),
          p(0.21, a + 0.08, y + side * 0.008),
          p(0.04, a + 0.2, y + side * 0.008),
        ],
        brightSilver,
        [x, 0, 0.34],
      );
  }
}

/** Close-up model: its side panels are cut around, rather than drawn over, the wheels. */
function kronerUltra(seed: number, override?: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const paint = kronerPaint(seed, override);
  const sides = [-1, 1] as const;
  const axles = [-1.46, 1.43];
  const wheelZ = 0.35;
  const archR = 0.405;
  const archN = 10;
  const sideY = 0.9;
  const arch = (x: number, a: number, r = archR): [number, number] => [
    x + r * Math.cos(a),
    wheelZ + r * Math.sin(a),
  ];
  // Planar side panels prevent triangulation shading artefacts; open arches are in the contour.
  const profile: [number, number][] = [[-2.27, 0.34]];
  for (const x of axles) {
    profile.push([x - archR, 0.34]);
    for (let i = 0; i <= archN; i++) profile.push(arch(x, Math.PI - (i * Math.PI) / archN));
    profile.push([x + archR, 0.34]);
  }
  profile.push([2.27, 0.34], [2.27, 0.8], [-2.27, 0.8]);
  const tris = ShapeUtils.triangulateShape(
    profile.map(([x, z]) => new Vector2(x, z)),
    [],
  );
  for (const side of sides) {
    for (const tri of tris)
      polygon(
        body,
        tri.map((i): Vec3 => {
          const [x, z] = profile[i] ?? [0, 0];
          return [x, side * sideY, z];
        }),
        paint,
        [0, 0, 0.6],
      );
    for (const x of axles) {
      const archStart = body.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = Math.PI - (i * Math.PI) / archN;
        const c = Math.PI - ((i + 1) * Math.PI) / archN;
        const p = (r: number, angle: number, y: number): Vec3 => {
          const [px, z] = arch(x, angle, r);
          return [px, side * y, z];
        };
        // Black inner wheelhouse and the rolled, painted edge of the opening.
        quad(
          rubber,
          [p(archR, a, sideY), p(archR, c, sideY), p(archR, c, 0.7), p(archR, a, 0.7)],
          dark,
          [x, 0, wheelZ],
        );
        quad(
          body,
          [
            p(archR, a, 0.904),
            p(archR, c, 0.904),
            p(archR + 0.045, c, 0.922),
            p(archR + 0.045, a, 0.922),
          ],
          paint,
          [x, 0, wheelZ],
        );
      }
      smoothSurface(body, archStart, body.vertexCount);
      // Oversize the inner wall behind the arch: a circular liner leaves a
      // parallax gap when the opening is viewed from above and from the side.
      quad(
        rubber,
        [
          [x - 0.55, side * 0.88, 0.34],
          [x + 0.55, side * 0.88, 0.34],
          [x + 0.55, side * 0.88, 0.8],
          [x - 0.55, side * 0.88, 0.8],
        ],
        dark,
        [x, 0, wheelZ],
      );
      ultraWheel(rubber, metal, x, side);
    }
  }
  // Cross-sections round the corners and roll the shoulder into a crowned deck.
  const sections: readonly (readonly [number, number, number])[] = [
    [-2.39, 0.78, 0.84],
    [-2.27, 0.9, 0.9],
    [-1.9, 0.9, 0.94],
    [-1.15, 0.9, 0.96],
    [1.0, 0.9, 0.93],
    [1.9, 0.9, 0.89],
    [2.27, 0.9, 0.85],
    [2.39, 0.78, 0.78],
  ];
  const shoulder = ([x, w, z]: readonly [number, number, number]): Vec3[] => [
    [x, -w, 0.8],
    [x, -w * 0.98, z - 0.07],
    [x, -w * 0.88, z - 0.015],
    [x, -w * 0.55, z],
    [x, 0, z + 0.012],
    [x, w * 0.55, z],
    [x, w * 0.88, z - 0.015],
    [x, w * 0.98, z - 0.07],
    [x, w, 0.8],
  ];
  const rings = sections.map(shoulder);
  const shoulderStart = body.vertexCount;
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [],
      c = rings[i + 1] ?? [];
    for (let j = 0; j < 8; j++) {
      const p = a[j],
        q = a[j + 1],
        r = c[j + 1],
        t = c[j];
      if (p && q && r && t) quad(body, [p, q, r, t], paint, [0, 0, 0.6]);
    }
  }
  smoothSurface(body, shoulderStart, body.vertexCount);
  // The tail's end cap and corners join the side panels; the nose is built
  // with its lamp band further down.
  {
    const direction = -1;
    const x = direction * 2.39;
    quad(
      body,
      [
        [x, -0.78, 0.42],
        [x, 0.78, 0.42],
        [x, 0.78, 0.8],
        [x, -0.78, 0.8],
      ],
      paint,
      [0, 0, 0.6],
    );
    for (const side of sides)
      quad(
        body,
        [
          [direction * 2.27, side * 0.9, 0.34],
          [x, side * 0.78, 0.42],
          [x, side * 0.78, 0.8],
          [direction * 2.27, side * 0.9, 0.8],
        ],
        paint,
        [0, 0, 0.6],
      );
  }
  // Greenhouse shell with raked, inset glazing and a crowned roof.
  const cabin = (side: number, t: number, h: number, out = 0): Vec3 => {
    const back = -1.42 + 0.54 * h,
      front = 1.01 - 0.49 * h;
    return [
      back + (front - back) * t,
      side * (0.78 - 0.1 * h + out),
      0.955 + 0.465 * h - 0.035 * t * (1 - h),
    ];
  };
  const roofStart = body.vertexCount;
  for (const side of sides) {
    quad(
      body,
      [cabin(side, 0, 0), cabin(side, 1, 0), cabin(side, 1, 1), cabin(side, 0, 1)],
      paint,
      [0, 0, 1],
    );
    for (const [a, c] of [
      [0.07, 0.47],
      [0.52, 0.93],
    ] as const) {
      quad(
        rubber,
        [
          cabin(side, a, 0.06, 0.003),
          cabin(side, c, 0.06, 0.003),
          cabin(side, c, 0.94, 0.003),
          cabin(side, a, 0.94, 0.003),
        ],
        dark,
        [0, 0, 1],
      );
      quad(
        windows,
        [
          cabin(side, a + 0.012, 0.09, 0.007),
          cabin(side, c - 0.012, 0.09, 0.007),
          cabin(side, c - 0.012, 0.91, 0.007),
          cabin(side, a + 0.012, 0.91, 0.007),
        ],
        glass,
        [0, 0, 1],
      );
    }
    for (const h of [0.035, 0.95])
      quad(
        metal,
        [
          cabin(side, 0.04, h, 0.01),
          cabin(side, 0.96, h, 0.01),
          cabin(side, 0.96, h + 0.017, 0.01),
          cabin(side, 0.04, h + 0.017, 0.01),
        ],
        silver,
        [0, 0, 1],
      );
    quad(
      body,
      [cabin(side, 0, 1), cabin(side, 1, 1), [0.52, side * 0.4, 1.47], [-0.88, side * 0.4, 1.47]],
      paint,
      [0, 0, 0],
    );
    quad(
      body,
      [
        [-0.88, side * 0.4, 1.47],
        [0.52, side * 0.4, 1.47],
        [0.52, 0, 1.485],
        [-0.88, 0, 1.485],
      ],
      paint,
      [0, 0, 0],
    );
  }
  // Only the upward-facing roof participates: pillars keep their sharp edges.
  smoothSurface(body, roofStart, body.vertexCount, true);
  for (const t of [0, 1]) {
    const screen = (u: number, h: number, out = 0): Vec3 => {
      const a = cabin(-1, t, h),
        c = cabin(1, t, h);
      return [a[0] + (t === 1 ? out : -out), a[1] + (c[1] - a[1]) * u, a[2]];
    };
    quad(body, [screen(0, 0), screen(1, 0), screen(1, 1), screen(0, 1)], paint, [0, 0, 1]);
    // Close the vertical crown over the flat upper edge of each screen.
    const roofX = t === 0 ? -0.88 : 0.52;
    polygon(
      body,
      [
        [roofX, -0.68, 1.42],
        [roofX, -0.4, 1.47],
        [roofX, 0, 1.485],
        [roofX, 0.4, 1.47],
        [roofX, 0.68, 1.42],
      ],
      paint,
      [roofX + (t === 0 ? 1 : -1), 0, 1.4],
    );
    quad(
      rubber,
      [
        screen(0.035, 0.045, 0.002),
        screen(0.965, 0.045, 0.002),
        screen(0.965, 0.96, 0.002),
        screen(0.035, 0.96, 0.002),
      ],
      dark,
      [0, 0, 1],
    );
    quad(
      windows,
      [
        screen(0.055, 0.08, 0.005),
        screen(0.945, 0.08, 0.005),
        screen(0.945, 0.93, 0.005),
        screen(0.055, 0.93, 0.005),
      ],
      glass,
      [0, 0, 1],
    );
    if (t === 1)
      for (const side of sides) {
        const u = side > 0 ? 0.55 : 0.15;
        quad(
          rubber,
          [
            screen(u, 0.1, 0.01),
            screen(u + 0.32, 0.1, 0.01),
            screen(u + 0.33, 0.13, 0.01),
            screen(u, 0.13, 0.01),
          ],
          dark,
          [0, 0, 1],
        );
      }
  }
  curveGlassNormals(windows);
  const addBox = (
    material: 'metal' | 'rubber' | 'paint' | 'glow',
    size: Vec3,
    pos: Vec3,
    p: Paint,
    bevel = 0,
  ): void => {
    b.add(material, box(...size, p, bevel), place(pos[0], pos[1], pos[2] - size[2] / 2));
  };
  const head = lamp(0xdceeff, 2.8, CarLamp.head),
    tail = lamp(0xff1732, 2.3, CarLamp.tail);
  const plateMarks = (face: number, z: number): void => {
    const direction = Math.sign(face);
    addBox('paint', [0.025, 0.045, 0.085], [face + direction * 0.003, -0.18, z], color(0x174c9c));
    for (let i = 0; i < 5; i++) {
      const x = face + direction * 0.008,
        y = -0.11 + 0.05 * i;
      quad(
        rubber,
        [
          [x, y - 0.012, z - 0.02],
          [x, y + 0.012, z - 0.02],
          [x, y + 0.012, z + 0.02],
          [x, y - 0.012, z + 0.02],
        ],
        dark,
        [0, 0, z],
      );
    }
  };
  // Rear bumper, chrome strip and recessed plate.
  addBox('rubber', [0.1, 1.55, 0.14], [-2.39, 0, 0.48], dark, 0.025);
  addBox('metal', [0.025, 1.51, 0.035], [-2.45, 0, 0.51], silver);
  addBox('metal', [0.02, 0.42, 0.1], [-2.405, 0, 0.6], pale);
  plateMarks(-2.415, 0.6);
  // Late-80s executive nose: a dark lamp band leaning forward under the
  // bonnet lip (a mild shark nose), twin chrome kidneys, quad round lamps and
  // wrapped amber indicators, over a deep body-colour bumper.
  const bandX = (z: number): number => 2.34 + (z - 0.56) * 0.17;
  const nose: Vec3 = [1.9, 0, 0.65];
  quad(
    rubber,
    [
      [bandX(0.56), -0.78, 0.56],
      [bandX(0.56), 0.78, 0.56],
      [bandX(0.752), 0.78, 0.752],
      [bandX(0.752), -0.78, 0.752],
    ],
    dark,
    nose,
  );
  quad(
    body,
    [
      [2.39, -0.78, 0.74],
      [2.39, 0.78, 0.74],
      [2.39, 0.78, 0.8],
      [2.39, -0.78, 0.8],
    ],
    paint,
    nose,
  );
  quad(
    rubber,
    [
      [2.37, -0.78, 0.742],
      [2.39, -0.78, 0.742],
      [2.39, 0.78, 0.742],
      [2.37, 0.78, 0.742],
    ],
    dark,
    [2.38, 0, 1.5],
  );
  for (const side of sides) {
    const indicator = lamp(
      0xffa32d,
      0.3,
      side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight,
    );
    // Corner: paint behind the bumper, dark beside the band.
    quad(
      body,
      [
        [2.27, side * 0.9, 0.34],
        [2.35, side * 0.78, 0.34],
        [2.35, side * 0.78, 0.56],
        [2.27, side * 0.9, 0.56],
      ],
      paint,
      nose,
    );
    quad(
      rubber,
      [
        [2.27, side * 0.9, 0.56],
        [bandX(0.56), side * 0.78, 0.56],
        [bandX(0.752), side * 0.78, 0.752],
        [2.27, side * 0.9, 0.752],
      ],
      dark,
      nose,
    );
    quad(
      rubber,
      [
        [2.27, side * 0.9, 0.752],
        [bandX(0.752), side * 0.78, 0.752],
        [2.39, side * 0.78, 0.8],
        [2.27, side * 0.9, 0.8],
      ],
      dark,
      nose,
    );
    quad(
      glow,
      [
        [bandX(0.59) + 0.004, side * 0.64, 0.59],
        [bandX(0.59) + 0.004, side * 0.775, 0.59],
        [bandX(0.715) + 0.004, side * 0.775, 0.715],
        [bandX(0.715) + 0.004, side * 0.64, 0.715],
      ],
      indicator,
      nose,
    );
    // Round lamps, the outer one larger, each in a chrome cone round a recessed lens.
    for (const [y, r] of [
      [0.3, 0.076],
      [0.5, 0.086],
    ] as const) {
      const zc = 0.655;
      const q = (radius: number, angle: number, out: number): Vec3 => {
        const z = zc + radius * Math.sin(angle);
        return [bandX(z) + out, side * y + radius * Math.cos(angle), z];
      };
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6,
          c = ((i + 1) * Math.PI) / 6;
        quad(
          metal,
          [q(r, a, 0.016), q(r, c, 0.016), q(r * 0.78, c, 0.005), q(r * 0.78, a, 0.005)],
          brightSilver,
          [1.9, side * y, zc],
        );
      }
      polygon(
        glow,
        Array.from({ length: 12 }, (_, i) => q(r * 0.8, (i * Math.PI) / 6, 0.004)),
        head,
        [1.9, side * y, zc],
      );
    }
    // Kidney: a chamfered chrome surround standing proud of the band, with
    // dark vertical slats.
    const kidney = (inset: number, out: number): Vec3[] => {
      const y0 = 0.014 + inset,
        y1 = 0.144 - inset,
        z0 = 0.57 + inset,
        z1 = 0.74 - inset,
        k = 0.016;
      return (
        [
          [y0 + k, z0],
          [y1 - k, z0],
          [y1, z0 + k],
          [y1, z1 - k],
          [y1 - k, z1],
          [y0 + k, z1],
          [y0, z1 - k],
          [y0, z0 + k],
        ] as const
      ).map(([y, z]): Vec3 => [bandX(z) + out, side * y, z]);
    };
    const base = kidney(0, -0.002),
      outer = kidney(0, 0.03),
      inner = kidney(0.014, 0.018),
      centre: Vec3 = [bandX(0.655) + 0.015, side * 0.079, 0.655];
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      const [b0, b1, o0, o1, i0, i1] = [base[i], base[j], outer[i], outer[j], inner[i], inner[j]];
      if (!b0 || !b1 || !o0 || !o1 || !i0 || !i1) continue;
      quad(metal, [b0, b1, o1, o0], silver, centre);
      quad(metal, [o0, o1, i1, i0], brightSilver, [1.9, side * 0.079, 0.655]);
    }
    for (const y of [0.047, 0.079, 0.111]) {
      const slatAt = (yy: number, z: number, out: number): Vec3 => [bandX(z) + out, side * yy, z];
      quad(
        rubber,
        [
          slatAt(y - 0.005, 0.595, 0.016),
          slatAt(y + 0.005, 0.595, 0.016),
          slatAt(y + 0.005, 0.715, 0.016),
          slatAt(y - 0.005, 0.715, 0.016),
        ],
        slat,
        [1.9, side * y, 0.655],
      );
      quad(
        rubber,
        [
          slatAt(y + 0.005, 0.595, 0.002),
          slatAt(y + 0.005, 0.595, 0.016),
          slatAt(y + 0.005, 0.715, 0.016),
          slatAt(y + 0.005, 0.715, 0.002),
        ],
        slat,
        [bandX(0.655), side * y, 0.655],
      );
    }
  }
  // Thin body-colour divider between the kidneys.
  quad(
    body,
    [
      [bandX(0.585) + 0.02, -0.014, 0.585],
      [bandX(0.585) + 0.02, 0.014, 0.585],
      [bandX(0.725) + 0.02, 0.014, 0.725],
      [bandX(0.725) + 0.02, -0.014, 0.725],
    ],
    paint,
    nose,
  );
  // Deep bumper with a rubbing strip, the plate, a wide low intake and two
  // side vents.
  addBox('paint', [0.13, 1.6, 0.23], [2.405, 0, 0.45], paint, 0.03);
  addBox('rubber', [0.025, 1.6, 0.05], [2.475, 0, 0.53], dark);
  addBox('metal', [0.03, 0.42, 0.1], [2.475, 0, 0.44], pale);
  plateMarks(2.49, 0.44);
  for (const [y0, y1, z0, z1] of [
    [-0.5, 0.5, 0.345, 0.38],
    [-0.72, -0.54, 0.395, 0.47],
    [0.54, 0.72, 0.395, 0.47],
  ] as const)
    quad(
      rubber,
      [
        [2.4715, y0, z0],
        [2.4715, y1, z0],
        [2.4715, y1, z1],
        [2.4715, y0, z1],
      ],
      dark,
      nose,
    );
  for (const side of sides) {
    addBox('paint', [0.025, 0.49, 0.15], [-2.406, side * 0.53, 0.7], red);
    for (let i = 0; i < 4; i++)
      addBox('glow', [0.012, 0.39, 0.019], [-2.422, side * 0.53, 0.65 + 0.032 * i], tail);
    addBox(
      'glow',
      [0.015, 0.07, 0.09],
      [-2.423, side * 0.74, 0.7],
      lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight),
    );
    addBox('glow', [0.02, 0.25, 0.035], [-2.4, side * 0.46, 0.37], lamp(0x9deaff, 2.5));
    // Layered electric cassette hugs the sill between the open arches.
    addBox('metal', [1.08, 0.09, 0.16], [-0.02, side * 0.91, 0.39], silver, 0.025);
    addBox('rubber', [0.89, 0.015, 0.1], [-0.02, side * 0.962, 0.39], dark);
    for (let i = 0; i < 8; i++)
      addBox('metal', [0.024, 0.016, 0.09], [-0.4 + i * 0.105, side * 0.973, 0.39], silver);
    b.add(
      'rubber',
      solidTube(
        [
          [-0.58, side * 0.93, 0.35],
          [-0.72, side * 0.92, 0.29],
          [-0.99, side * 0.81, 0.31],
        ],
        0.013,
        dark,
        5,
      ),
    );
    // Narrow door shut-lines and a softly darker sill are painted bodywork,
    // not black marker lines; they sit between the two wheel openings.
    const seam: Paint = {
      color: [paint.color[0] * 0.64, paint.color[1] * 0.64, paint.color[2] * 0.64],
    };
    for (const x of [-0.98, -0.07, 0.95]) {
      quad(
        body,
        [
          [x, side * 0.902, 0.37],
          [x + 0.009, side * 0.902, 0.37],
          [x + 0.009, side * 0.902, 0.79],
          [x, side * 0.902, 0.79],
        ],
        seam,
        [0, 0, 0.6],
      );
    }
    quad(
      body,
      [
        [-0.98, side * 0.901, 0.34],
        [0.95, side * 0.901, 0.34],
        [0.95, side * 0.901, 0.365],
        [-0.98, side * 0.901, 0.365],
      ],
      seam,
      [0, 0, 0.6],
    );
    // Slim body mouldings and individual door hardware.
    addBox('rubber', [2.02, 0.018, 0.035], [0, side * 0.91, 0.66], dark);
    addBox('metal', [2.02, 0.02, 0.012], [0, side * 0.921, 0.69], silver);
    for (const x of [-0.65, 0.43])
      addBox('metal', [0.17, 0.022, 0.025], [x, side * 0.913, 0.76], brightSilver);
    addBox('rubber', [0.18, 0.14, 0.09], [0.77, side * 0.84, 0.98], dark, 0.02);
    addBox('metal', [0.13, 0.012, 0.055], [0.77, side * 0.916, 0.98], silver);
  }
  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

function ultraWheel(rubber: MeshData, metal: MeshData, x: number, side: number): void {
  const n = 16,
    y = side * 0.92,
    z = 0.35;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  // Dished rim: the tyre sidewall is a ring, the lip slopes in from it and the
  // spokes fall back to a hub 3 cm behind the sidewall.
  const lip = y + side * 0.004;
  const well = y - side * 0.012;
  const hubY = y - side * 0.03;
  polygon(
    metal,
    Array.from({ length: n }, (_, i) => p(0.245, (i * 2 * Math.PI) / n, hubY)),
    hub,
    [x, 0, z],
  );
  const treadStart = rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(rubber, [p(0.35, a), p(0.35, c), p(0.35, c, side * 0.73), p(0.35, a, side * 0.73)], tyre, [
      x,
      0,
      z,
    ]);
  }
  smoothSurface(rubber, treadStart, rubber.vertexCount);
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(rubber, [p(0.35, a), p(0.35, c), p(0.245, c), p(0.245, a)], tyre, [x, 0, z]);
    quad(
      metal,
      [p(0.245, a, lip), p(0.245, c, lip), p(0.215, c, well), p(0.215, a, well)],
      brightSilver,
      [x, 0, z],
    );
    quad(
      metal,
      [
        p(0.04, a - 0.25, hubY + side * 0.006),
        p(0.215, a - 0.075, well),
        p(0.215, a + 0.075, well),
        p(0.04, a + 0.25, hubY + side * 0.006),
      ],
      brightSilver,
      [x, 0, z],
    );
  }
  polygon(
    metal,
    Array.from({ length: 8 }, (_, i) => p(0.047, (i * Math.PI) / 4, hubY + side * 0.012)),
    silver,
    [x, 0, z],
  );
}

/** Average adjoining face normals only inside an explicitly selected surface.
 * Discontinuous normals remain separate across creases and material boundaries. */
export function smoothSurface(mesh: MeshData, start: number, end: number, roofOnly = false): void {
  const groups = new Map<string, number[]>();
  const originals = mesh.normals.slice();
  for (let i = start; i < end; i++) {
    const p = i * 3;
    if (roofOnly && ((originals[p + 2] ?? 0) < 0.5 || (mesh.positions[p + 2] ?? 0) < 1.419))
      continue;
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

/** Each pane is a quad; gently bowed normals suggest the shallow curved glass. */
export function curveGlassNormals(mesh: MeshData): void {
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
