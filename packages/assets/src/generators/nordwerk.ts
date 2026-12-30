import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { CarLamp } from './car.ts';
import { solidTube } from './vehicle-tube.ts';
import type { CarDetail } from './car.ts';

const color = (hex: number): Paint => ({ color: srgb(hex) });
const dark = color(0x15181c);
const trim = color(0x22262b);
const tyre = color(0x0f1113);
const silver = color(0xa7b3b6);
const bright = color(0xdde7e8);
const graphite = color(0x4b5257);
const glass = color(0x3d5f6e);
const lensRed = color(0x4a0d16);
const pale = color(0xc9d2cf);
const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});
const roofPale = color(0xd6d4cb);
const roofDark = color(0x2a2e33);
/** The light-line: a cool-white running line, always on. */
const lineWhite = lamp(0xcfe6ff, 1.8);
const sensorCyan = lamp(0x7fe6ff, 0.9);
const head = lamp(0xdceeff, 2.8, CarLamp.head);
const band = lamp(0xeaf4ff, 3.4, CarLamp.head);
const tail = lamp(0xff1a30, 2.3, CarLamp.tail);
const reverse = lamp(0xffffff, 0.12, CarLamp.reverse);
const indicator = (side: number): Paint =>
  lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight);
const sides = [-1, 1] as const;

/** Muted Nordic paints: forest, navy, steel blue, sand, off-white, graphite, ochre, petrol, sage. */
const PAINTS = [
  0x6f8797, 0x2e4a3c, 0xb3a684, 0x223552, 0xcfccc0, 0x9a7934, 0x2b585c, 0x3b4046, 0x69715a,
] as const;

/** The seeded palette's base body colours, linear, as the vertex colours use them. */
export function nordwerkPaints(): readonly Vec3[] {
  return PAINTS.map(srgb);
}

/** What a variant may change in the seeded look (the police estate drops the roof fittings). */
export type NordwerkFit = Partial<Omit<Look, 'paint' | 'seam'>>;

interface Look {
  /**
   * Leave off minor trim (door rubbing strips, the mid section of a low body,
   * the nose band and lamp pairs far away), so a variant can add its own
   * fittings inside the triangle budget.
   */
  readonly spare: boolean;
  /** Roof rails: every estate has them, a variant may leave them off. */
  readonly roofRails: boolean;
  readonly paint: Paint;
  /** Darker paint for shut lines. */
  readonly seam: Paint;
  readonly rails: Paint;
  readonly rim: Paint;
  readonly crossbars: boolean;
  readonly sensor: boolean;
  /** A dark lower body band, as on the plainer trims. */
  readonly cladding: boolean;
  /** The roof's own colour: the body's, or a contrasting second tone. */
  readonly roof: Paint;
  /** Flat aero covers over the wheels. */
  readonly aero: boolean;
  /** A roof box on the crossbars. */
  readonly box: boolean;
  /** Camera wings in place of the mirrors. */
  readonly wings: boolean;
}

function lookOf(seed: number, override?: Vec3, fit?: NordwerkFit): Look {
  const r = new Random(seed);
  const s = Math.trunc(seed);
  const base = srgb(PAINTS[((((s - 1) * 5) % PAINTS.length) + PAINTS.length) % PAINTS.length] ?? 0);
  const shade = r.range(0.9, 1.1);
  const warm = r.range(-0.012, 0.012);
  const c: Vec3 = [base[0] * shade + warm, base[1] * shade, base[2] * shade - warm];
  const rails = r.chance(0.5) ? silver : trim;
  const rim = r.chance(0.7) ? silver : graphite;
  const crossbars = r.chance(0.4);
  const sensor = r.chance(0.35);
  const cladding = r.chance(0.35);
  // Pale cars get a graphite roof, darker ones an off-white one.
  const paleBody = c[0] + c[1] + c[2] > 1;
  const twoTone = r.chance(0.35);
  const aero = r.chance(0.45);
  const box = r.chance(0.3);
  // An override (the game's white, tinted per car) replaces the body paint
  // only: the seeded choices above, the second roof tone among them, stand.
  const body = override ?? c;
  return {
    roofRails: true,
    spare: false,
    paint: { color: body },
    seam: { color: [body[0] * 0.55, body[1] * 0.55, body[2] * 0.55] },
    rails,
    rim,
    crossbars: crossbars || box,
    // The sensor bar is the near-future fit: most cars have one.
    sensor: sensor || r.chance(0.5),
    cladding,
    roof: twoTone ? (paleBody ? roofDark : roofPale) : { color: override ?? c },
    aero,
    box,
    wings: r.chance(0.4),
    ...fit,
  };
}

// The glasshouse: h runs from the waist (0) to the roof (1). The sides lean in
// a little, the windscreen is raked and the tailgate nearly upright.
const WAIST = 0.94;
const ROOF = 0.545;
const frontX = (h: number): number => 1.06 - 0.64 * h;
const backX = (h: number): number => -2.36 + 0.05 * h;
const cab = (side: number, x: number, h: number, out = 0): Vec3 => [
  x,
  side * (0.82 - 0.12 * h + out),
  WAIST + ROOF * h,
];
/** A point on the windscreen (t = 1) or tailgate (t = 0), u across from -1 to 1. */
const screenAt = (t: number, u: number, h: number, out = 0): Vec3 => {
  const x = t === 1 ? frontX(h) : backX(h);
  // Out along the screen's normal, roughly: the rake is shallow at the back.
  const ox = t === 1 ? out * 0.62 : -out;
  const oz = t === 1 ? out * 0.78 : 0;
  return [x + ox, u * (0.82 - 0.12 * h), WAIST + ROOF * h + oz];
};

/**
 * A Volvo- and Saab-minded estate: upright, glassy, with lamps up the D-pillars. Faces +X.
 * `override`, when given, is the body paint's exact vertex colour (linear), so
 * the game can draw white cars and tint each one; nothing else changes.
 */
