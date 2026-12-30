import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { CarDetail } from './car.ts';
import { disc, polygon, quad } from './kroner.ts';
import { nordwerk } from './nordwerk.ts';
import { solidTube } from './vehicle-tube.ts';

const color = (hex: number): Paint => ({ color: srgb(hex) });
const dark = color(0x15181c);
const graphite = color(0x30363b);
const steel = color(0x7c878c);
const lampGlow = (hex: number, strength: number): Paint => ({ color: light(hex, strength) });
const beacon = lampGlow(0x2a62ff, 3.4);
const beaconHot = lampGlow(0x5a8cff, 4.2);
const spot = lampGlow(0xeef6ff, 3);
const followMe = lampGlow(0xffb02e, 1.7);

/**
 * Patrol liveries: the body, and a band pattern in two colours. Fictional
 * Baltic force: a deep blue with reflective yellow (or hi-vis lime).
 */
interface Scheme {
  readonly blue: Paint;
  readonly yellow: Paint;
  readonly white: Paint;
}
const SCHEMES: readonly Scheme[] = [
  { blue: color(0x1d4f94), yellow: color(0xe6c92e), white: color(0xe9eeee) },
  { blue: color(0x1a3a6e), yellow: color(0xc6d92f), white: color(0xe9eeee) },
];

/** Body paints: off-white and silver, the force's two fleet colours. */
const BODY_HEX = [0xdde1de, 0xb0b9bd] as const;

/** Fittings a seed picks, so cars in the fleet differ. */
interface Fit {
  readonly scheme: Scheme;
  readonly body: Vec3;
  readonly pushBar: boolean;
  readonly spots: boolean;
  /** Whip antennas on the roof: lateral positions. */
  readonly whips: readonly number[];
  readonly fin: boolean;
  /** Which way the follow-me chevrons point (rear view), +1 or -1. */
  readonly chevrons: number;
  readonly checks: boolean;
}

function fitOf(seed: number, override?: Vec3): Fit {
  const r = new Random(seed * 7919 + 101);
  const s = Math.trunc(seed);
  const base = srgb(BODY_HEX[(((s - 1) % 2) + 2) % 2] ?? BODY_HEX[0]);
  const shade = r.range(0.97, 1.03);
  const body: Vec3 = override ?? [base[0] * shade, base[1] * shade, base[2] * shade];
  const whips = [-0.55, 0.45, 0.62].filter(() => r.chance(0.55));
  return {
    scheme: SCHEMES[(((Math.trunc((s - 1) / 2) % 2) + 2) % 2) as 0 | 1] ?? SCHEMES[0] ?? fail(),
    body,
    pushBar: r.chance(0.5),
    spots: r.chance(0.75),
    whips: whips.length > 0 ? whips : [0.5],
    fin: r.chance(0.5),
    chevrons: r.chance(0.5) ? 1 : -1,
    checks: r.chance(0.5),
  };
}
function fail(): never {
  throw new Error('no police schemes');
}

const LEVELS: Record<CarDetail | 'ultra', number> = {
  ultra: 4,
  high: 3,
  standard: 2,
  low: 1,
  lowest: 0,
};

/** The estate's half width at x for each level, as its body sections lay it out. */
const FLANK: readonly (readonly (readonly [number, number])[])[] = [
  [
    [-2.4, 0.86],
    [2.4, 0.86],
  ],
  [
    [-2.4, 0.86],
    [2.4, 0.84],
  ],
  [
    [-2.4, 0.84],
    [1.0, 0.88],
    [2.05, 0.88],
    [2.4, 0.82],
  ],
  [
    [-2.4, 0.8],
    [-2.3, 0.88],
    [1.95, 0.88],
    [2.3, 0.86],
    [2.4, 0.79],
  ],
  [
    [-2.4, 0.88],
    [2.4, 0.88],
  ],
];
function flankAt(level: number, x: number): number {
  const pts = FLANK[level] ?? [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i],
      c = pts[i + 1];
    if (!a || !c || x > c[0]) continue;
    return a[1] + ((c[1] - a[1]) * (x - a[0])) / (c[0] - a[0]);
  }
  return pts.at(-1)?.[1] ?? 0.88;
}

/**
 * A patrol estate: the Nordwerk in a fictional Baltic police livery, with a
 * low LED light bar, push bar, spotlights and a follow-me panel. Facing +X.
 * `override` sets the body paint exactly.
 */
