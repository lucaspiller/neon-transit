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

export const color = (hex: number): Paint => ({ color: srgb(hex) });
export const dark = color(0x16181b);
export const plastic = color(0x24262a);
export const tyre = color(0x0f1013);
export const steel = color(0x5d6266);
export const brightSilver = color(0xd8dedd);
export const silver = color(0x9aa3a4);
export const slat = color(0x50565c);
export const glass = color(0x3f5f6c);
export const red = color(0x5c1418);
export const pale = color(0xc4c6bc);
export const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});
export const head = lamp(0xe8eeff, 2.8, CarLamp.head);
export const tail = lamp(0xff1a26, 2.3, CarLamp.tail);
export const reverse = lamp(0xf4f0e6, 0.25, CarLamp.reverse);
/** The retrofit's cold cyan: LED strips and charge rings, always lit. */
export const led = lamp(0x24e1ff, 1.6);
const status = lamp(0x9dff6a, 0.8);
const statusDim = lamp(0x9dff6a, 0.15);
const cell = color(0x1c2638);
export const ledRing = lamp(0x7de8ff, 1.6);
export const indicator = (side: number): Paint =>
  lamp(0xffa22a, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight);

/**
 * Vektor's paints: the plain, slightly faded colours of an affordable
 * Eastern-bloc hatch, kept in the style bible's dark range. sRGB hex.
 */
const PAINT_HEX = [
  0x8c8466, // sand beige
  0x55663f, // olive
  0x46687e, // faded blue
  0x8f8d84, // putty white
  0x8a3c26, // brick orange
  0x957528, // mustard
  0x3b5d58, // teal grey
  0x5c3f2b, // tobacco
  0x667480, // blue grey
  0x6f2a2a, // cherry
] as const;

interface Look {
  readonly paint: Paint;
  readonly seam: Paint;
  /** Full chrome hubcaps instead of small centre caps on painted steel. */
  readonly fullCaps: boolean;
  readonly rack: boolean;
  /** Bolt-on retrofits: what rides on the rack (or a sensor pod without one). */
  readonly roof: 'solar' | 'box' | 'pod' | 'none';
  /** Flat aero covers bolted over the steel wheels. */
  readonly covers: boolean;
  /** A camera stalk in place of the right-hand mirror. */
  readonly camera: boolean;
  /** A lit charge-state panel in the rear window. */
  readonly display: boolean;
}

function lookFor(seed: number, override?: Vec3): Look {
  const random = new Random(seed);
  const index = (((Math.trunc(seed) - 1) % PAINT_HEX.length) + PAINT_HEX.length) % PAINT_HEX.length;
  const base = srgb(PAINT_HEX[index] ?? 0x8c8466);
  const shade = random.range(0.86, 1.12);
  const warm = random.range(-0.012, 0.012);
  const paint: Paint = {
    color: override
      ? [override[0], override[1], override[2]]
      : [base[0] * shade + warm, base[1] * shade, base[2] * shade - warm],
  };
  const fullCaps = random.chance(0.5);
  const rack = random.chance(0.45);
  return {
    paint,
    fullCaps,
    seam: { color: [paint.color[0] * 0.6, paint.color[1] * 0.6, paint.color[2] * 0.6] },
    rack,
    roof: rack ? (random.chance(0.5) ? 'solar' : 'box') : random.chance(0.7) ? 'pod' : 'none',
    covers: random.chance(0.5),
    camera: random.chance(0.4),
    display: random.chance(0.5),
  };
}

// Shared proportions: a 4 m two-box hatch, facing +X.
const NOSE = 2.0;
const TAIL = -1.9;
const AXLES = [-1.2, 1.23] as const;
export const WHEEL_R = 0.29;
const WAIST = 0.86;
const ROOF = 1.39;
/** Glasshouse rear edge (hatch glass) and front edge (windscreen) at height share h. */
const backX = (h: number): number => -1.85 + 0.36 * h;
const frontX = (h: number): number => 0.62 - 0.55 * h;
const cabinY = (h: number): number => 0.775 - 0.12 * h;
const cabinZ = (h: number): number => WAIST + (ROOF - WAIST) * h;
/** A point on the side of the glasshouse at x, height share h, pushed out by `out`. */
const sidePt = (side: number, x: number, h: number, out = 0): Vec3 => [
  x,
  side * (cabinY(h) + out),
  cabinZ(h),
];
/** The side windows as (x, h) outlines: front door, and the rear door under a thick, forward-leaning C-pillar. */
const WINDOWS: readonly (readonly (readonly [number, number])[])[] = [
  [
    [-0.37, 0.09],
    [frontX(0.09) - 0.05, 0.09],
    [frontX(0.9) - 0.035, 0.9],
    [-0.37, 0.9],
  ],
  [
    [-1.3, 0.09],
    [-0.46, 0.09],
    [-0.46, 0.9],
    [-1.13, 0.9],
  ],
];
/** An outline grown or shrunk about its centre by dx metres and dh height share. */
function grow(
  outline: readonly (readonly [number, number])[],
  dx: number,
  dh: number,
): [number, number][] {
  const cx = outline.reduce((s, [x]) => s + x, 0) / outline.length;
  const ch = outline.reduce((s, [, h]) => s + h, 0) / outline.length;
  return outline.map(([x, h]) => [x + Math.sign(x - cx) * dx, h + Math.sign(h - ch) * dh]);
}

/** Vektor: an affordable, upright Baltic family hatch on steel wheels, facing +X. */
/** The palette's base colours, linear, before each seed's small shade shift. */
export function vektorPaints(): readonly Vec3[] {
  return PAINT_HEX.map((hex) => srgb(hex));
}

/**
 * Vektor hatch. `override` replaces the body paint's vertex colour (the game
 * passes white and tints per car); trim, glass and lamps keep theirs.
 */