export function nordwerk(
  detail: CarDetail | 'ultra',
  seed = 1,
  override?: Vec3,
  fit?: NordwerkFit,
): AssetBuild {
  if (detail === 'ultra') return nordwerkUltra(seed, override, fit);
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const look = lookOf(seed, override, fit);
  const paint = look.paint;
  const high = detail === 'high';
  const near = high || detail === 'standard';
  const lowest = detail === 'lowest';

  // Body shell: chamfered sections, lower and narrower at the nose.
  const sections: readonly (readonly [number, number, number])[] = high
    ? [
        [-2.4, 0.8, 0.93],
        [-2.3, 0.88, 0.95],
        [1.0, 0.88, 0.95],
        [1.95, 0.88, 0.9],
        [2.3, 0.86, 0.86],
        [2.4, 0.79, 0.83],
      ]
    : near
      ? [
          [-2.4, 0.84, 0.94],
          [1.0, 0.88, 0.95],
          [2.05, 0.88, 0.89],
          [2.4, 0.82, 0.84],
        ]
      : lowest || look.spare
        ? [
            [-2.4, 0.86, 0.94],
            [2.4, 0.86, 0.86],
          ]
        : [
            [-2.4, 0.86, 0.94],
            [1.0, 0.88, 0.95],
            [2.4, 0.84, 0.84],
          ];
  const ring = ([x, w, top]: readonly [number, number, number]): Vec3[] =>
    near
      ? [
          [x, -w * 0.9, 0.3],
          [x, -w, 0.4],
          [x, -w, top - 0.09],
          [x, -w * 0.9, top],
          [x, w * 0.9, top],
          [x, w, top - 0.09],
          [x, w, 0.4],
          [x, w * 0.9, 0.3],
        ]
      : [
          [x, -w, 0.3],
          [x, -w, top],
          [x, w, top],
          [x, w, 0.3],
        ];
  const rings = sections.map(ring);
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
  polygon(body, rings[0] ?? [], paint, [3, 0, 0.6]);
  polygon(body, rings.at(-1) ?? [], paint, [-3, 0, 0.6]);

  // Glasshouse: tall, nearly the full length, with a long flat roof.
  const top = (side: number, x: number): Vec3 => cab(side, x, 1);
  for (const side of sides) {
    const corners = [
      cab(side, backX(0), 0),
      cab(side, frontX(0), 0),
      cab(side, frontX(1), 1),
      cab(side, backX(1), 1),
    ];
    if (near) {
      quad(body, corners, paint, [0, 0, 1]);
      // Dark A-to-C band with thin pillars, then the painted D-pillar.
      quad(
        rubber,
        [
          cab(side, -2.16, 0.08, 0.004),
          cab(side, frontX(0.08) - 0.05, 0.08, 0.004),
          cab(side, frontX(0.93) - 0.05, 0.93, 0.004),
          cab(side, -2.16, 0.93, 0.004),
        ],
        dark,
        [0, 0, 1],
      );
      for (const [x0, x1] of high
        ? ([
            [-0.2, 2],
            [-1.23, -0.27],
            [-2.12, -1.3],
          ] as const)
        : ([
            [-0.2, 2],
            [-2.12, -0.28],
          ] as const)) {
        quad(
          windows,
          [
            cab(side, x0, 0.11, 0.008),
            cab(side, Math.min(x1, frontX(0.11) - 0.08), 0.11, 0.008),
            cab(side, Math.min(x1, frontX(0.9) - 0.08), 0.9, 0.008),
            cab(side, x0, 0.9, 0.008),
          ],
          glass,
          [0, 0, 1],
        );
      }
      // Tail lamps run up the D-pillar's edge.
      quad(
        glow,
        [
          cab(side, backX(0.02) + 0.005, 0.02, 0.006),
          cab(side, backX(0.02) + 0.075, 0.02, 0.006),
          cab(side, backX(0.78) + 0.075, 0.78, 0.006),
          cab(side, backX(0.78) + 0.005, 0.78, 0.006),
        ],
        tail,
        [0, 0, 1],
      );
    } else quad(windows, corners, glass, [0, 0, 1]);
  }
  quad(
    body,
    [top(-1, backX(1)), top(-1, frontX(1)), top(1, frontX(1)), top(1, backX(1))],
    look.roof,
    [0, 0, 0],
  );
  for (const t of [0, 1]) {
    quad(
      windows,
      [screenAt(t, -1, 0), screenAt(t, 1, 0), screenAt(t, 1, 1), screenAt(t, -1, 1)],
      glass,
      [0, 0, 1],
    );
  }
  if (near) {
    // The tailgate glass sits between the lamp columns; paint fills round it.
    const tg = (u: number, h: number, out = 0): Vec3 => screenAt(0, u, h, out);
    quad(
      body,
      [tg(-1, 0, 0.003), tg(1, 0, 0.003), tg(1, 1, 0.003), tg(-1, 1, 0.003)],
      paint,
      [0, 0, 1],
    );
    quad(
      windows,
      [
        tg(-0.72, 0.12, 0.006),
        tg(0.72, 0.12, 0.006),
        tg(0.74, 0.92, 0.006),
        tg(-0.74, 0.92, 0.006),
      ],
      glass,
      [0, 0, 1],
    );
    // Roof rails: a top and an outer face each.
    for (const side of look.roofRails ? sides : []) {
      const y0 = side * 0.56,
        y1 = side * 0.6;
      quad(
        metal,
        [
          [-2.15, y0, 1.54],
          [0.2, y0, 1.54],
          [0.2, y1, 1.54],
          [-2.15, y1, 1.54],
        ],
        look.rails,
        [0, 0, 0],
      );
      quad(
        metal,
        [
          [-2.2, y1, 1.485],
          [0.25, y1, 1.485],
          [0.2, y1, 1.54],
          [-2.15, y1, 1.54],
        ],
        look.rails,
        [0, 0, 1.49],
      );
    }
  }

  // Wheels, outside the shell.
  for (const side of sides)
    for (const x of AXLES) {
      if (near) wheel(rubber, metal, x, side, high ? 10 : 6, high, look.rim);
      else wheelFar(rubber, x, side, lowest ? 4 : 6);
      if (high) {
        // A dark arch liner reads as an opening round the tyre.
        const arch = (r: number, a: number): Vec3 => [
          x + r * Math.cos(a),
          side * 0.885,
          WHEEL_Z + r * Math.sin(a),
        ];
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 4,
            c = ((i + 1) * Math.PI) / 4;
          quad(rubber, [arch(0.345, a), arch(0.345, c), arch(0.4, c), arch(0.4, a)], dark, [
            x,
            0,
            WHEEL_Z,
          ]);
        }
      }
    }

  // The face: a full-width dark band holding the grille and square lamps,
  // with a light line across its top. Same places at every level.
  const face = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
  ): void => {
    const d = Math.sign(x);
    quad(
      mesh,
      [
        [x, y0, z0],
        [x, y1, z0],
        [x, y1, z1],
        [x, y0, z1],
      ],
      p,
      [x - d, 0, (z0 + z1) / 2],
    );
  };
  const nose = lowest ? 2.402 : 2.405;
  if (near) {
    face(rubber, nose, -0.78, 0.78, 0.57, 0.79, dark);
    face(metal, nose + 0.004, -0.42, 0.42, 0.59, 0.77, silver);
    face(rubber, nose + 0.008, -0.39, 0.39, 0.605, 0.755, dark);
    for (let i = 0; i < (high ? 4 : 2); i++) {
      const z = high ? 0.625 + i * 0.033 : 0.64 + i * 0.05;
      face(metal, nose + 0.01, -0.39, 0.39, z, z + 0.012, silver);
    }
    face(glow, nose + 0.006, -0.74, 0.74, 0.772, 0.786, band);
    // The light-line along the foot of the band, and its partner linking the
    // tail columns across the tailgate.
    if (high) face(glow, nose + 0.006, -0.4, 0.4, 0.575, 0.585, lineWhite);
    face(glow, -2.409, -0.6, 0.6, 0.895, 0.91, tail);
    if (high) {
      const tg = (u: number, h: number): Vec3 => screenAt(0, u, h, 0.012);
      quad(glow, [tg(-0.3, 0.935), tg(0.3, 0.935), tg(0.3, 0.96), tg(-0.3, 0.96)], tail, [0, 0, 1]);
      if (look.sensor) {
        slab(rubber, 0, 0.12, -0.6, 0.6, 1.54, 1.585, trim);
        face(glow, 0.124, -0.45, 0.45, 1.555, 1.57, sensorCyan);
      }
    }
    // Rear: tall lamp columns on both corners, from the bumper to the roof.
    for (const side of sides) {
      face(metal, nose + 0.004, side * 0.46, side * 0.75, 0.6, 0.76, silver);
      face(glow, nose + 0.008, side * 0.48, side * 0.73, 0.615, 0.745, head);
      face(glow, nose + 0.004, side * 0.755, side * 0.79, 0.6, 0.75, indicator(side));
      const tx = -2.405;
      face(rubber, tx, side * 0.6, side * 0.8, 0.5, 0.94, lensRed);
      face(glow, tx - 0.004, side * 0.62, side * 0.78, 0.6, 0.93, tail);
      face(glow, tx - 0.004, side * 0.62, side * 0.78, 0.52, 0.58, reverse);
      const col = (u: number, h: number, out: number): Vec3 => screenAt(0, u, h, out);
      const u0 = side * 0.76,
        u1 = side;
      quad(
        rubber,
        [col(u0, 0, 0.008), col(u1, 0, 0.008), col(u1, 0.8, 0.008), col(u0, 0.8, 0.008)],
        lensRed,
        [0, 0, 1],
      );
      quad(
        glow,
        [
          col(u0 + side * 0.02, 0.02, 0.012),
          col(u1 - side * 0.01, 0.02, 0.012),
          col(u1 - side * 0.01, 0.62, 0.012),
          col(u0 + side * 0.02, 0.62, 0.012),
        ],
        tail,
        [0, 0, 1],
      );
      quad(
        glow,
        [
          col(u0 + side * 0.02, 0.65, 0.012),
          col(u1 - side * 0.01, 0.65, 0.012),
          col(u1 - side * 0.01, 0.78, 0.012),
          col(u0 + side * 0.02, 0.78, 0.012),
        ],
        indicator(side),
        [0, 0, 1],
      );
    }
    // Big safety bumpers and the plates.
    for (const [x, d] of [
      [2.4, 1],
      [-2.4, -1],
    ] as const) {
      face(rubber, x + d * 0.09, -0.84, 0.84, 0.34, 0.52, trim);
      quad(
        rubber,
        [
          [x, -0.84, 0.52],
          [x + d * 0.09, -0.84, 0.52],
          [x + d * 0.09, 0.84, 0.52],
          [x, 0.84, 0.52],
        ],
        trim,
        [x, 0, 0],
      );
      face(metal, x + d * 0.094, -0.84, 0.84, 0.47, 0.5, silver);
      face(metal, x + d * 0.094, -0.21, 0.21, 0.36, 0.45, pale);
      if (high)
        for (const side of sides)
          quad(
            rubber,
            [
              [x, side * 0.84, 0.34],
              [x + d * 0.09, side * 0.84, 0.34],
              [x + d * 0.09, side * 0.84, 0.52],
              [x, side * 0.84, 0.52],
            ],
            trim,
            [x, 0, 0.43],
          );
    }
    for (const side of sides) {
      // A rubbing strip down the doors and a squared-off mirror.
      const y = side * 0.884;
      if (!look.spare)
        quad(
          rubber,
          [
            [-2.2, y, 0.55],
            [2.2, y, 0.55],
            [2.2, y, 0.61],
            [-2.2, y, 0.61],
          ],
          trim,
          [0, 0, 0.6],
        );
      quad(
        rubber,
        [
          [0.82, side * 0.8, 0.99],
          [0.98, side * 0.8, 0.99],
          [0.96, side * 0.97, 1.0],
          [0.84, side * 0.97, 1.0],
        ],
        dark,
        [0.9, 0, 0.9],
      );
      quad(
        rubber,
        [
          [0.84, side * 0.97, 1.0],
          [0.96, side * 0.97, 1.0],
          [0.95, side * 0.97, 1.1],
          [0.85, side * 0.97, 1.1],
        ],
        dark,
        [0.9, 0, 1.05],
      );
      if (high && look.cladding)
        quad(
          rubber,
          [
            [-2.3, side * 0.883, 0.3],
            [2.3, side * 0.883, 0.3],
            [2.3, side * 0.883, 0.38],
            [-2.3, side * 0.883, 0.38],
          ],
          trim,
          [0, 0, 0.6],
        );
    }
  } else {
    // Far away: the band and the columns alone.
    if (look.spare && lowest) {
      face(glow, nose, -0.78, 0.78, 0.58, 0.77, head);
      face(glow, -2.402, -0.84, 0.84, 0.5, 0.94, tail);
    } else face(rubber, nose, -0.4, 0.4, 0.57, 0.78, dark);
    for (const side of look.spare && lowest ? [] : sides) {
      face(glow, nose, side * 0.45, side * 0.78, 0.58, 0.77, head);
      face(glow, -2.402, side * 0.6, side * 0.84, 0.5, 0.94, tail);
      const col = (u: number, h: number): Vec3 => screenAt(0, u, h, 0.01);
      if (!lowest)
        quad(
          glow,
          [col(side * 0.76, 0), col(side, 0), col(side, 0.78), col(side * 0.76, 0.78)],
          tail,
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

const AXLES = [-1.42, 1.38] as const;
const WHEEL_Z = 0.335;
const WHEEL_R = 0.335;

function polygon(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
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
function quad(mesh: MeshData, points: readonly Vec3[], paint: Paint, centre: Vec3): void {
  polygon(mesh, points, paint, centre);
}

function wheelFar(mesh: MeshData, x: number, side: number, n: number): void {
  if (n === 4) {
    // A square, standing on the road.
    const r = WHEEL_R * 0.9;
    quad(
      mesh,
      [
        [x - r, side * 0.87, 0],
        [x + r, side * 0.87, 0],
        [x + r, side * 0.87, 2 * r],
        [x - r, side * 0.87, 2 * r],
      ],
      tyre,
      [x, 0, r],
    );
    return;
  }
  polygon(
    mesh,
    Array.from({ length: n }, (_, i): Vec3 => [
      x + WHEEL_R * Math.cos(((i + 0.5) * 2 * Math.PI) / n),
      side * 0.87,
      WHEEL_Z + WHEEL_R * Math.sin(((i + 0.5) * 2 * Math.PI) / n),
    ]),
    tyre,
    [x, 0, WHEEL_Z],
  );
}
function wheel(
  mesh: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  n: number,
  high: boolean,
  rim: Paint,
): void {
  const y = side * 0.89;
  const p = (r: number, a: number, yy = y): Vec3 => [
    x + r * Math.cos(a),
    yy,
    WHEEL_Z + r * Math.sin(a),
  ];
  polygon(
    mesh,
    Array.from({ length: n }, (_, i) => p(WHEEL_R, ((i * 4 - n) * Math.PI) / (2 * n))),
    tyre,
    [x, 0, WHEEL_Z],
  );
  polygon(
    metal,
    Array.from({ length: n }, (_, i) => p(0.22, (i * 2 * Math.PI) / n, y + side * 0.004)),
    rim,
    [x, 0, WHEEL_Z],
  );
  for (let i = 0; i < n; i++) {
    const a = ((i * 4 - n) * Math.PI) / (2 * n);
    const c = (((i + 1) * 4 - n) * Math.PI) / (2 * n);
    // The upper tread hides in the arch.
    if (!(Math.sin((a + c) / 2) > 0.5) || high)
      quad(
        mesh,
        [p(WHEEL_R, a), p(WHEEL_R, c), p(WHEEL_R, c, side * 0.74), p(WHEEL_R, a, side * 0.74)],
        tyre,
        [x, 0, WHEEL_Z],
      );
  }
  if (high)
    polygon(
      metal,
      Array.from({ length: 5 }, (_, i) => p(0.06, (i * 2 * Math.PI) / 5, y + side * 0.008)),
      dark,
      [x, 0, WHEEL_Z],
    );
}

/** Close-up model: side panels cut round the wheels, real lamp units and seals. */
function nordwerkUltra(seed: number, override?: Vec3, fit?: NordwerkFit): AssetBuild {
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const look = lookOf(seed, override, fit);
  const paint = look.paint;
  const sideY = 0.88;
  const sill = 0.27;
  const belt = 0.84;
  const archR = 0.405;
  const archN = 10;
  const end = 2.28;
  const tip = 2.36;
  const arch = (x: number, a: number, r = archR): [number, number] => [
    x + r * Math.cos(a),
    WHEEL_Z + r * Math.sin(a),
  ];

  // Flat side panels with the wheel openings cut into their outline.
  const profile: [number, number][] = [[-end, sill]];
  for (const x of AXLES) {
    profile.push([x - archR, sill]);
    for (let i = 0; i <= archN; i++) profile.push(arch(x, Math.PI - (i * Math.PI) / archN));
    profile.push([x + archR, sill]);
  }
  profile.push([end, sill], [end, belt], [-end, belt]);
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
      const p = (r: number, angle: number, y: number): Vec3 => {
        const [px, z] = arch(x, angle, r);
        return [px, side * y, z];
      };
      for (let i = 0; i < archN; i++) {
        const a = Math.PI - (i * Math.PI) / archN;
        const c = Math.PI - ((i + 1) * Math.PI) / archN;
        quad(
          rubber,
          [p(archR, a, sideY), p(archR, c, sideY), p(archR, c, 0.68), p(archR, a, 0.68)],
          dark,
          [x, 0, WHEEL_Z],
        );
        // A squared, slightly flared lip: the safe, solid stance.
        quad(
          body,
          [
            p(archR, a, sideY + 0.003),
            p(archR, c, sideY + 0.003),
            p(archR + 0.05, c, sideY + 0.024),
            p(archR + 0.05, a, sideY + 0.024),
          ],
          paint,
          [x, 0, WHEEL_Z],
        );
      }
      smoothSurface(body, archStart, body.vertexCount);
      quad(
        rubber,
        [
          [x - 0.55, side * 0.86, sill],
          [x + 0.55, side * 0.86, sill],
          [x + 0.55, side * 0.86, belt],
          [x - 0.55, side * 0.86, belt],
        ],
        dark,
        [x, 0, WHEEL_Z],
      );
      ultraWheel(rubber, metal, x, side, look.rim, look.aero);
    }
  }

  // Shoulder: a crisp, square crease rolling into a flat deck. The bonnet
  // drops and narrows a little to the nose.
  const sections: readonly (readonly [number, number, number])[] = [
    [-tip, 0.8, 0.95],
    [-end, sideY, 0.955],
    [-1.2, sideY, 0.958],
    [1.02, sideY, 0.955],
    [1.6, sideY, 0.93],
    [2.0, sideY, 0.9],
    [end, sideY, 0.87],
    [tip, 0.8, 0.85],
  ];
  const shoulder = ([x, w, z]: readonly [number, number, number]): Vec3[] => [
    [x, -w, belt],
    [x, -w * 0.99, z - 0.055],
    [x, -w * 0.93, z - 0.012],
    [x, -w * 0.5, z],
    [x, 0, z + 0.01],
    [x, w * 0.5, z],
    [x, w * 0.93, z - 0.012],
    [x, w * 0.99, z - 0.055],
    [x, w, belt],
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
  // End faces and chamfered corners.
  for (const d of [-1, 1] as const) {
    const ring = rings[d < 0 ? 0 : rings.length - 1] ?? [];
    const x = d * tip;
    const bottom = d < 0 ? 0.36 : 0.36;
    polygon(
      body,
      [[x, -0.8, bottom] as Vec3, ...ring.map(([, y, z]): Vec3 => [x, y, z]), [x, 0.8, bottom]],
      paint,
      [0, 0, 0.6],
    );
    for (const side of sides)
      quad(
        body,
        [
          [d * end, side * sideY, sill],
          [x, side * 0.8, bottom],
          [x, side * 0.8, belt],
          [d * end, side * sideY, belt],
        ],
        paint,
        [0, 0, 0.6],
      );
  }

  // Glasshouse: painted shell, dark seals, inset glass.
  const roofStart = body.vertexCount;
  for (const side of sides) {
    quad(
      body,
      [
        cab(side, backX(0), 0),
        cab(side, frontX(0), 0),
        cab(side, frontX(1), 1),
        cab(side, backX(1), 1),
      ],
      paint,
      [0, 0, 1],
    );
    quad(
      body,
      [
        cab(side, backX(1), 1),
        cab(side, frontX(1), 1),
        [frontX(1), side * 0.4, 1.5],
        [backX(1), side * 0.4, 1.5],
      ],
      look.roof,
      [0, 0, 0],
    );
    quad(
      body,
      [
        [backX(1), side * 0.4, 1.5],
        [frontX(1), side * 0.4, 1.5],
        [frontX(1), 0, 1.505],
        [backX(1), 0, 1.505],
      ],
      look.roof,
      [0, 0, 0],
    );
  }
  smoothSurface(body, roofStart, body.vertexCount, true);
  for (const side of sides) {
    // One dark band from the A- to the C-pillar: thin black pillars between big panes.
    quad(
      rubber,
      [
        cab(side, -2.17, 0.06, 0.003),
        cab(side, frontX(0.06) - 0.05, 0.06, 0.003),
        cab(side, frontX(0.95) - 0.05, 0.95, 0.003),
        cab(side, -2.17, 0.95, 0.003),
      ],
      dark,
      [0, 0, 1],
    );
    for (const [x0, x1] of [
      [-0.16, 2],
      [-1.22, -0.225],
      [-2.14, -1.285],
    ] as const) {
      const fx = (h: number): number => Math.min(x1, frontX(h) - 0.085);
      quad(
        windows,
        [
          cab(side, x0, 0.1, 0.007),
          cab(side, fx(0.1), 0.1, 0.007),
          cab(side, fx(0.91), 0.91, 0.007),
          cab(side, x0, 0.91, 0.007),
        ],
        glass,
        [0, 0, 1],
      );
    }
    // Bright waist trim and a drip rail along the roof edge.
    for (const [h0, h1] of [
      [0.02, 0.045],
      [0.965, 0.985],
    ] as const)
      quad(
        metal,
        [
          cab(side, backX(h0) + 0.2, h0, 0.009),
          cab(side, frontX(h0) - 0.04, h0, 0.009),
          cab(side, frontX(h1) - 0.04, h1, 0.009),
          cab(side, backX(h1) + 0.2, h1, 0.009),
        ],
        h0 < 0.5 ? silver : trim,
        [0, 0, 1],
      );
    // The D-pillar lamp wraps round onto the side.
    quad(
      rubber,
      [
        cab(side, backX(0.03), 0.03, 0.004),
        cab(side, backX(0.03) + 0.1, 0.03, 0.004),
        cab(side, backX(0.8) + 0.1, 0.8, 0.004),
        cab(side, backX(0.8), 0.8, 0.004),
      ],
      lensRed,
      [0, 0, 1],
    );
    quad(
      glow,
      [
        cab(side, backX(0.05) + 0.003, 0.05, 0.008),
        cab(side, backX(0.05) + 0.085, 0.05, 0.008),
        cab(side, backX(0.6) + 0.085, 0.6, 0.008),
        cab(side, backX(0.6) + 0.003, 0.6, 0.008),
      ],
      tail,
      [0, 0, 1],
    );
  }
  // Windscreen and tailgate.
  for (const t of [0, 1]) {
    const s = (u: number, h: number, out = 0): Vec3 => screenAt(t, u, h, out);
    quad(body, [s(-1, 0), s(1, 0), s(1, 1), s(-1, 1)], paint, [0, 0, 1]);
    const roofX = t === 0 ? backX(1) : frontX(1);
    polygon(
      body,
      [
        [roofX, -0.7, WAIST + ROOF],
        [roofX, -0.4, 1.5],
        [roofX, 0, 1.505],
        [roofX, 0.4, 1.5],
        [roofX, 0.7, WAIST + ROOF],
      ],
      look.roof,
      [roofX + (t === 0 ? 1 : -1), 0, 1.44],
    );
    const w = t === 1 ? 0.95 : 0.72;
    quad(
      rubber,
      [s(-w, 0.05, 0.003), s(w, 0.05, 0.003), s(w, 0.96, 0.003), s(-w, 0.96, 0.003)],
      dark,
      [0, 0, 1],
    );
    const g = w - 0.035;
    quad(
      windows,
      [s(-g, 0.09, 0.007), s(g, 0.09, 0.007), s(g, 0.92, 0.007), s(-g, 0.92, 0.007)],
      glass,
      [0, 0, 1],
    );
    if (t === 1) {
      // Two wipers parked low on the screen.
      for (const u of [-0.75, 0.05])
        quad(
          rubber,
          [
            s(u, 0.08, 0.012),
            s(u + 0.62, 0.08, 0.012),
            s(u + 0.63, 0.105, 0.012),
            s(u, 0.105, 0.012),
          ],
          dark,
          [0, 0, 1],
        );
    } else {
      // The estate's rear wiper and a spoiler lip over the tailgate.
      quad(
        rubber,
        [s(-0.04, 0.12, 0.012), s(0.0, 0.12, 0.012), s(-0.5, 0.42, 0.012), s(-0.54, 0.4, 0.012)],
        dark,
        [0, 0, 1],
      );
      quad(
        rubber,
        [
          [backX(1), -0.62, WAIST + ROOF + 0.012],
          [backX(1), 0.62, WAIST + ROOF + 0.012],
          [backX(1) - 0.07, 0.62, WAIST + ROOF - 0.015],
          [backX(1) - 0.07, -0.62, WAIST + ROOF - 0.015],
        ],
        trim,
        [backX(1) + 0.3, 0, 1.2],
      );
    }
  }
  curveGlassNormals(windows);

  // Rear: tall lamp units climb both corners from the bumper to the roof,
  // each a dark housing with tail, indicator and reversing sections.
  for (const side of sides) {
    const col = (u: number, h: number, out: number): Vec3 => screenAt(0, u, h, out);
    const u0 = side * 0.74,
      u1 = side;
    quad(
      rubber,
      [col(u0, 0.0, 0.004), col(u1, 0.0, 0.004), col(u1, 0.82, 0.004), col(u0, 0.82, 0.004)],
      lensRed,
      [0, 0, 1],
    );
    const lens = (h0: number, h1: number, p: Paint): void => {
      quad(
        glow,
        [
          col(u0 + side * 0.03, h0, 0.008),
          col(u1 - side * 0.015, h0, 0.008),
          col(u1 - side * 0.015, h1, 0.008),
          col(u0 + side * 0.03, h1, 0.008),
        ],
        p,
        [0, 0, 1],
      );
    };
    lens(0.02, 0.3, tail);
    lens(0.32, 0.6, tail);
    lens(0.62, 0.79, indicator(side));
    // Below the waist the unit continues down the body corner.
    const x = -tip - 0.004;
    const yIn = side * 0.6,
      yOut = side * 0.8;
    const flat = (
      mesh: MeshData,
      y0: number,
      y1: number,
      z0: number,
      z1: number,
      p: Paint,
      o: number,
    ): void => {
      quad(
        mesh,
        [
          [x - o, y0, z0],
          [x - o, y1, z0],
          [x - o, y1, z1],
          [x - o, y0, z1],
        ],
        p,
        [0, 0, 0.7],
      );
    };
    flat(rubber, yIn, yOut, 0.54, 0.95, lensRed, 0);
    flat(glow, yIn + side * 0.02, yOut - side * 0.012, 0.74, 0.93, tail, 0.004);
    flat(glow, yIn + side * 0.02, yOut - side * 0.012, 0.64, 0.72, tail, 0.004);
    flat(glow, yIn + side * 0.02, yOut - side * 0.012, 0.56, 0.62, reverse, 0.004);
  }
  // Tailgate: a chrome handle bar, a recessed plate and the brand bar.
  const back = -tip - 0.004;
  const rearFlat = (
    mesh: MeshData,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
    o: number,
  ): void => {
    quad(
      mesh,
      [
        [back - o, y0, z0],
        [back - o, y1, z0],
        [back - o, y1, z1],
        [back - o, y0, z1],
      ],
      p,
      [0, 0, 0.7],
    );
  };
  rearFlat(rubber, -0.56, 0.56, 0.86, 0.9, trim, 0);
  // The rear light-line runs across the tailgate between the corner units.
  rearFlat(rubber, -0.6, 0.6, 0.905, 0.93, lensRed, 0);
  rearFlat(glow, -0.6, 0.6, 0.911, 0.924, tail, 0.004);
  {
    // High-level brake light set into the spoiler's sloping top.
    const lip = (t: number, y: number): Vec3 => [
      backX(1) - 0.07 * t - 0.0011,
      y,
      WAIST + ROOF + 0.012 - 0.027 * t + 0.0028,
    ];
    quad(glow, [lip(0.3, -0.3), lip(0.3, 0.3), lip(0.85, 0.3), lip(0.85, -0.3)], tail, [
      backX(1) + 0.3,
      0,
      1.2,
    ]);
  }
  rearFlat(metal, -0.5, 0.5, 0.872, 0.884, bright, 0.003);
  rearFlat(rubber, -0.25, 0.25, 0.6, 0.74, dark, 0);
  rearFlat(metal, -0.22, 0.22, 0.62, 0.72, pale, 0.004);
  plateMarks(rubber, back - 0.008, 0.67, -1);
  // Front plate goes on the bumper below.

  // Bumpers: deep, squared rubber with a satin graphite strip along the top
  // edge. Not chrome: a metal strip here mirrors the sky as a lit-looking line.
  for (const d of [-1, 1] as const) {
    const x0 = d * tip,
      x1 = d * (tip + 0.11);
    const z0 = 0.33,
      z1 = 0.53;
    slab(rubber, x0, x1, -0.86, 0.86, z0, z1, trim);
    quad(
      rubber,
      [
        [x0, -0.86, z1 + 0.003],
        [x1 + d * 0.003, -0.86, z1 + 0.003],
        [x1 + d * 0.003, 0.86, z1 + 0.003],
        [x0, 0.86, z1 + 0.003],
      ],
      trim,
      [x0, 0, 0],
    );
    quad(
      rubber,
      [
        [x1 + d * 0.003, -0.86, z1 - 0.045],
        [x1 + d * 0.003, 0.86, z1 - 0.045],
        [x1 + d * 0.003, 0.86, z1 + 0.003],
        [x1 + d * 0.003, -0.86, z1 + 0.003],
      ],
      graphite,
      [0, 0, z1],
    );
    // Wrap-around ends hug the corners.
    for (const side of sides) slab(rubber, d * end, x0, side * 0.82, side * 0.905, z0, z1, trim);
  }

  // The face: a full-width dark lamp band, square lamps in chrome bezels,
  // amber corners, a wide slatted grille and a light line across the top.
  const nx = tip + 0.004;
  const front = (
    mesh: MeshData,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
    o: number,
  ): void => {
    quad(
      mesh,
      [
        [nx + o, y0, z0],
        [nx + o, y1, z0],
        [nx + o, y1, z1],
        [nx + o, y0, z1],
      ],
      p,
      [0, 0, 0.7],
    );
  };
  front(rubber, -0.8, 0.8, 0.565, 0.8, dark, 0);
  front(glow, -0.75, 0.75, 0.776, 0.79, band, 0.004);
  // The light-line: a thin cool-white running line along the band's foot.
  front(glow, -0.76, 0.76, 0.573, 0.581, lineWhite, 0.004);
  for (const side of sides) {
    // Headlamp: bezel ring standing proud, a main lens and an inner high beam.
    const yc = side * 0.6,
      zc = 0.675,
      hw = 0.155,
      hh = 0.085;
    const rect = (inset: number, o: number): Vec3[] => [
      [nx + o, yc - hw + inset, zc - hh + inset],
      [nx + o, yc + hw - inset, zc - hh + inset],
      [nx + o, yc + hw - inset, zc + hh - inset],
      [nx + o, yc - hw + inset, zc + hh - inset],
    ];
    frame(metal, rect(0, 0.002), rect(0, 0.026), silver, [nx - 0.3, yc, zc]);
    frame(metal, rect(0, 0.026), rect(0.018, 0.02), bright, [nx - 0.3, yc, zc]);
    const lensAt = (y0: number, y1: number, p: Paint): void => {
      quad(
        glow,
        [
          [nx + 0.012, y0, zc - hh + 0.022],
          [nx + 0.012, y1, zc - hh + 0.022],
          [nx + 0.012, y1, zc + hh - 0.022],
          [nx + 0.012, y0, zc + hh - 0.022],
        ],
        p,
        [0, 0, 0.7],
      );
    };
    const yi = yc - side * (hw - 0.022),
      yo = yc + side * (hw - 0.022),
      split = yc - side * 0.04;
    lensAt(yi, split - side * 0.008, head);
    lensAt(split, yo, head);
    // Indicator: on the face beside the lamp and wrapped round the corner.
    front(glow, side * 0.765, side * 0.795, 0.59, 0.755, indicator(side), 0.004);
    quad(
      glow,
      [
        [end + 0.006, side * (sideY + 0.004), 0.59],
        [tip + 0.004, side * 0.805, 0.59],
        [tip + 0.004, side * 0.805, 0.755],
        [end + 0.006, side * (sideY + 0.004), 0.755],
      ],
      indicator(side),
      [0, 0, 0.67],
    );
  }
  // Grille: proud chrome surround, deep dark field, five horizontal bars and
  // a centre spine carrying a small pale brand badge (no real marque).
  {
    const gw = 0.4,
      z0 = 0.585,
      z1 = 0.765;
    const rect = (inset: number, o: number): Vec3[] => [
      [nx + o, -gw + inset, z0 + inset],
      [nx + o, gw - inset, z0 + inset],
      [nx + o, gw - inset, z1 - inset],
      [nx + o, -gw + inset, z1 - inset],
    ];
    frame(metal, rect(0, 0.002), rect(0, 0.03), silver, [nx - 0.3, 0, 0.675]);
    frame(metal, rect(0, 0.03), rect(0.02, 0.024), bright, [nx - 0.3, 0, 0.675]);
    front(rubber, -gw + 0.02, gw - 0.02, z0 + 0.02, z1 - 0.02, slatDark, 0.006);
    for (let i = 0; i < 5; i++) {
      const z = z0 + 0.036 + i * 0.026;
      slatBar(metal, nx + 0.006, nx + 0.02, -gw + 0.02, gw - 0.02, z, z + 0.01, silver);
    }
    slatBar(metal, nx + 0.006, nx + 0.024, -0.012, 0.012, z0 + 0.02, z1 - 0.02, bright);
    slatBar(metal, nx + 0.024, nx + 0.03, -0.045, 0.045, 0.648, 0.702, pale);
  }
  // Bonnet lip and the front plate on the bumper.
  front(metal, -0.2, 0.2, 0.37, 0.47, pale, 0.11 + 0.004);
  plateMarks(rubber, nx + 0.118, 0.42, 1);
  front(rubber, -0.55, 0.55, 0.335, 0.35, dark, 0.112);

  // Sides: rubbing strip, shut lines, handles, mirrors, charge flap.
  for (const side of sides) {
    const y = side * (sideY + 0.002);
    slab(
      rubber,
      -end + 0.05,
      end - 0.05,
      side * sideY,
      side * (sideY + 0.03),
      0.55,
      0.61,
      trim,
      side,
    );
    quad(
      metal,
      [
        [-end + 0.05, side * (sideY + 0.031), 0.575],
        [end - 0.05, side * (sideY + 0.031), 0.575],
        [end - 0.05, side * (sideY + 0.031), 0.585],
        [-end + 0.05, side * (sideY + 0.031), 0.585],
      ],
      silver,
      [0, 0, 0.58],
    );
    for (const x of [-1.25, -0.19, 0.96]) {
      quad(
        body,
        [
          [x, y, sill + 0.02],
          [x + 0.008, y, sill + 0.02],
          [x + 0.008, y, belt],
          [x, y, belt],
        ],
        look.seam,
        [0, 0, 0.6],
      );
    }
    if (look.cladding)
      quad(
        rubber,
        [
          [-0.98, y, sill],
          [0.98, y, sill],
          [0.98, y, sill + 0.1],
          [-0.98, y, sill + 0.1],
        ],
        trim,
        [0, 0, 0.6],
      );
    // Pull handles set into the doors, under the waist.
    for (const x of [-0.5, 0.58])
      slab(metal, x, x + 0.16, side * sideY, side * (sideY + 0.018), 0.76, 0.785, bright, side);
    if (look.wings) {
      // Camera wing: a slim aerofoil arm, a pod with a rear-facing lens and
      // an amber repeater at its tip.
      slab(rubber, 0.8, 0.92, side * (sideY - 0.08), side * (sideY + 0.07), 1.0, 1.03, dark, side);
      slab(rubber, 0.78, 0.94, side * (sideY + 0.07), side * (sideY + 0.13), 0.985, 1.045, dark);
      quad(
        windows,
        [
          [0.776, side * (sideY + 0.08), 0.995],
          [0.776, side * (sideY + 0.12), 0.995],
          [0.776, side * (sideY + 0.12), 1.035],
          [0.776, side * (sideY + 0.08), 1.035],
        ],
        glass,
        [0.9, side * (sideY + 0.1), 1.015],
      );
      quad(
        glow,
        [
          [0.8, side * (sideY + 0.134), 0.995],
          [0.92, side * (sideY + 0.134), 0.995],
          [0.92, side * (sideY + 0.134), 1.012],
          [0.8, side * (sideY + 0.134), 1.012],
        ],
        indicator(side),
        [0.86, 0, 1.0],
      );
    } else {
      // Square mirror on a tapered arm.
      b.add(
        'rubber',
        solidTube(
          [
            [0.9, side * 0.79, 0.985],
            [0.88, side * 0.86, 1.0],
            [0.86, side * 0.9, 1.02],
          ],
          0.018,
          dark,
          5,
        ),
      );
      slab(rubber, 0.78, 0.9, side * 0.89, side * 1.03, 0.97, 1.12, dark, side);
      quad(
        windows,
        [
          [0.776, side * 0.9, 0.985],
          [0.776, side * 1.02, 0.985],
          [0.776, side * 1.02, 1.105],
          [0.776, side * 0.9, 1.105],
        ],
        glass,
        [0.9, side * 0.96, 1.04],
      );
    }
    // Safety: lit side markers at the four corners and a reflective strip
    // along each sill.
    const at = side * (sideY + 0.004);
    for (const [x0, x1, p] of [
      [2.02, 2.14, marker],
      [-2.16, -2.04, markerRed],
    ] as const)
      quad(
        glow,
        [
          [x0, at, 0.68],
          [x1, at, 0.68],
          [x1, at, 0.71],
          [x0, at, 0.71],
        ],
        p,
        [0, 0, 0.7],
      );
    const sy = side * (sideY + 0.006);
    quad(
      metal,
      [
        [-0.96, sy, sill + 0.035],
        [0.92, sy, sill + 0.035],
        [0.92, sy, sill + 0.05],
        [-0.96, sy, sill + 0.05],
      ],
      reflector,
      [0, 0, 0.6],
    );
    // Electric retrofit: a flush charge flap on the left front wing, its
    // shut line dark and a cyan ring lit round the socket.
    if (side > 0) {
      const y = side * (sideY + 0.003);
      const rim = (inset: number, yy: number): Vec3[] => [
        [1.74 + inset, yy, 0.69 + inset],
        [1.94 - inset, yy, 0.69 + inset],
        [1.94 - inset, yy, 0.81 - inset],
        [1.74 + inset, yy, 0.81 - inset],
      ];
      frame(rubber, rim(0, y), rim(0.008, y), dark, [1.84, 0, 0.75]);
      quad(body, rim(0.008, y), paint, [1.84, 0, 0.75]);
      const ring = (r: number, i: number): Vec3 => {
        const a = (i * Math.PI) / 4;
        return [1.84 + r * Math.cos(a), side * (sideY + 0.006), 0.75 + r * Math.sin(a)];
      };
      for (let i = 0; i < 8; i++)
        quad(
          glow,
          [ring(0.034, i), ring(0.034, i + 1), ring(0.024, i + 1), ring(0.024, i)],
          sensorCyan,
          [1.84, 0, 0.75],
        );
    }
  }

  // Roof rails on four feet, crossbars on some, a sensor bar across the
  // rails' front feet and a roof box on some estates.
  for (const side of look.roofRails ? sides : []) {
    const y = side * 0.58;
    b.add(
      'metal',
      solidTube(
        [
          [-2.2, y, 1.5],
          [-2.1, y, 1.555],
          [0.12, y, 1.555],
          [0.24, y, 1.502],
        ],
        0.017,
        look.rails,
        5,
      ),
    );
    for (const x of [-2.16, 0.2])
      slab(rubber, x - 0.05, x + 0.05, y - 0.025, y + 0.025, 1.495, 1.53, trim);
  }
  if (look.crossbars)
    for (const x of [-1.5, -0.35])
      b.add(
        'metal',
        solidTube(
          [
            [x, -0.6, 1.56],
            [x, 0.6, 1.56],
          ],
          0.014,
          trim,
          4,
        ),
      );
  if (look.sensor) {
    // A slim bar clamped to the rails: dark aerofoil, a cyan sensor window
    // and a low lidar puck in its middle.
    slab(rubber, -0.02, 0.13, -0.6, 0.6, 1.545, 1.585, trim);
    quad(
      glow,
      [
        [0.134, -0.48, 1.556],
        [0.134, 0.48, 1.556],
        [0.134, 0.48, 1.572],
        [0.134, -0.48, 1.572],
      ],
      sensorCyan,
      [0, 0, 1.56],
    );
    const puck = (r: number, i: number, z: number): Vec3 => {
      const a = (i * Math.PI) / 4;
      return [0.055 + r * Math.cos(a), r * Math.sin(a), z];
    };
    for (let i = 0; i < 8; i++)
      quad(
        rubber,
        [
          puck(0.06, i, 1.585),
          puck(0.06, i + 1, 1.585),
          puck(0.052, i + 1, 1.63),
          puck(0.052, i, 1.63),
        ],
        dark,
        [0.055, 0, 1.6],
      );
    polygon(
      metal,
      Array.from({ length: 8 }, (_, i) => puck(0.052, i, 1.63)),
      graphite,
      [0.055, 0, 1.5],
    );
  }
  if (look.box) {
    // Roof box: a tapered, chamfered shell on the crossbars.
    const boxRing = (x: number, w: number, z0: number, z1: number): Vec3[] => [
      [x, -w, z0],
      [x, -w - 0.03, z0 + 0.06],
      [x, -w + 0.02, z1 - 0.02],
      [x, -w + 0.1, z1],
      [x, w - 0.1, z1],
      [x, w - 0.02, z1 - 0.02],
      [x, w + 0.03, z0 + 0.06],
      [x, w, z0],
    ];
    const boxRings = [
      boxRing(-1.78, 0.32, 1.6, 1.74),
      boxRing(-1.68, 0.4, 1.578, 1.82),
      boxRing(-0.32, 0.4, 1.578, 1.82),
      boxRing(-0.12, 0.33, 1.6, 1.74),
    ];
    const boxStart = rubber.vertexCount;
    for (let i = 0; i + 1 < boxRings.length; i++) {
      const r0 = boxRings[i] ?? [],
        r1 = boxRings[i + 1] ?? [];
      for (let j = 0; j + 1 < r0.length; j++) {
        const p0 = r0[j],
          p1 = r0[j + 1],
          p2 = r1[j + 1],
          p3 = r1[j];
        if (p0 && p1 && p2 && p3) quad(rubber, [p0, p1, p2, p3], boxGrey, [-0.95, 0, 1.69]);
      }
    }
    smoothSurface(rubber, boxStart, rubber.vertexCount);
    polygon(rubber, boxRings[0] ?? [], boxGrey, [-0.95, 0, 1.69]);
    polygon(rubber, boxRings.at(-1) ?? [], boxGrey, [-0.95, 0, 1.69]);
    for (const side of sides)
      quad(
        metal,
        [
          [-1.6, side * 0.415, 1.66],
          [-0.4, side * 0.415, 1.66],
          [-0.4, side * 0.415, 1.672],
          [-1.6, side * 0.415, 1.672],
        ],
        silver,
        [-0.95, 0, 1.69],
      );
  }

  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

const slatDark = color(0x0b0d10);
const aeroPale = color(0xc2cbcd);
const reflector = color(0xe2e8e6);
const boxGrey = color(0x2c3136);
const marker = lamp(0xffa32d, 0.5);
const markerRed = lamp(0xff1a30, 0.6);

/** A box without its bottom; `side` drops the face against the body (+1 or -1 in y). */
function slab(
  mesh: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
  side = 0,
): void {
  const [ax, bx] = x0 < x1 ? [x0, x1] : [x1, x0];
  const [ay, by] = y0 < y1 ? [y0, y1] : [y1, y0];
  const c: Vec3 = [(ax + bx) / 2, (ay + by) / 2, (z0 + z1) / 2];
  quad(
    mesh,
    [
      [ax, ay, z1],
      [bx, ay, z1],
      [bx, by, z1],
      [ax, by, z1],
    ],
    p,
    c,
  );
  for (const x of [ax, bx])
    quad(
      mesh,
      [
        [x, ay, z0],
        [x, by, z0],
        [x, by, z1],
        [x, ay, z1],
      ],
      p,
      c,
    );
  for (const [y, s] of [
    [ay, -1],
    [by, 1],
  ] as const)
    if (s !== -side)
      quad(
        mesh,
        [
          [ax, y, z0],
          [bx, y, z0],
          [bx, y, z1],
          [ax, y, z1],
        ],
        p,
        c,
      );
}

/** One horizontal (or vertical) bar standing out of a +X face. */
function slatBar(
  mesh: MeshData,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  p: Paint,
): void {
  const c: Vec3 = [x0, (y0 + y1) / 2, (z0 + z1) / 2];
  quad(
    mesh,
    [
      [x1, y0, z0],
      [x1, y1, z0],
      [x1, y1, z1],
      [x1, y0, z1],
    ],
    p,
    c,
  );
  quad(
    mesh,
    [
      [x0, y0, z1],
      [x1, y0, z1],
      [x1, y1, z1],
      [x0, y1, z1],
    ],
    p,
    c,
  );
}

/** A ring of quads joining two loops of four points: a bezel or surround. */
function frame(
  mesh: MeshData,
  a: readonly Vec3[],
  c: readonly Vec3[],
  p: Paint,
  centre: Vec3,
): void {
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    const p0 = a[i],
      p1 = a[j],
      p2 = c[j],
      p3 = c[i];
    if (p0 && p1 && p2 && p3) quad(mesh, [p0, p1, p2, p3], p, centre);
  }
}

/** A plate's characters: dark blocks, no real country or code. */
function plateMarks(rubber: MeshData, x: number, z: number, d: number): void {
  for (let i = 0; i < 6; i++) {
    const y = -0.15 + 0.06 * i;
    quad(
      rubber,
      [
        [x, y - 0.016, z - 0.022],
        [x, y + 0.016, z - 0.022],
        [x, y + 0.016, z + 0.022],
        [x, y - 0.016, z + 0.022],
      ],
      dark,
      [x - d, 0, z],
    );
  }
}

function ultraWheel(
  rubber: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  rim: Paint,
  aero: boolean,
): void {
  const n = 16,
    y = side * 0.875,
    z = WHEEL_Z;
  const p = (r: number, a: number, yy = y): Vec3 => [x + r * Math.cos(a), yy, z + r * Math.sin(a)];
  // A flat, dished "turbine" disc: a bright lip, a face sunk behind it with
  // six dark cooling slots, and a centre cap.
  const lip = y + side * 0.002;
  const face = y - side * 0.016;
  const treadStart = rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      rubber,
      [p(WHEEL_R, a), p(WHEEL_R, c), p(WHEEL_R, c, side * 0.7), p(WHEEL_R, a, side * 0.7)],
      tyre,
      [x, 0, z],
    );
  }
  smoothSurface(rubber, treadStart, rubber.vertexCount);
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    // Sidewall bulges a touch past the rim lip.
    quad(
      rubber,
      [
        p(WHEEL_R - 0.01, a, y + side * 0.006),
        p(WHEEL_R - 0.01, c, y + side * 0.006),
        p(0.235, c),
        p(0.235, a),
      ],
      tyre,
      [x, 0, z],
    );
    quad(
      rubber,
      [
        p(WHEEL_R, a),
        p(WHEEL_R, c),
        p(WHEEL_R - 0.01, c, y + side * 0.006),
        p(WHEEL_R - 0.01, a, y + side * 0.006),
      ],
      tyre,
      [x, 0, z],
    );
    quad(
      metal,
      [p(0.235, a, lip), p(0.235, c, lip), p(0.205, c, face), p(0.205, a, face)],
      bright,
      [x, 0, z],
    );
  }
  if (aero) {
    // A flush aero cover: a shallow pale dome over the rim, three dark
    // vents and a graphite centre.
    const dome = y + side * 0.001;
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n,
        c = ((i + 1) * 2 * Math.PI) / n;
      quad(
        metal,
        [p(0.215, a, face), p(0.215, c, face), p(0.075, c, dome), p(0.075, a, dome)],
        aeroPale,
        [x, -side, z],
      );
    }
    polygon(
      metal,
      Array.from({ length: 8 }, (_, i) => p(0.075, (i * Math.PI) / 4, dome)),
      graphite,
      [x, -side, z],
    );
    for (let i = 0; i < 3; i++) {
      const a = (i * 2 * Math.PI) / 3 + 0.5;
      const at = (r: number, da: number): Vec3 => {
        const k = (r - 0.075) / 0.14;
        return p(r, a + da, dome + (face - dome) * k + side * 0.003);
      };
      quad(rubber, [at(0.11, -0.12), at(0.19, -0.08), at(0.19, 0.08), at(0.11, 0.12)], dark, [
        x,
        -side,
        z,
      ]);
    }
    return;
  }
  polygon(
    metal,
    Array.from({ length: n }, (_, i) => p(0.205, (i * 2 * Math.PI) / n, face)),
    rim,
    [x, 0, z],
  );
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 + 0.3;
    const q = (r: number, da: number): Vec3 => p(r, a + da, face + side * 0.002);
    quad(rubber, [q(0.1, -0.2), q(0.18, -0.2), q(0.18, 0.2), q(0.1, 0.2)], dark, [x, 0, z]);
  }
  polygon(
    metal,
    Array.from({ length: 8 }, (_, i) => p(0.055, (i * Math.PI) / 4, face + side * 0.01)),
    silver,
    [x, 0, z],
  );
}

/** Average adjoining face normals only inside an explicitly selected surface. */
function smoothSurface(mesh: MeshData, start: number, end: number, roofOnly = false): void {
  const groups = new Map<string, number[]>();
  const originals = mesh.normals.slice();
  for (let i = start; i < end; i++) {
    const p = i * 3;
    if (roofOnly && ((originals[p + 2] ?? 0) < 0.5 || (mesh.positions[p + 2] ?? 0) < 1.48))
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