export function policeCar(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  const level = LEVELS[detail];
  const ultra = level === 4;
  const high = level >= 3;
  const near = level >= 2;
  const fit = fitOf(seed, override);
  const paint: Paint = { color: fit.body };
  const base = nordwerk(detail, seed, fit.body, {
    crossbars: false,
    sensor: false,
    box: false,
    wings: false,
    aero: false,
    cladding: false,
    roofRails: false,
    spare: true,
    roof: paint,
  });
  const b = new AssetBuilder();
  b.include(base);
  const body = new MeshData();
  const metal = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();

  livery(body, rubber, level, fit);
  lightBar(glow, rubber, level, ultra);
  if (near) followSign(glow, rubber, level, fit.chevrons);
  if (high) {
    if (fit.pushBar) pushBar(b, level);
    if (fit.spots) spotlights(b, glow, level);
    antennas(b, metal, rubber, fit, level);
    windscreenLeds(glow, ultra);
  }

  b.add('paint', body).add('metal', metal).add('rubber', rubber).add('glow', glow);
  return b.build();
}

const roofZ = (level: number): number => (level === 4 ? 1.5 : 1.485);

/** A flat decal on the flank, a few millimetres proud of the body. */
function flank(
  mesh: MeshData,
  level: number,
  side: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  p: Paint,
  lift = 0.003,
): void {
  const y = (x: number): number => side * (flankAt(level, x) + lift);
  // The body bulges and tapers between its sections: follow each knot.
  const knots = (FLANK[level] ?? []).map(([k]) => k).filter((k) => k > x0 && k < x1);
  const xs = [x0, ...knots, x1];
  for (let i = 0; i + 1 < xs.length; i++) {
    const a = xs[i] ?? x0,
      c = xs[i + 1] ?? x1;
    quad(
      mesh,
      [
        [a, y(a), z0],
        [c, y(c), z0],
        [c, y(c), z1],
        [a, y(a), z1],
      ],
      p,
      [(a + c) / 2, 0, (z0 + z1) / 2],
    );
  }
}

/** Door panel, waist band, reflective pinline, chequer, badge and the word. */
function livery(body: MeshData, rubber: MeshData, level: number, fit: Fit): void {
  const { blue, yellow, white } = fit.scheme;
  const ultra = level === 4;
  const [bandZ0, bandZ1] = level === 0 ? [0.7, 0.78] : [0.745, 0.805];
  for (const side of [-1, 1] as const) {
    // The waist band runs the full length, the pinline above it.
    const ex = level === 0 ? 2.3 : 2.2;
    // High and standard stop where the nose tapers in, so the band stays on the flat flank.
    const ef = level === 3 ? 1.95 : level === 2 ? 2.05 : ex;
    flank(body, level, side, -ex, ef, bandZ0, bandZ1, blue);
    if (level < 2) continue;
    if (level >= 3) flank(body, level, side, -ex, ef, bandZ1, bandZ1 + 0.02, yellow, 0.0034);
    if (level === 2) continue;
    // The door panel between the wheel arches.
    const [pz0, pz1] = ultra ? [0.3, 0.545] : [0.42, 0.62];
    const [px0, px1] = ultra ? [-0.96, 0.94] : [-1, 0.95];
    flank(body, level, side, px0, px1, pz0, pz1, blue);
    flank(body, level, side, px0, px1, pz1 - 0.02, pz1, yellow, 0.0034);
    if (ultra) flank(body, level, side, px0, px1, pz0, pz0 + 0.016, yellow, 0.0034);
    // Chequer on the sills of the front and rear doors, on half the cars.
    if (fit.checks && ultra) {
      const n = 8;
      const step = (px1 - px0) / n;
      for (let i = 0; i < n; i += 2)
        flank(
          body,
          level,
          side,
          px0 + i * step,
          px0 + (i + 1) * step,
          pz0 + 0.02,
          pz0 + 0.09,
          yellow,
          0.0034,
        );
    }
    // The badge: a yellow roundel, blue field and a white diamond.
    const cx = 0.5,
      cz = (pz0 + pz1) / 2 + 0.01;
    const r = ultra ? 0.085 : 0.075;
    const at = (u: number, v: number, lift: number): Vec3 => [
      cx - side * u,
      side * (flankAt(level, cx) + lift),
      cz + v,
    ];
    const ring = (rad: number, lift: number, n: number): Vec3[] =>
      Array.from({ length: n }, (_, i) =>
        at(rad * Math.cos((i * 2 * Math.PI) / n), rad * Math.sin((i * 2 * Math.PI) / n), lift),
      );
    const c0: Vec3 = [cx, 0, cz];
    if (ultra) {
      polygon(body, ring(r, 0.0036, 10), yellow, c0);
      polygon(body, ring(r * 0.78, 0.0042, 10), blue, c0);
      polygon(
        body,
        [
          at(0, r * 0.62, 0.0048),
          at(r * 0.4, 0, 0.0048),
          at(0, -r * 0.62, 0.0048),
          at(-r * 0.4, 0, 0.0048),
        ],
        white,
        c0,
      );
    } else {
      polygon(body, ring(r, 0.0036, 6), yellow, c0);
      polygon(
        body,
        [
          at(0, r * 0.7, 0.0042),
          at(r * 0.45, 0, 0.0042),
          at(0, -r * 0.7, 0.0042),
          at(-r * 0.45, 0, 0.0042),
        ],
        blue,
        c0,
      );
    }
    if (ultra) word(body, side, white, pz0 + 0.06, 0.02, -0.55);
    // Door shut line over the decals.
    if (ultra) flank(rubber, level, side, -0.192, -0.186, pz0, bandZ1, dark, 0.0046);
  }
}