export function vektor(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  if (detail === 'ultra') return vektorUltra(seed, override);
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const low = detail === 'low';
  const lowest = detail === 'lowest';
  const look = lookFor(seed, override);
  const paint = look.paint;
  const sides = [-1, 1] as const;

  // Body: chamfered sections give the bonnet and the flat sides their own planes.
  const sections: readonly (readonly [number, number, number])[] = near
    ? [
        [TAIL, 0.74, 0.86],
        [-1.78, 0.82, 0.875],
        [0.6, 0.82, 0.875],
        ...(high ? ([[1.45, 0.82, 0.83]] as const) : []),
        [1.9, 0.82, 0.795],
        [NOSE, 0.74, 0.78],
      ]
    : [
        [TAIL, 0.8, 0.87],
        [NOSE, 0.8, 0.79],
      ];
  const ring = ([x, w, top]: readonly [number, number, number]): Vec3[] =>
    near
      ? [
          [x, -w * 0.96, 0.27],
          [x, -w, 0.34],
          [x, -w, top - 0.1],
          [x, -w * 0.94, top],
          [x, w * 0.94, top],
          [x, w, top - 0.1],
          [x, w, 0.34],
          [x, w * 0.96, 0.27],
        ]
      : [
          [x, -w, 0.27],
          [x, -w, top],
          [x, w, top],
          [x, w, 0.27],
        ];
  const rings = sections.map(ring);
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [];
    const c = rings[i + 1] ?? [];
    for (let j = 0; j + 1 < a.length; j++) {
      const p = a[j],
        q = a[j + 1],
        r = c[j + 1],
        t = c[j];
      if (p && q && r && t) quad(body, [p, q, r, t], paint, [0, 0, 0.6]);
    }
  }
  // The tail is paint; the nose of the far levels is the black grille itself.
  polygon(body, rings[0] ?? [], paint, [3, 0, 0.6]);
  polygon(near ? body : rubber, rings[rings.length - 1] ?? [], near ? paint : dark, [-3, 0, 0.6]);

  // Glasshouse: an upright cabin with a thick C-pillar and a steep hatch. The far
  // levels' flat deck falls away to the nose, so their cabin reaches down into it.
  const foot = near ? 0 : -0.12;
  for (const side of sides) {
    if (lowest) {
      // The side is one pane, with the C-pillar as one painted triangle behind it.
      quad(
        windows,
        [
          sidePt(side, -1.32, foot),
          sidePt(side, frontX(foot), foot),
          sidePt(side, frontX(1), 1),
          sidePt(side, -1.13, 1),
        ],
        glass,
        [0, 0, 1],
      );
      polygon(
        body,
        [
          sidePt(side, backX(foot), foot),
          sidePt(side, -1.32, foot),
          sidePt(side, -1.13, 1),
          sidePt(side, backX(1), 1),
        ],
        paint,
        [0, 0, 1],
      );
      continue;
    }
    quad(
      body,
      [
        sidePt(side, backX(foot), foot),
        sidePt(side, frontX(foot), foot),
        sidePt(side, frontX(1), 1),
        sidePt(side, backX(1), 1),
      ],
      paint,
      [0, 0, 1],
    );
    const panes = near
      ? WINDOWS
      : [
          [
            [-1.3, 0.09],
            [frontX(0.09) - 0.05, 0.09],
            [frontX(0.9) - 0.035, 0.9],
            [-1.13, 0.9],
          ] as const,
        ];
    for (const outline of panes) {
      if (high)
        polygon(
          rubber,
          grow(outline, 0.018, 0.035).map(([x, h]) => sidePt(side, x, h, 0.003)),
          dark,
          [0, 0, 1],
        );
      polygon(
        windows,
        outline.map(([x, h]) => sidePt(side, x, h, 0.006)),
        glass,
        [0, 0, 1],
      );
    }
    if (high)
      quad(
        metal,
        [
          sidePt(side, backX(0.97), 0.96, 0.008),
          sidePt(side, frontX(0.97), 0.96, 0.008),
          sidePt(side, frontX(0.99), 0.99, 0.008),
          sidePt(side, backX(0.99), 0.99, 0.008),
        ],
        silver,
        [0, 0, 1],
      );
  }
  // Roof, then the windscreen and hatch glass on the cabin's ends.
  quad(
    body,
    [
      sidePt(-1, backX(1), 1),
      sidePt(-1, frontX(1), 1),
      sidePt(1, frontX(1), 1),
      sidePt(1, backX(1), 1),
    ],
    paint,
    [0, 0, 0],
  );
  for (const end of [0, 1] as const) {
    const x = end === 1 ? frontX : backX;
    const screen = (u: number, h: number, out = 0): Vec3 => {
      const y = cabinY(h);
      return [x(h) + (end === 1 ? out : -out), -y + 2 * y * u, cabinZ(h)];
    };
    if (lowest) {
      quad(
        windows,
        [screen(0, foot), screen(1, foot), screen(1, 1), screen(0, 1)],
        glass,
        [0, 0, 1],
      );
      continue;
    }
    quad(body, [screen(0, foot), screen(1, foot), screen(1, 1), screen(0, 1)], paint, [0, 0, 1]);
    quad(
      windows,
      [
        screen(0.05, 0.08, 0.004),
        screen(0.95, 0.08, 0.004),
        screen(0.95, 0.93, 0.004),
        screen(0.05, 0.93, 0.004),
      ],
      glass,
      [0, 0, 1],
    );
  }

  // Steel wheels.
  for (const side of sides)
    for (const x of AXLES) {
      if (near) wheel(rubber, metal, x, side, high ? 10 : 8, high, look.fullCaps);
      else wheelFar(rubber, x, side, low ? 6 : 4);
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
      [x - direction, 0, 0.6],
    );
  };
  const sidePanel = (
    mesh: MeshData,
    y: number,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        [x0, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [x0, y, z1],
      ],
      p,
      [0.5 * (x0 + x1), 0, 0.6],
    );
  };

  // Face: a full-width black grille with a square lamp at each end.
  if (near) {
    panel(rubber, NOSE + 0.003, -0.7, 0.7, 0.5, 0.735, dark, 1);
    panel(rubber, NOSE + 0.04, -0.82, 0.82, 0.28, 0.46, plastic, 1);
    panel(rubber, TAIL - 0.04, -0.82, 0.82, 0.28, 0.46, plastic, -1);
    panel(metal, NOSE + 0.045, -0.21, 0.21, 0.32, 0.42, pale, 1);
    panel(metal, TAIL - 0.045, -0.21, 0.21, 0.32, 0.42, pale, -1);
    for (const side of sides) {
      sidePanel(rubber, side * 0.825, 1.62, NOSE + 0.04, 0.28, 0.46, plastic);
      sidePanel(rubber, side * 0.825, TAIL - 0.04, -1.58, 0.28, 0.46, plastic);
      if (high) {
        panel(metal, NOSE + 0.006, side * 0.4, side * 0.66, 0.53, 0.705, brightSilver, 1);
        panel(glow, NOSE + 0.01, side * 0.42, side * 0.64, 0.545, 0.69, head, 1);
      } else panel(glow, NOSE + 0.008, side * 0.41, side * 0.65, 0.535, 0.7, head, 1);
      panel(glow, NOSE + 0.042, side * 0.68, side * 0.8, 0.37, 0.43, indicator(side), 1);
      // Rear clusters: amber outside, red, and a small reverse lamp by the plate.
      panel(rubber, TAIL - 0.003, side * 0.38, side * 0.78, 0.58, 0.76, dark, -1);
      panel(glow, TAIL - 0.006, side * 0.5, side * 0.76, 0.6, 0.74, tail, -1);
      if (high) {
        panel(glow, TAIL - 0.007, side * 0.66, side * 0.76, 0.6, 0.74, indicator(side), -1);
        panel(glow, TAIL - 0.007, side * 0.4, side * 0.48, 0.6, 0.74, reverse, -1);
        sidePanel(rubber, side * 0.826, -0.82, 0.85, 0.53, 0.58, plastic);
        sidePanel(body, side * 0.823, -0.425, -0.415, 0.3, 0.76, look.seam);
      }
    }
    if (high) {
      for (const z of [0.57, 0.62, 0.67])
        panel(metal, NOSE + 0.007, -0.36, 0.36, z, z + 0.018, slat, 1);
      // The badge: a bright downward chevron in the middle of the grille.
      polygon(
        metal,
        [
          [NOSE + 0.012, -0.05, 0.685],
          [NOSE + 0.012, 0.05, 0.685],
          [NOSE + 0.012, 0, 0.6],
        ],
        brightSilver,
        [NOSE - 1, 0, 0.65],
      );
      panel(metal, TAIL - 0.004, -0.2, 0.2, 0.6, 0.72, pale, -1);
      if (look.rack)
        for (const side of sides)
          quad(
            metal,
            [
              [-1.38, side * 0.5, ROOF + 0.06],
              [-0.1, side * 0.5, ROOF + 0.06],
              [-0.1, side * 0.56, ROOF + 0.06],
              [-1.38, side * 0.56, ROOF + 0.06],
            ],
            silver,
            [0, 0, 0],
          );
    }
  } else {
    // Far levels: the nose cap is the grille; lamps sit at its ends, tails at the corners.
    for (const side of sides) {
      panel(glow, NOSE + 0.005, side * 0.42, side * 0.68, 0.54, 0.7, head, 1);
      if (low) panel(glow, TAIL - 0.005, side * 0.44, side * 0.78, 0.6, 0.75, tail, -1);
    }
    if (low) {
      panel(rubber, NOSE + 0.01, -0.82, 0.82, 0.28, 0.45, plastic, 1);
      panel(rubber, TAIL - 0.01, -0.82, 0.82, 0.28, 0.45, plastic, -1);
    } else panel(glow, TAIL - 0.005, -0.78, 0.78, 0.6, 0.75, tail, -1);
  }
  // Retrofits: the grille's cyan strip at every level but the last; high adds
  // the charge ring and whatever rides on the roof.
  if (!lowest) panel(glow, NOSE + 0.012, -0.62, 0.62, 0.468, 0.486, led, 1);
  if (high) {
    sidePanel(glow, -0.826, -1.72, -1.62, 0.62, 0.72, ledRing);
    if (look.roof === 'box')
      b.add('rubber', box(1.0, 0.76, 0.18, plastic), place(-0.78, 0, ROOF + 0.075));
    else if (look.roof === 'pod')
      b.add('metal', box(0.18, 0.16, 0.06, pale), place(-0.12, 0, ROOF + 0.02));
    else if (look.roof === 'solar')
      quad(
        windows,
        [
          [-1.3, -0.43, ROOF + 0.09],
          [-0.22, -0.43, ROOF + 0.09],
          [-0.22, 0.43, ROOF + 0.09],
          [-1.3, 0.43, ROOF + 0.09],
        ],
        cell,
        [-0.76, 0, 0],
      );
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
export function wheelFar(mesh: MeshData, x: number, side: number, n: number, dy = 0): void {
  polygon(
    mesh,
    // A vertex at the bottom keeps the tyre on the road.
    Array.from({ length: n }, (_, i): Vec3 => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      return [x + WHEEL_R * Math.cos(a), side * (0.83 + dy), WHEEL_R + WHEEL_R * Math.sin(a)];
    }),
    tyre,
    [x, 0, WHEEL_R],
  );
}
/** Tyre, a painted steel disc and its hubcap: a full chrome cap or a small centre one. */
export function wheel(
  rubber: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  n: number,
  high: boolean,
  fullCaps: boolean,
  dy = 0,
): void {
  const y = side * (0.835 + dy);
  const p = (r: number, a: number, yy = y): Vec3 => [
    x + r * Math.cos(a),
    yy,
    WHEEL_R + r * Math.sin(a),
  ];
  const around = (r: number, yy: number, count = n): Vec3[] =>
    Array.from({ length: count }, (_, i) => p(r, -Math.PI / 2 + (i * 2 * Math.PI) / count, yy));
  polygon(rubber, around(WHEEL_R, y), tyre, [x, 0, WHEEL_R]);
  polygon(metal, around(0.19, y + side * 0.003), steel, [x, 0, WHEEL_R]);
  polygon(
    metal,
    around(fullCaps ? 0.15 : 0.08, y + side * 0.006, high ? 8 : 6),
    fullCaps ? silver : brightSilver,
    [x, 0, WHEEL_R],
  );
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const c = -Math.PI / 2 + ((i + 1) * 2 * Math.PI) / n;
    // The upper tread hides in the arch.
    if (high || Math.sin(a + Math.PI / n) < 0.5)
      quad(
        rubber,
        [
          p(WHEEL_R, a),
          p(WHEEL_R, c),
          p(WHEEL_R, c, side * (0.7 + dy)),
          p(WHEEL_R, a, side * (0.7 + dy)),
        ],
        tyre,
        [x, 0, WHEEL_R],
      );
  }
}