/** POLICE in white block letters, reading left to right from outside. */
function word(body: MeshData, side: number, p: Paint, z0: number, lift: number, cx: number): void {
  const w = 0.07,
    h = 0.12,
    s = 0.018,
    gap = 0.022;
  type Rect = readonly [number, number, number, number];
  const letters: readonly (readonly Rect[])[] = [
    [
      [0, s, 0, h],
      [0, w, h - s, h],
      [0, w, h / 2 - s / 2, h / 2 + s / 2],
      [w - s, w, h / 2, h],
    ],
    [
      [0, s, 0, h],
      [w - s, w, 0, h],
      [s, w - s, h - s, h],
      [s, w - s, 0, s],
    ],
    [
      [0, s, 0, h],
      [s, w, 0, s],
    ],
    [[0, s, 0, h]],
    [
      [0, s, 0, h],
      [s, w, h - s, h],
      [s, w, 0, s],
    ],
    [
      [0, s, 0, h],
      [s, w, h - s, h],
      [s, w, h / 2 - s / 2, h / 2 + s / 2],
      [s, w, 0, s],
    ],
  ];
  const widths = letters.map((_, i) => (i === 3 ? s : w));
  const total = widths.reduce((a, c) => a + c, 0) + gap * (letters.length - 1);
  let u = -total / 2;
  const y = side * (0.88 + lift);
  for (const [i, rects] of letters.entries()) {
    for (const [a, c, v0, v1] of rects) {
      // On the +Y flank the reader's right is -X.
      const xa = cx - side * (u + a),
        xc = cx - side * (u + c);
      quad(
        body,
        [
          [xa, y, z0 + v0],
          [xc, y, z0 + v0],
          [xc, y, z0 + v1],
          [xa, y, z0 + v1],
        ],
        p,
        [(xa + xc) / 2, 0, z0 + (v0 + v1) / 2],
      );
    }
    u += (widths[i] ?? w) + gap;
  }
}

/** The low LED bar: a dark base with a row of blue modules along the roof. */
function lightBar(glow: MeshData, rubber: MeshData, level: number, ultra: boolean): void {
  const z = roofZ(level);
  const x0 = -0.39,
    x1 = -0.07;
  if (level === 0) {
    quad(
      glow,
      [
        [x0 - 0.04, -0.5, z + 0.005],
        [x1 + 0.04, -0.5, z + 0.005],
        [x1 + 0.04, 0.5, z + 0.005],
        [x0 - 0.04, 0.5, z + 0.005],
      ],
      beacon,
      [(x0 + x1) / 2, 0, z - 1],
    );
    return;
  }
  const h = 0.055;
  const [xa, xb] = [x0 + 0.03, x1 - 0.03];
  const ring = (y0: number, y1: number): void => {
    const c: Vec3 = [(x0 + x1) / 2, (y0 + y1) / 2, z];
    // Front, back and top of a tapered module.
    quad(
      glow,
      [
        [x1, y0, z + 0.012],
        [x1, y1, z + 0.012],
        [xb, y1, z + h],
        [xb, y0, z + h],
      ],
      beacon,
      c,
    );
    if (level >= 3)
      quad(
        glow,
        [
          [x0, y0, z + 0.012],
          [x0, y1, z + 0.012],
          [xa, y1, z + h],
          [xa, y0, z + h],
        ],
        beacon,
        c,
      );
    quad(
      glow,
      [
        [xa, y0, z + h],
        [xa, y1, z + h],
        [xb, y1, z + h],
        [xb, y0, z + h],
      ],
      beaconHot,
      c,
    );
  };
  if (level <= 1) {
    ring(-0.5, 0.5);
    return;
  }
  if (level === 2) {
    ring(-0.52, 0.52);
    return;
  }
  // Dark base with end caps, and the modules between dividers.
  const base = 0.014 + z;
  const caps = ultra ? 0.56 : 0.54;
  const c: Vec3 = [(x0 + x1) / 2, 0, z];
  quad(
    rubber,
    [
      [x0, -caps, z + 0.012],
      [x1, -caps, z + 0.012],
      [x1, caps, z + 0.012],
      [x0, caps, z + 0.012],
    ],
    graphite,
    [(x0 + x1) / 2, 0, z - 1],
  );
  for (const [xx, d] of [
    [x0, -1],
    [x1, 1],
  ] as const)
    quad(
      rubber,
      [
        [xx, -caps, z],
        [xx, caps, z],
        [xx, caps, base],
        [xx, -caps, base],
      ],
      graphite,
      [xx - d, 0, z],
    );
  for (const side of [-1, 1] as const)
    quad(
      rubber,
      [
        [x0, side * caps, z],
        [x1, side * caps, z],
        [x1, side * caps, base],
        [x0, side * caps, base],
      ],
      graphite,
      c,
    );
  const modules = ultra ? 6 : 2;
  const span = (caps - 0.015) * 2;
  const pitch = span / modules;
  for (let i = 0; i < modules; i++) {
    const y0 = -caps + 0.015 + i * pitch + 0.008;
    ring(y0, y0 + pitch - 0.016);
  }
}

/** The follow-me panel on the tailgate, amber with chevrons on the best level. */
function followSign(glow: MeshData, rubber: MeshData, level: number, dir: number): void {
  const at = (u: number, h: number, out: number): Vec3 => [
    -2.36 + 0.05 * h - out,
    u * (0.82 - 0.12 * h),
    0.94 + 0.545 * h,
  ];
  const centre: Vec3 = [-2, 0, 1.2];
  const h0 = 0.58,
    h1 = 0.8;
  if (level >= 3)
    quad(
      rubber,
      [
        at(-0.5, h0 - 0.03, 0.014),
        at(0.5, h0 - 0.03, 0.014),
        at(0.5, h1 + 0.03, 0.014),
        at(-0.5, h1 + 0.03, 0.014),
      ],
      graphite,
      centre,
    );
  quad(
    glow,
    [at(-0.46, h0, 0.019), at(0.46, h0, 0.019), at(0.46, h1, 0.019), at(-0.46, h1, 0.019)],
    followMe,
    centre,
  );
  if (level < 4) return;
  // Three dark chevrons, pointing the way to pull over.
  const hm = (h0 + h1) / 2;
  for (const u of [-0.3, -0.1, 0.1, 0.3]) {
    const t = u * dir;
    quad(
      rubber,
      [
        at(t - 0.07 * dir, h0 + 0.015, 0.024),
        at(t - 0.02 * dir, h0 + 0.015, 0.024),
        at(t + 0.07 * dir, hm, 0.024),
        at(t + 0.02 * dir, hm, 0.024),
      ],
      dark,
      centre,
    );
    quad(
      rubber,
      [
        at(t + 0.02 * dir, hm, 0.024),
        at(t + 0.07 * dir, hm, 0.024),
        at(t - 0.02 * dir, h1 - 0.015, 0.024),
        at(t - 0.07 * dir, h1 - 0.015, 0.024),
      ],
      dark,
      centre,
    );
  }
}