/** Close-up model: side panels are cut around the wheels, with real lamp units. */
function vektorUltra(seed: number, override?: Vec3): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const look = lookFor(seed, override);
  const paint = look.paint;
  const sides = [-1, 1] as const;
  const archR = 0.35;
  const archN = 10;
  const sideY = 0.82;
  const sill = 0.27;
  const crease = 0.76;
  const arch = (x: number, a: number, r = archR): [number, number] => [
    x + r * Math.cos(a),
    WHEEL_R + r * Math.sin(a),
  ];
  // Planar side panels with the wheel openings cut into their outline.
  const profile: [number, number][] = [[-1.78, sill]];
  for (const x of AXLES) {
    profile.push([x - archR, sill]);
    for (let i = 0; i <= archN; i++) profile.push(arch(x, Math.PI - (i * Math.PI) / archN));
    profile.push([x + archR, sill]);
  }
  profile.push([1.9, sill], [1.9, crease], [-1.78, crease]);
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
    for (const x of AXLES) {
      const archStart = body.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = Math.PI - (i * Math.PI) / archN;
        const c = Math.PI - ((i + 1) * Math.PI) / archN;
        const p = (r: number, angle: number, y: number): Vec3 => {
          const [px, z] = arch(x, angle, r);
          return [px, side * y, z];
        };
        // Black wheelhouse liner and the rolled, painted lip of the opening.
        quad(
          rubber,
          [p(archR, a, sideY), p(archR, c, sideY), p(archR, c, 0.62), p(archR, a, 0.62)],
          dark,
          [x, 0, WHEEL_R],
        );
        quad(
          body,
          [
            p(archR, a, sideY + 0.003),
            p(archR, c, sideY + 0.003),
            p(archR + 0.035, c, sideY + 0.016),
            p(archR + 0.035, a, sideY + 0.016),
          ],
          paint,
          [x, 0, WHEEL_R],
        );
      }
      smoothSurface(body, archStart, body.vertexCount);
      quad(
        rubber,
        [
          [x - 0.45, side * 0.79, sill],
          [x + 0.45, side * 0.79, sill],
          [x + 0.45, side * 0.79, crease],
          [x - 0.45, side * 0.79, crease],
        ],
        dark,
        [x, 0, WHEEL_R],
      );
      ultraWheel(rubber, metal, x, side, look.fullCaps, look.covers);
    }
  }

  // Shoulder: a sharp waist crease standing a few millimetres proud, then a
  // nearly flat deck. Sections run tail to nose.
  const sections: readonly (readonly [number, number, number])[] = [
    [TAIL, 0.72, 0.865],
    [-1.78, 0.82, 0.87],
    [-1.2, 0.82, 0.875],
    [0.6, 0.82, 0.875],
    [1.45, 0.82, 0.83],
    [1.9, 0.82, 0.795],
    [NOSE, 0.72, 0.785],
  ];
  const shoulder = ([x, w, z]: readonly [number, number, number], end: boolean): Vec3[] => {
    const lip = end ? 0 : 0.007;
    return [
      [x, -w, crease],
      [x, -w - lip, crease + 0.014],
      [x, -w + 0.025, z - 0.012],
      [x, -w * 0.5, z],
      [x, 0, z + 0.006],
      [x, w * 0.5, z],
      [x, w - 0.025, z - 0.012],
      [x, w + lip, crease + 0.014],
      [x, w, crease],
    ];
  };
  const rings = sections.map((s, i) => shoulder(s, i === 0 || i === sections.length - 1));
  const deckStart = body.vertexCount;
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [],
      c = rings[i + 1] ?? [];
    for (let j = 0; j + 1 < a.length; j++) {
      const p = a[j],
        q = a[j + 1],
        r = c[j + 1],
        t = c[j];
      if (p && q && r && t) quad(body, [p, q, r, t], paint, [0, 0, 0.6]);
    }
  }
  smoothSurface(body, deckStart, body.vertexCount);

  // Tail panel, the corners that join it to the sides, and the lip over the nose.
  for (const [x, z0, ring, inner] of [
    [TAIL, 0.44, rings[0], -1.78],
    [NOSE, 0.735, rings[rings.length - 1], 1.9],
  ] as const) {
    const direction = Math.sign(x);
    polygon(body, [[x, -0.72, z0], [x, 0.72, z0], ...(ring ?? []).slice(1, -1).reverse()], paint, [
      x - direction,
      0,
      0.6,
    ]);
    for (const side of sides)
      quad(
        body,
        [
          [inner, side * sideY, direction > 0 ? 0.46 : sill],
          [x, side * 0.72, direction > 0 ? 0.46 : sill],
          [x, side * 0.72, crease],
          [inner, side * sideY, crease],
        ],
        paint,
        [x - direction, 0, 0.6],
      );
  }

  // Glasshouse: painted shell, black seals, inset glass, a thick C-pillar.
  const roofStart = body.vertexCount;
  for (const side of sides) {
    quad(
      body,
      [
        sidePt(side, backX(0), 0),
        sidePt(side, frontX(0), 0),
        sidePt(side, frontX(1), 1),
        sidePt(side, backX(1), 1),
      ],
      paint,
      [0, 0, 1],
    );
    for (const outline of WINDOWS) {
      polygon(
        rubber,
        grow(outline, 0.022, 0.04).map(([x, h]) => sidePt(side, x, h, 0.003)),
        dark,
        [0, 0, 1],
      );
      polygon(
        windows,
        outline.map(([x, h]) => sidePt(side, x, h, 0.007)),
        glass,
        [0, 0, 1],
      );
    }
    // Black B-pillar cover, the window scraper, and the drip rail.
    quad(
      rubber,
      [
        sidePt(side, -0.46, 0.05, 0.006),
        sidePt(side, -0.37, 0.05, 0.006),
        sidePt(side, -0.37, 0.94, 0.006),
        sidePt(side, -0.46, 0.94, 0.006),
      ],
      dark,
      [0, 0, 1],
    );
    quad(
      rubber,
      [
        sidePt(side, -1.3, 0.0, 0.012),
        sidePt(side, frontX(0.02) - 0.04, 0.0, 0.012),
        sidePt(side, frontX(0.05) - 0.04, 0.05, 0.012),
        sidePt(side, -1.3, 0.05, 0.012),
      ],
      dark,
      [0, 0, 1],
    );
    quad(
      metal,
      [
        sidePt(side, backX(0.97), 0.965, 0.01),
        sidePt(side, frontX(0.97), 0.965, 0.01),
        sidePt(side, frontX(0.995), 0.995, 0.01),
        sidePt(side, backX(0.995), 0.995, 0.01),
      ],
      silver,
      [0, 0, 1],
    );
    // Crowned roof: the outer strip rolls up into a flat centre panel.
    quad(
      body,
      [
        sidePt(side, backX(1), 1),
        sidePt(side, frontX(1), 1),
        [frontX(1) - 0.02, side * 0.38, ROOF + 0.025],
        [backX(1) + 0.02, side * 0.38, ROOF + 0.025],
      ],
      paint,
      [0, 0, 0],
    );
    quad(
      body,
      [
        [backX(1) + 0.02, side * 0.38, ROOF + 0.025],
        [frontX(1) - 0.02, side * 0.38, ROOF + 0.025],
        [frontX(1) - 0.02, 0, ROOF + 0.032],
        [backX(1) + 0.02, 0, ROOF + 0.032],
      ],
      paint,
      [0, 0, 0],
    );
  }
  smoothSurface(body, roofStart, body.vertexCount, true);
  for (const end of [0, 1] as const) {
    const xAt = end === 1 ? frontX : backX;
    const direction = end === 1 ? 1 : -1;
    const screen = (u: number, h: number, out = 0): Vec3 => {
      const y = cabinY(h);
      return [xAt(h) + direction * out, -y + 2 * y * u, cabinZ(h)];
    };
    quad(body, [screen(0, 0), screen(1, 0), screen(1, 1), screen(0, 1)], paint, [0, 0, 1]);
    // Close the roof crown over the top edge of each screen.
    const rx = xAt(1) - direction * 0.02;
    polygon(
      body,
      [
        [xAt(1), -cabinY(1), ROOF],
        [rx, -0.38, ROOF + 0.025],
        [rx, 0, ROOF + 0.032],
        [rx, 0.38, ROOF + 0.025],
        [xAt(1), cabinY(1), ROOF],
      ],
      paint,
      [rx - direction, 0, ROOF - 0.5],
    );
    quad(
      rubber,
      [
        screen(0.03, 0.04, 0.002),
        screen(0.97, 0.04, 0.002),
        screen(0.97, 0.965, 0.002),
        screen(0.03, 0.965, 0.002),
      ],
      dark,
      [0, 0, 1],
    );
    quad(
      windows,
      [
        screen(0.055, 0.085, 0.005),
        screen(0.945, 0.085, 0.005),
        screen(0.945, 0.93, 0.005),
        screen(0.055, 0.93, 0.005),
      ],
      glass,
      [0, 0, 1],
    );
    // Wipers: two parked on the windscreen, one on the hatch.
    for (const u of end === 1 ? [0.14, 0.55] : [0.42])
      quad(
        rubber,
        [
          screen(u, 0.1, 0.012),
          screen(u + 0.3, 0.12, 0.012),
          screen(u + 0.3, 0.14, 0.012),
          screen(u, 0.125, 0.012),
        ],
        dark,
        [0, 0, 1],
      );
    if (end === 0 && look.display) {
      // A charge-state panel stuck inside the rear window: three lit segments.
      quad(
        rubber,
        [
          screen(0.66, 0.13, 0.008),
          screen(0.9, 0.13, 0.008),
          screen(0.9, 0.31, 0.008),
          screen(0.66, 0.31, 0.008),
        ],
        dark,
        [0, 0, 1],
      );
      for (let i = 0; i < 3; i++) {
        const u = 0.68 + 0.074 * i;
        quad(
          glow,
          [
            screen(u, 0.16, 0.01),
            screen(u + 0.062, 0.16, 0.01),
            screen(u + 0.062, 0.28, 0.01),
            screen(u, 0.28, 0.01),
          ],
          i < 2 ? status : statusDim,
          [0, 0, 1],
        );
      }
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
      [x - Math.sign(x), 0, 0.6],
    );
  };
  const plate = (x: number, z: number): void => {
    const direction = Math.sign(x);
    face(metal, x, -0.2, 0.2, z - 0.05, z + 0.05, pale);
    for (let i = 0; i < 6; i++) {
      const y = -0.15 + 0.06 * i;
      face(rubber, x + direction * 0.003, y - 0.014, y + 0.014, z - 0.022, z + 0.022, dark);
    }
  };

  // Face: the bonnet lip shades a full-width black grille. Square lamps in
  // bright bezels sit at its ends, three bars and the chevron between them.
  const gx = NOSE + 0.004;
  face(rubber, gx, -0.72, 0.72, 0.44, 0.735, dark);
  for (const side of sides) {
    // Lamp unit: chamfered chrome bezel, a recessed lens and a dark divider.
    const yc = side * 0.53,
      zc = 0.6;
    const bezel = (hw: number, hh: number, k: number, out: number): Vec3[] =>
      (
        [
          [-hw + k, -hh],
          [hw - k, -hh],
          [hw, -hh + k],
          [hw, hh - k],
          [hw - k, hh],
          [-hw + k, hh],
          [-hw, hh - k],
          [-hw, -hh + k],
        ] as const
      ).map(([dy, dz]): Vec3 => [gx + out, yc + dy, zc + dz]);
    const outer = bezel(0.135, 0.105, 0.025, 0.018),
      inner = bezel(0.112, 0.083, 0.02, 0.01),
      base = bezel(0.135, 0.105, 0.025, 0);
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8;
      const [b0, b1, o0, o1, i0, i1] = [base[i], base[j], outer[i], outer[j], inner[i], inner[j]];
      if (!b0 || !b1 || !o0 || !o1 || !i0 || !i1) continue;
      quad(metal, [b0, b1, o1, o0], silver, [gx - 0.3, yc, zc]);
      quad(metal, [o0, o1, i1, i0], brightSilver, [gx - 0.3, yc, zc]);
    }
    polygon(glow, bezel(0.112, 0.083, 0.02, 0.008), head, [gx - 1, yc, zc]);
    face(rubber, gx + 0.011, yc - 0.112, yc + 0.112, zc - 0.006, zc + 0.006, slat);
    // Wrapped amber indicator on the corner beside the lamp.
    const corner = (t: number, z: number): Vec3 => [
      1.9 + t * (NOSE - 1.9) + 0.003,
      side * (sideY - (sideY - 0.72) * t + 0.003),
      z,
    ];
    quad(
      glow,
      [corner(0.15, 0.52), corner(0.95, 0.52), corner(0.95, 0.68), corner(0.15, 0.68)],
      indicator(side),
      [1.5, 0, 0.6],
    );
    face(glow, gx + 0.003, side * 0.685, side * 0.715, 0.52, 0.68, indicator(side));
  }
  // Retrofit LED strip bolted across the grille under the lamps.
  addBox('rubber', [0.024, 1.36, 0.03], [gx + 0.012, 0, 0.47], dark);
  face(glow, gx + 0.025, -0.66, 0.66, 0.463, 0.477, led);
  // Three bright bars, each with a lit top face, and the chevron badge.
  for (const z of [0.53, 0.6, 0.67]) {
    face(metal, gx + 0.014, -0.37, 0.37, z - 0.012, z + 0.012, slat);
    quad(
      metal,
      [
        [gx, -0.37, z + 0.012],
        [gx + 0.014, -0.37, z + 0.012],
        [gx + 0.014, 0.37, z + 0.012],
        [gx, 0.37, z + 0.012],
      ],
      silver,
      [gx, 0, 0],
    );
  }
  {
    const tri = (s: number, out: number): Vec3[] => [
      [gx + out, -0.055 * s, 0.65 + 0.035 * s],
      [gx + out, 0.055 * s, 0.65 + 0.035 * s],
      [gx + out, 0, 0.65 - 0.06 * s],
    ];
    const outer = tri(1, 0.022),
      inner = tri(0.45, 0.024);
    polygon(rubber, tri(1.15, 0.019), dark, [gx - 1, 0, 0.62]);
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      const [o0, o1, i0, i1] = [outer[i], outer[j], inner[i], inner[j]];
      if (o0 && o1 && i0 && i1) quad(metal, [o0, o1, i1, i0], brightSilver, [gx - 1, 0, 0.62]);
    }
  }

  // Black plastic bumpers that wrap back to the wheel arches.
  for (const direction of [-1, 1] as const) {
    const x = direction > 0 ? NOSE + 0.03 : TAIL - 0.03;
    addBox('rubber', [0.12, 1.68, 0.19], [x, 0, 0.365], plastic, 0.025);
    addBox('rubber', [0.03, 1.5, 0.035], [x + direction * 0.06, 0, 0.32], dark);
    for (const side of sides) {
      const x0 = direction > 0 ? 1.6 : -1.58;
      addBox('rubber', [0.34, 0.035, 0.18], [x0 + direction * 0.17, side * 0.83, 0.365], plastic);
    }
    if (direction > 0) plate(x + direction * 0.061, 0.39);
  }
  for (const side of sides) {
    // Rear cluster: a dark housing with amber outside, ribbed red, reverse by the plate.
    const tx = TAIL - 0.004;
    face(rubber, tx, side * 0.36, side * 0.79, 0.57, 0.77, dark);
    face(glow, tx - 0.004, side * 0.665, side * 0.77, 0.59, 0.75, indicator(side));
    face(metal, tx - 0.002, side * 0.46, side * 0.655, 0.59, 0.75, red);
    for (let i = 0; i < 4; i++)
      face(glow, tx - 0.006, side * 0.47, side * 0.645, 0.6 + 0.04 * i, 0.625 + 0.04 * i, tail);
    face(glow, tx - 0.004, side * 0.38, side * 0.45, 0.59, 0.75, reverse);
    // Body hardware: rubbing strip, door seams, flush handles, mirror.
    addBox('rubber', [1.67, 0.025, 0.06], [0.015, side * 0.828, 0.56], plastic);
    for (const [x, z0] of [
      [0.6, sill + 0.05],
      [-0.42, sill + 0.05],
      [-1.1, 0.66],
    ] as const)
      quad(
        body,
        [
          [x, side * (sideY + 0.002), z0],
          [x + 0.01, side * (sideY + 0.002), z0],
          [x + 0.01, side * (sideY + 0.002), crease - 0.005],
          [x, side * (sideY + 0.002), crease - 0.005],
        ],
        look.seam,
        [0, 0, 0.6],
      );
    for (const x of [0.32, -0.62]) {
      addBox('rubber', [0.15, 0.02, 0.035], [x, side * 0.826, 0.7], dark);
      addBox('metal', [0.06, 0.01, 0.012], [x - 0.03, side * 0.837, 0.7], silver);
    }
    if (side < 0 && look.camera) {
      // A camera on a thin stalk instead of the mirror, with a small lit tell-tale.
      addBox('rubber', [0.03, 0.13, 0.02], [0.52, side * 0.86, 0.91], dark);
      addBox('rubber', [0.08, 0.04, 0.045], [0.5, side * 0.935, 0.93], plastic, 0.008);
      face(glow, 0.541, side * 0.925, side * 0.94, 0.94, 0.948, ledRing);
    } else {
      addBox('rubber', [0.06, 0.08, 0.03], [0.5, side * 0.82, 0.9], dark);
      addBox('rubber', [0.1, 0.04, 0.1], [0.5, side * 0.88, 0.97], plastic, 0.012);
    }
    // Side marker lights on the bumper ends: amber at the front, red at the back.
    for (const [x, p] of [
      [1.84, indicator(side)],
      [-1.84, tail],
    ] as const)
      quad(
        glow,
        [
          [x - 0.035, side * 0.849, 0.39],
          [x + 0.035, side * 0.849, 0.39],
          [x + 0.035, side * 0.849, 0.415],
          [x - 0.035, side * 0.849, 0.415],
        ],
        p,
        [x, 0, 0.4],
      );
    addBox('glow', [0.05, 0.006, 0.025], [1.68, side * 0.823, 0.68], indicator(side));
    // Bolt-on charge socket where the filler cap used to be: a steel housing,
    // a lit ring round the socket, and a black conduit taking the cable under the sill.
    if (side < 0) {
      const sx = -1.67,
        sz = 0.67,
        sy = side * 0.852;
      addBox('metal', [0.17, 0.03, 0.15], [sx, side * 0.835, sz], steel, 0.006);
      const ring = (r: number, yy: number): Vec3[] =>
        Array.from({ length: 8 }, (_, i): Vec3 => {
          const a = (i * Math.PI) / 4 + Math.PI / 8;
          return [sx + r * Math.cos(a), yy, sz + r * Math.sin(a)];
        });
      const outer = ring(0.05, sy),
        inner = ring(0.036, sy);
      for (let i = 0; i < 8; i++) {
        const j = (i + 1) % 8;
        const [o0, o1, i0, i1] = [outer[i], outer[j], inner[i], inner[j]];
        if (o0 && o1 && i0 && i1) quad(glow, [o0, o1, i1, i0], ledRing, [sx, 0, sz]);
      }
      polygon(rubber, ring(0.036, sy + side * 0.001), dark, [sx, 0, sz]);
      addBox('rubber', [0.035, 0.022, 0.15], [sx + 0.03, side * 0.834, 0.53], dark);
    }
    quad(
      rubber,
      [
        [-0.85, side * (sideY + 0.002), sill],
        [0.88, side * (sideY + 0.002), sill],
        [0.88, side * (sideY + 0.002), sill + 0.03],
        [-0.85, side * (sideY + 0.002), sill + 0.03],
      ],
      dark,
      [0, 0, 0.6],
    );
  }
  // Plate recess between the rear lamps, and the hatch handle over it.
  face(rubber, TAIL - 0.002, -0.23, 0.23, 0.58, 0.76, dark);
  plate(TAIL - 0.006, 0.67);
  addBox('metal', [0.02, 0.2, 0.025], [TAIL - 0.01, 0, 0.8], brightSilver);
  if (look.rack)
    for (const side of sides)
      b.add(
        'metal',
        solidTube(
          [
            [-1.42, side * 0.5, ROOF + 0.02],
            [-1.32, side * 0.52, ROOF + 0.06],
            [-0.15, side * 0.52, ROOF + 0.06],
            [-0.05, side * 0.5, ROOF + 0.02],
          ],
          0.018,
          silver,
          5,
        ),
      );
  const top = ROOF + 0.06 + 0.018;
  if (look.rack)
    for (const x of [-1.22, -0.3]) addBox('metal', [0.035, 1.1, 0.022], [x, 0, top + 0.004], steel);
  if (look.roof === 'box') {
    // A plain black cargo pod strapped to the crossbars.
    addBox('rubber', [1.05, 0.78, 0.19], [-0.78, 0, top + 0.11], plastic, 0.045);
    addBox('rubber', [0.9, 0.79, 0.012], [-0.78, 0, top + 0.12], dark);
  } else if (look.roof === 'solar') {
    // A rooftop solar panel on the crossbars: steel frame, dark cells, a junction box.
    addBox('metal', [1.1, 0.88, 0.024], [-0.76, 0, top + 0.03], steel);
    const z = top + 0.043;
    quad(
      windows,
      [
        [-1.29, -0.42, z],
        [-0.23, -0.42, z],
        [-0.23, 0.42, z],
        [-1.29, 0.42, z],
      ],
      cell,
      [-0.76, 0, 0],
    );
    for (const x of [-1.025, -0.76, -0.495])
      quad(
        metal,
        [
          [x - 0.006, -0.42, z + 0.001],
          [x + 0.006, -0.42, z + 0.001],
          [x + 0.006, 0.42, z + 0.001],
          [x - 0.006, 0.42, z + 0.001],
        ],
        silver,
        [x, 0, 0],
      );
    addBox('rubber', [0.1, 0.07, 0.04], [-0.17, 0.3, top + 0.03], dark);
  } else if (look.roof === 'pod') {
    // Sensor pod: a black base plate and a pale puck dome with a cyan tell-tale,
    // and a whip antenna at the back of the roof.
    const px = -0.12;
    addBox('rubber', [0.34, 0.28, 0.025], [px, 0, ROOF + 0.044], plastic, 0.008);
    b.add(
      'metal',
      solidTube(
        [
          [px, 0, ROOF + 0.055],
          [px, 0, ROOF + 0.12],
        ],
        0.1,
        pale,
        8,
      ),
    );
    polygon(
      metal,
      Array.from({ length: 8 }, (_, i): Vec3 => {
        const a = (i * Math.PI) / 4;
        return [px + 0.1 * Math.cos(a), 0.1 * Math.sin(a), ROOF + 0.12];
      }),
      pale,
      [px, 0, ROOF],
    );
    face(glow, px + 0.171, -0.06, 0.06, ROOF + 0.04, ROOF + 0.05, led);
    addBox('rubber', [0.012, 0.012, 0.3], [-1.32, 0.3, ROOF + 0.17], dark);
  }
  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