/** A tubular push bar in front of the bumper and grille. */
function pushBar(b: AssetBuilder, level: number): void {
  const w = 0.52;
  const ultra = level === 4;
  const path: Vec3[] = [
    [2.42, -w, 0.5],
    [2.58, -w, 0.52],
    [2.6, -w + 0.03, 0.8],
    [2.6, w - 0.03, 0.8],
    [2.58, w, 0.52],
    [2.42, w, 0.5],
  ];
  b.add('metal', solidTube(path, ultra ? 0.018 : 0.022, graphite, ultra ? 5 : 3));
  if (ultra)
    b.add(
      'metal',
      solidTube(
        [
          [2.595, -w + 0.01, 0.65],
          [2.595, w - 0.01, 0.65],
        ],
        0.014,
        graphite,
        4,
      ),
    );
}

/** Side spotlights on the A-pillars, above the mirrors. */
function spotlights(b: AssetBuilder, glow: MeshData, level: number): void {
  for (const side of [-1, 1] as const) {
    const y = side * 0.9;
    if (level === 4) {
      b.add(
        'rubber',
        solidTube(
          [
            [0.8, side * 0.775, 1.165],
            [0.84, y, 1.2],
          ],
          0.012,
          dark,
          5,
        ),
      );
      b.add(
        'rubber',
        solidTube(
          [
            [0.74, y, 1.2],
            [0.9, y, 1.2],
          ],
          0.03,
          dark,
          6,
        ),
      );
      disc(glow, 0.903, y, 1.2, 0.026, spot, 1, 6);
    } else {
      b.add(
        'rubber',
        solidTube(
          [
            [0.78, y, 1.2],
            [0.9, y, 1.2],
          ],
          0.032,
          dark,
          3,
        ),
      );
      disc(glow, 0.903, y, 1.2, 0.026, spot, 1, 3);
    }
  }
}

/** Whip antennas and a roof fin behind the light bar. */
function antennas(
  b: AssetBuilder,
  metal: MeshData,
  rubber: MeshData,
  fit: Fit,
  level: number,
): void {
  const ultra = level === 4;
  const z = roofZ(level);
  for (const [i, y] of (ultra ? fit.whips : fit.whips.slice(0, 1)).entries()) {
    const x = -1.85 - i * 0.14;
    const lean = 0.08 * (y < 0 ? -1 : 1);
    b.add(
      'metal',
      solidTube(
        [
          [x, y, z],
          [x - 0.05, y + lean, z + 0.5],
        ],
        ultra ? 0.006 : 0.01,
        steel,
        ultra ? 4 : 3,
      ),
    );
    if (ultra)
      polygon(
        metal,
        Array.from({ length: 5 }, (_, k): Vec3 => [
          x + 0.026 * Math.cos((k * 2 * Math.PI) / 5),
          y + 0.026 * Math.sin((k * 2 * Math.PI) / 5),
          z + 0.018,
        ]),
        graphite,
        [x, y, z - 1],
      );
  }
  if (!fit.fin || !ultra) return;
  // A shark-fin radio and GPS housing, back of the roof.
  const fx = -1.5;
  const c: Vec3 = [fx, 0, z + 0.03];
  const top = z + 0.05;
  for (const side of [-1, 1] as const)
    quad(
      rubber,
      [
        [fx - 0.13, side * 0.06, z],
        [fx + 0.1, side * 0.06, z],
        [fx + 0.04, side * 0.04, top],
        [fx - 0.05, side * 0.04, top],
      ],
      dark,
      c,
    );
  quad(
    rubber,
    [
      [fx - 0.05, -0.04, top],
      [fx + 0.04, -0.04, top],
      [fx + 0.04, 0.04, top],
      [fx - 0.05, 0.04, top],
    ],
    dark,
    c,
  );
}

/** Blue LEDs along the top of the windscreen and on the grille. */
function windscreenLeds(glow: MeshData, ultra: boolean): void {
  const at = (u: number, h: number): Vec3 => [
    1.06 - 0.64 * h + 0.01,
    u * (0.82 - 0.12 * h),
    0.94 + 0.545 * h + 0.01,
  ];
  if (!ultra) return;
  quad(glow, [at(-0.6, 0.86), at(0.6, 0.86), at(0.6, 0.9), at(-0.6, 0.9)], beacon, [0, 0, 0.5]);
  for (const side of [-1, 1] as const)
    quad(
      glow,
      [
        [2.412, side * 0.46, 0.585],
        [2.412, side * 0.7, 0.585],
        [2.412, side * 0.7, 0.595],
        [2.412, side * 0.46, 0.595],
      ],
      beacon,
      [1, 0, 0.6],
    );
}