/** Painted steel wheel: dished disc, vent holes and a domed or full chrome cap. */
export function ultraWheel(
  rubber: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  fullCaps: boolean,
  covers: boolean,
  dy = 0,
): void {
  const n = 16,
    y = side * (0.815 + dy),
    z = WHEEL_R;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  const lip = y + side * 0.002;
  const well = y - side * 0.014;
  const disc = y - side * 0.006;
  const treadStart = rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      rubber,
      [
        p(WHEEL_R, a),
        p(WHEEL_R, c),
        p(WHEEL_R, c, side * (0.66 + dy)),
        p(WHEEL_R, a, side * (0.66 + dy)),
      ],
      tyre,
      [x, 0, z],
    );
  }
  smoothSurface(rubber, treadStart, rubber.vertexCount);
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    // Sidewall bulges a touch past the rim; the rim lip drops into the dish.
    quad(rubber, [p(WHEEL_R, a), p(WHEEL_R, c), p(0.2, c, lip), p(0.2, a, lip)], tyre, [x, 0, z]);
    quad(metal, [p(0.2, a, lip), p(0.2, c, lip), p(0.175, c, well), p(0.175, a, well)], silver, [
      x,
      0,
      z,
    ]);
    quad(metal, [p(0.175, a, well), p(0.175, c, well), p(0.12, c, disc), p(0.12, a, disc)], steel, [
      x,
      0,
      z,
    ]);
  }
  if (covers) {
    // A flat aero cover bolted over the rim: a few slots, bolt heads, a dark hub.
    const cy = lip + side * 0.004;
    polygon(
      metal,
      Array.from({ length: n }, (_, i) => p(0.19, (i * 2 * Math.PI) / n, cy)),
      fullCaps ? pale : silver,
      [x, 0, z],
    );
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      quad(
        rubber,
        [
          p(0.09, a - 0.2, cy + side * 0.001),
          p(0.16, a - 0.13, cy + side * 0.001),
          p(0.16, a + 0.13, cy + side * 0.001),
          p(0.09, a + 0.2, cy + side * 0.001),
        ],
        dark,
        [x, 0, z],
      );
      polygon(
        metal,
        Array.from({ length: 3 }, (_, k) => {
          const c = (k * 2 * Math.PI) / 3;
          const [bx, , bz] = p(0.165, a + Math.PI / 4, cy);
          return [bx + 0.008 * Math.cos(c), cy + side * 0.002, bz + 0.008 * Math.sin(c)] as Vec3;
        }),
        steel,
        [x, 0, z],
      );
    }
    polygon(
      rubber,
      Array.from({ length: 6 }, (_, i) => p(0.035, (i * Math.PI) / 3, cy + side * 0.001)),
      dark,
      [x, 0, z],
    );
    return;
  }
  // Vent holes in the disc.
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + 0.3;
    quad(
      rubber,
      [
        p(0.135, a - 0.17, well),
        p(0.165, a - 0.12, well),
        p(0.165, a + 0.12, well),
        p(0.135, a + 0.17, well),
      ],
      dark,
      [x, 0, z],
    );
  }
  const cap = fullCaps ? 0.165 : 0.1;
  polygon(
    metal,
    Array.from({ length: n }, (_, i) => p(0.12, (i * 2 * Math.PI) / n, disc)),
    steel,
    [x, 0, z],
  );
  // Domed cap: a sloped ring and a flat face with a dark centre.
  const m = 12;
  for (let i = 0; i < m; i++) {
    const a = (i * 2 * Math.PI) / m,
      c = ((i + 1) * 2 * Math.PI) / m;
    quad(
      metal,
      [
        p(cap, a, disc + side * 0.006),
        p(cap, c, disc + side * 0.006),
        p(cap * 0.6, c, disc + side * 0.026),
        p(cap * 0.6, a, disc + side * 0.026),
      ],
      brightSilver,
      [x, 0, z],
    );
  }
  polygon(
    metal,
    Array.from({ length: m }, (_, i) => p(cap * 0.6, (i * 2 * Math.PI) / m, disc + side * 0.026)),
    silver,
    [x, 0, z],
  );
  polygon(
    rubber,
    Array.from({ length: 6 }, (_, i) => p(0.025, (i * Math.PI) / 3, disc + side * 0.028)),
    dark,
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
    if (roofOnly && ((originals[p + 2] ?? 0) < 0.5 || (mesh.positions[p + 2] ?? 0) < ROOF - 0.001))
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

/** Each pane is a quad; gently bowed normals suggest shallow curved glass. */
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
      const along = dx * nx + dy * ny + dz * nz;
      const x = nx + 0.045 * (dx - along * nx),
        y = ny + 0.045 * (dy - along * ny),
        z = nz + 0.045 * (dz - along * nz);
      const length = Math.hypot(x, y, z);
      mesh.normals[k] = x / length;
      mesh.normals[k + 1] = y / length;
      mesh.normals[k + 2] = z / length;
    }
  }
}
