import { ShapeUtils, Vector2 } from 'three';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { light, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { CarDetail } from './car.ts';
import { CarLamp } from './car.ts';
import { curveGlassNormals, disc, polygon, quad, smoothSurface } from './kroner.ts';
import { solidTube } from './vehicle-tube.ts';

const color = (hex: number): Paint => ({ color: srgb(hex) });
const dark = color(0x16191d);
const tyre = color(0x101215);
const chrome = color(0xdfe9e8);
const silver = color(0xa9b4b6);
const capGrey = color(0x7f8a8d);
const glass = color(0x3f6372);
const plate = color(0xd2dbd7);
const lamp = (hex: number, strength: number, role = 0): Paint => ({
  color: light(hex, strength),
  facade: [role, 0, 0, 0],
});
const head = lamp(0xe4f0ff, 2.8, CarLamp.head);
const fog = lamp(0xfff0cf, 2.2, CarLamp.head);
const tail = lamp(0xff1a30, 2.3, CarLamp.tail);
const reverse = lamp(0xf2f2ea, 0.3, CarLamp.reverse);
const sign = lamp(0xffd47f, 1.9);
const indicator = (side: number): Paint =>
  lamp(0xffa32d, 0.3, side > 0 ? CarLamp.indicatorLeft : CarLamp.indicatorRight);

/** City taxi schemes: the body colour and the door band painted over it. */
interface TaxiScheme {
  readonly body: number;
  readonly band: 'checker' | 'stripe';
  /** The band itself, or the light checks. */
  readonly light: number;
  /** The dark checks, or the stripe's pinlines. */
  readonly dark: number;
  /** The fleet number. */
  readonly ink: number;
}
const TAXI_SCHEMES: readonly TaxiScheme[] = [
  { body: 0xd6c9a0, band: 'checker', light: 0xf0ebdc, dark: 0x1c1d21, ink: 0x1c1d21 }, // cream
  { body: 0xc08c2c, band: 'checker', light: 0xece5cf, dark: 0x1c1d21, ink: 0x1c1d21 }, // ochre
  { body: 0x18191c, band: 'stripe', light: 0xd6a02b, dark: 0xe6dcc0, ink: 0xd6a02b }, // black
  { body: 0xdfd8c2, band: 'stripe', light: 0x2f4c3b, dark: 0xb8963a, ink: 0x2f4c3b }, // ivory
];

/** The taxi schemes' base body colours, linear, as the vertex colours use them. */
export function kronerTaxiPaints(): readonly Vec3[] {
  return TAXI_SCHEMES.map((scheme) => srgb(scheme.body));
}

const LEVELS: Record<CarDetail | 'ultra', number> = {
  ultra: 4,
  high: 3,
  standard: 2,
  low: 1,
  lowest: 0,
};

/** Body sections nose to tail: x, half width at the side, deck height. */
type Section = readonly [number, number, number];
const SECTIONS: readonly Section[] = [
  [-2.36, 0.79, 0.905],
  [-2.315, 0.86, 0.925],
  [-2.24, 0.89, 0.94],
  [-1.38, 0.89, 0.958],
  [0.85, 0.89, 0.935],
  [1.7, 0.89, 0.9],
  [2.22, 0.89, 0.872],
  [2.31, 0.86, 0.856],
  [2.36, 0.79, 0.845],
];
const LOW_SECTIONS: readonly Section[] = [
  [-2.36, 0.88, 0.945],
  [2.36, 0.88, 0.875],
];
const AXLES = [-1.4, 1.4] as const;
/** The wheel centre is as high as the tyre is tall, so the tyres stand on z = 0. */
const WHEEL_R = 0.33;
const ARCH_R = 0.4;
const SIDE_Y = 0.89;
const SILL_Z = 0.26;
/** The soft swage line where the flank rolls into the shoulder. */
const CREASE_Z = 0.8;
const FRONT_X = 2.36;

/**
 * The Kroner 240T: a late-1970s saloon in the 320E's family, older, softer
 * and more upright, in taxi livery. Facing +X. `override` sets the body
 * paint exactly; the livery band, trim, glass and lamps keep their colours.
 */
export function kronerTaxi(detail: CarDetail | 'ultra', seed = 1, override?: Vec3): AssetBuild {
  const level = LEVELS[detail];
  const ultra = level === 4;
  const high = level >= 3;
  const near = level >= 2;
  const b = new AssetBuilder();
  const body = new MeshData();
  const metal = new MeshData();
  const windows = new MeshData();
  const rubber = new MeshData();
  const glow = new MeshData();
  const n = TAXI_SCHEMES.length;
  const scheme = TAXI_SCHEMES[(((Math.trunc(seed) - 1) % n) + n) % n] ?? TAXI_SCHEMES[0];
  if (scheme === undefined) throw new Error('no taxi schemes');
  const paint = taxiPaint(seed, scheme.body, override);
  const seam: Paint = {
    color: [paint.color[0] * 0.62, paint.color[1] * 0.62, paint.color[2] * 0.62],
  };
  const sides = [-1, 1] as const;

  // Body: lofted sections give the soft shoulder, crowned bonnet and boot.
  const sections =
    level === 4
      ? SECTIONS
      : level === 3
        ? pick(SECTIONS, [0, 2, 3, 4, 6, 8])
        : level === 2
          ? pick(SECTIONS, [0, 2, 4, 6, 8])
          : LOW_SECTIONS;
  const rings = sections.map((section) => ringOf(section, level));
  const loftStart = body.vertexCount;
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [],
      c = rings[i + 1] ?? [];
    for (let j = 0; j + 1 < a.length; j++) {
      const p = a[j],
        q = a[j + 1],
        r = c[j + 1],
        t = c[j];
      if (p && q && r && t) quad(body, [p, q, r, t], paint, [0, 0, 0.5]);
    }
  }
  if (high) smoothSurface(body, loftStart, body.vertexCount);
  for (const [index, d] of [
    [0, -1],
    [rings.length - 1, 1],
  ] as const) {
    const ring = rings[index] ?? [];
    const [x, w] = sections[index] ?? [0, 0];
    polygon(body, ultra ? [[x, -w, SILL_Z], ...ring, [x, w, SILL_Z]] : ring, paint, [
      x - d,
      0,
      0.55,
    ]);
  }
  if (ultra) ultraFlanks(body, rubber, paint);

  // Glasshouse: tall, upright and thin-pillared, with a gently crowned roof.
  const cabin = (side: number, t: number, h: number, out = 0): Vec3 => {
    const back = -1.38 + 0.46 * h,
      front = 0.85 - 0.55 * h;
    return [
      back + (front - back) * t,
      side * (0.805 - 0.125 * h + out),
      0.925 - 0.015 * t * (1 - h) + 0.51 * h,
    ];
  };
  const pane = (
    mesh: MeshData,
    side: number,
    t0: number,
    t1: number,
    h0: number,
    h1: number,
    out: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        cabin(side, t0, h0, out),
        cabin(side, t1, h0, out),
        cabin(side, t1, h1, out),
        cabin(side, t0, h1, out),
      ],
      p,
      [0, 0, 1],
    );
  };
  const panes = [
    [0.03, 0.155],
    [0.18, 0.462],
    [0.508, 0.968],
  ] as const;
  for (const side of sides) {
    if (near) pane(body, side, 0, 1, 0, 1, 0, paint);
    if (ultra) {
      for (const [t0, t1] of panes) {
        pane(metal, side, t0 - 0.012, t1 + 0.012, 0.045, 0.955, 0.003, chrome);
        pane(windows, side, t0, t1, 0.075, 0.93, 0.006, glass);
      }
      pane(rubber, side, 0.468, 0.502, 0.02, 0.98, 0.005, dark);
    } else if (high) {
      pane(metal, side, 0.018, 0.98, 0.045, 0.955, 0.003, chrome);
      for (const [t0, t1] of panes) pane(windows, side, t0, t1, 0.075, 0.93, 0.006, glass);
    } else if (near) pane(windows, side, 0.03, 0.97, 0.08, 0.92, 0.005, glass);
    else pane(windows, side, 0, 1, 0, 1, 0, glass);
  }
  const roofStart = body.vertexCount;
  if (high) {
    for (const side of sides) {
      quad(
        body,
        [
          cabin(side, 0, 1),
          cabin(side, 1, 1),
          [0.3, side * 0.38, 1.452],
          [-0.92, side * 0.38, 1.452],
        ],
        paint,
        [0, 0, 0],
      );
      quad(
        body,
        [
          [-0.92, side * 0.38, 1.452],
          [0.3, side * 0.38, 1.452],
          [0.3, 0, 1.46],
          [-0.92, 0, 1.46],
        ],
        paint,
        [0, 0, 0],
      );
    }
    if (ultra) smoothSurface(body, roofStart, body.vertexCount);
  } else
    quad(
      body,
      [cabin(-1, 0, 1), cabin(-1, 1, 1), cabin(1, 1, 1), cabin(1, 0, 1)],
      paint,
      [0, 0, 0],
    );
  for (const t of [0, 1]) {
    const d = t === 1 ? 1 : -1;
    const screen = (u: number, h: number, out = 0): Vec3 => {
      const a = cabin(-1, t, h),
        c = cabin(1, t, h);
      return [a[0] + d * out, a[1] + (c[1] - a[1]) * u, a[2]];
    };
    const sheet = (
      mesh: MeshData,
      u: number,
      h0: number,
      h1: number,
      out: number,
      p: Paint,
    ): void => {
      quad(
        mesh,
        [screen(u, h0, out), screen(1 - u, h0, out), screen(1 - u, h1, out), screen(u, h1, out)],
        p,
        [0, 0, 1],
      );
    };
    if (ultra) {
      sheet(body, 0, 0, 1, 0, paint);
      const roofX = t === 1 ? 0.3 : -0.92;
      polygon(
        body,
        [
          [roofX, -0.68, 1.435],
          [roofX, -0.38, 1.452],
          [roofX, 0, 1.46],
          [roofX, 0.38, 1.452],
          [roofX, 0.68, 1.435],
        ],
        paint,
        [roofX - d, 0, 1.4],
      );
      sheet(metal, 0.03, 0.035, 0.965, 0.003, chrome);
      sheet(windows, 0.045, 0.07, 0.93, 0.006, glass);
    } else sheet(windows, 0, 0, 1, 0.002, glass);
  }
  if (ultra) {
    curveGlassNormals(windows);
    // Wipers parked on the scuttle.
    for (const y of [-0.5, 0.05])
      quad(
        rubber,
        [
          [0.86, y, 0.928],
          [0.86, y + 0.42, 0.928],
          [0.875, y + 0.42, 0.932],
          [0.875, y, 0.932],
        ],
        dark,
        [0.8, 0, 0],
      );
  }

  // Wheels with plain steel hubcaps.
  for (const side of sides)
    for (const x of AXLES) {
      if (ultra) ultraWheel(rubber, metal, x, side);
      else if (near) nearWheel(rubber, metal, x, side, high);
      else farWheel(rubber, x, side, level === 1 ? 6 : 4);
    }

  // Nose: wide lamp units with the indicators built in, the tall grille.
  const panel = (
    mesh: MeshData,
    x: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    p: Paint,
    d: number,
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
      [x - d, 0, 0.6],
    );
  };
  const nose = FRONT_X;
  for (const side of sides) {
    if (high) panel(metal, nose + 0.004, side * 0.265, side * 0.785, 0.565, 0.775, chrome, 1);
    if (ultra) {
      panel(rubber, nose + 0.006, side * 0.28, side * 0.772, 0.58, 0.76, dark, 1);
      panel(glow, nose + 0.008, side * 0.29, side * 0.385, 0.595, 0.745, fog, 1);
      panel(glow, nose + 0.008, side * 0.395, side * 0.65, 0.595, 0.745, head, 1);
    } else if (near) panel(glow, nose + 0.008, side * 0.29, side * 0.65, 0.595, 0.745, head, 1);
    else if (level === 1) panel(glow, nose + 0.004, side * 0.29, side * 0.76, 0.6, 0.74, head, 1);
    if (near)
      panel(glow, nose + 0.008, side * 0.66, side * 0.765, 0.595, 0.745, indicator(side), 1);
  }
  if (level === 0) panel(glow, nose + 0.004, -0.76, 0.76, 0.6, 0.74, head, 1);
  // Ultra's grille sits a little lower and narrower, with rounded shoulders.
  const grilleTop = ultra ? 0.832 : 0.855;
  const gw = ultra ? 0.175 : 0.19;
  const chamfer = 0.035;
  const gx = (z: number): number => 2.425 - (z - 0.5) * 0.05;
  const grille = (
    mesh: MeshData,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    out: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        [gx(z0) + out, y0, z0],
        [gx(z0) + out, y1, z0],
        [gx(z1) + out, y1, z1],
        [gx(z1) + out, y0, z1],
      ],
      p,
      [2, 0, 0.6],
    );
  };
  if (ultra) {
    polygon(
      metal,
      [
        [gx(0.5), -gw, 0.5],
        [gx(0.5), gw, 0.5],
        [gx(grilleTop - chamfer), gw, grilleTop - chamfer],
        [gx(grilleTop), gw - chamfer, grilleTop],
        [gx(grilleTop), chamfer - gw, grilleTop],
        [gx(grilleTop - chamfer), -gw, grilleTop - chamfer],
      ],
      chrome,
      [2, 0, 0.6],
    );
    grille(rubber, -0.15, 0.15, 0.525, grilleTop - 0.035, 0.002, dark);
  } else if (near) {
    grille(metal, -0.19, 0.19, 0.5, grilleTop, 0, chrome);
    grille(rubber, -0.16, 0.16, 0.53, grilleTop - 0.03, 0.002, dark);
  } else if (level === 1) panel(metal, nose + 0.006, -0.17, 0.17, 0.5, 0.84, chrome, 1);
  if (high) {
    const slats = ultra ? [-0.1, -0.05, 0.05, 0.1] : [-0.08, 0.08];
    const bar = ultra ? 0.003 : 0.004;
    const slatTop = grilleTop - (ultra ? 0.035 : 0.03);
    for (const y of slats)
      grille(metal, y - bar, y + bar, 0.53, slatTop, 0.004, ultra ? silver : chrome);
    grille(metal, -0.009, 0.009, 0.53, slatTop, 0.004, chrome);
    const topY = ultra ? gw - chamfer : gw;
    quad(
      metal,
      [
        [nose, -topY, grilleTop],
        [gx(grilleTop), -topY, grilleTop],
        [gx(grilleTop), topY, grilleTop],
        [nose, topY, grilleTop],
      ],
      chrome,
      [2.38, 0, 0.6],
    );
    // A small plain round badge stands on the grille.
    const badge = ultra ? 0.024 : 0.03;
    disc(metal, gx(grilleTop) - 0.004, 0, grilleTop + badge, badge, chrome, 1, ultra ? 12 : 8);
    if (ultra) disc(rubber, gx(grilleTop) - 0.002, 0, grilleTop + badge, 0.017, dark, 1, 12);
  }
  if (ultra)
    for (const side of sides)
      quad(
        metal,
        [
          [nose, side * gw, 0.5],
          [gx(0.5), side * gw, 0.5],
          [gx(grilleTop - chamfer), side * gw, grilleTop - chamfer],
          [nose, side * gw, grilleTop - chamfer],
        ],
        chrome,
        [2.38, 0, 0.67],
      );
  if (ultra)
    for (const side of sides)
      quad(
        metal,
        [
          [nose, side * gw, grilleTop - chamfer],
          [gx(grilleTop - chamfer), side * gw, grilleTop - chamfer],
          [gx(grilleTop), side * (gw - chamfer), grilleTop],
          [nose, side * (gw - chamfer), grilleTop],
        ],
        chrome,
        [2.38, 0, 0.67],
      );

  // Tail: tall ribbed lamps either side of the plate.
  const ribs: readonly Paint[][] = sides.map((side) =>
    ultra
      ? [tail, reverse, tail, tail, indicator(side)]
      : high
        ? [tail, reverse, indicator(side)]
        : [tail, indicator(side)],
  );
  for (const [k, side] of sides.entries()) {
    const x = -FRONT_X;
    if (near) {
      if (high) panel(metal, x - 0.002, side * 0.28, side * 0.81, 0.525, 0.795, chrome, -1);
      panel(rubber, x - 0.004, side * 0.29, side * 0.8, 0.535, 0.785, dark, -1);
      const list = ribs[k] ?? [];
      const pitch = 0.24 / list.length;
      for (const [i, p] of list.entries())
        panel(
          glow,
          x - 0.006,
          side * 0.3,
          side * 0.79,
          0.545 + i * pitch,
          0.545 + i * pitch + pitch * 0.76,
          p,
          -1,
        );
    } else if (level === 1) panel(glow, x - 0.004, side * 0.3, side * 0.8, 0.55, 0.78, tail, -1);
  }
  if (level === 0) panel(glow, -FRONT_X - 0.004, -0.8, 0.8, 0.55, 0.78, tail, -1);
  if (near) {
    if (high) panel(rubber, -FRONT_X - 0.002, -0.255, 0.255, 0.55, 0.69, dark, -1);
    panel(metal, -FRONT_X - 0.005, -0.24, 0.24, 0.565, 0.675, plate, -1);
  }
  if (ultra) {
    panel(metal, -FRONT_X - 0.003, -0.26, 0.26, 0.705, 0.72, chrome, -1);
    panel(body, -FRONT_X - 0.001, -0.74, 0.74, 0.805, 0.811, seam, -1);
    b.add(
      'rubber',
      solidTube(
        [
          [-2.15, -0.52, 0.2],
          [-2.44, -0.52, 0.19],
        ],
        0.026,
        dark,
        6,
      ),
    );
  }

  // Chrome bumpers with black rubbing strips.
  if (near)
    for (const d of [-1, 1] as const) {
      const xs = d * FRONT_X,
        xf = d * 2.425;
      const wrap = d * 2.2;
      quad(
        metal,
        [
          [xf, -0.8, 0.36],
          [xf, 0.8, 0.36],
          [xf, 0.8, 0.5],
          [xf, -0.8, 0.5],
        ],
        chrome,
        [0, 0, 0.43],
      );
      quad(
        rubber,
        [
          [xf + d * 0.004, -0.8, 0.412],
          [xf + d * 0.004, 0.8, 0.412],
          [xf + d * 0.004, 0.8, 0.462],
          [xf + d * 0.004, -0.8, 0.462],
        ],
        dark,
        [0, 0, 0.43],
      );
      if (d > 0) panel(metal, xf + 0.008, -0.25, 0.25, 0.38, 0.49, plate, 1);
      if (!high) continue;
      quad(
        metal,
        [
          [xs, -0.8, 0.5],
          [xf, -0.8, 0.5],
          [xf, 0.8, 0.5],
          [xs, 0.8, 0.5],
        ],
        chrome,
        [d * 2.39, 0, 0],
      );
      for (const side of sides) {
        quad(
          metal,
          [
            [xf, side * 0.8, 0.36],
            [wrap, side * 0.905, 0.36],
            [wrap, side * 0.905, 0.5],
            [xf, side * 0.8, 0.5],
          ],
          chrome,
          [0, 0, 0.43],
        );
        // The strip follows the wrap, a few millimetres proud of it.
        const ox = d * 0.0017,
          oy = side * 0.0036;
        quad(
          rubber,
          [
            [xf + ox, side * 0.8 + oy, 0.412],
            [wrap + ox, side * 0.905 + oy, 0.412],
            [wrap + ox, side * 0.905 + oy, 0.462],
            [xf + ox, side * 0.8 + oy, 0.462],
          ],
          dark,
          [0, 0, 0.43],
        );
        if (!ultra) continue;
        polygon(
          metal,
          [
            [xs, side * 0.79, 0.5],
            [xf, side * 0.8, 0.5],
            [wrap, side * 0.905, 0.5],
            [wrap, side * 0.89, 0.5],
          ],
          chrome,
          [d * 2.3, side * 0.85, 0],
        );
        // Slim rubber-faced overriders on chrome backing plates.
        const y0 = side * 0.378,
          y1 = side * 0.422,
          xo = xf + d * 0.028;
        quad(
          metal,
          [
            [xf + d * 0.002, side * 0.366, 0.335],
            [xf + d * 0.002, side * 0.434, 0.335],
            [xf + d * 0.002, side * 0.434, 0.525],
            [xf + d * 0.002, side * 0.366, 0.525],
          ],
          chrome,
          [xf - d, side * 0.4, 0.43],
        );
        quad(
          rubber,
          [
            [xo, y0, 0.345],
            [xo, y1, 0.345],
            [xo, y1, 0.515],
            [xo, y0, 0.515],
          ],
          dark,
          [xf, side * 0.4, 0.43],
        );
        quad(
          rubber,
          [
            [xf, y0, 0.515],
            [xo, y0, 0.515],
            [xo, y1, 0.515],
            [xf, y1, 0.515],
          ],
          dark,
          [xf, side * 0.4, 0.43],
        );
        for (const y of [y0, y1])
          quad(
            rubber,
            [
              [xf, y, 0.345],
              [xo, y, 0.345],
              [xo, y, 0.515],
              [xf, y, 0.515],
            ],
            dark,
            [xf, side * 0.4, 0.43],
          );
      }
    }
  else if (level === 1) panel(metal, FRONT_X + 0.006, -0.8, 0.8, 0.36, 0.5, chrome, 1);

  // Flanks: rubbing strips, door shut lines, handles and mirrors.
  const flank = (
    mesh: MeshData,
    side: number,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    y: number,
    p: Paint,
  ): void => {
    quad(
      mesh,
      [
        [x0, side * y, z0],
        [x1, side * y, z0],
        [x1, side * y, z1],
        [x0, side * y, z1],
      ],
      p,
      [(x0 + x1) / 2, 0, (z0 + z1) / 2],
    );
  };
  for (const side of sides) {
    if (ultra) {
      for (const [x0, x1] of [
        [-2.2, -1.83],
        [-0.97, 0.97],
        [1.83, 2.18],
      ] as const) {
        flank(rubber, side, x0, x1, 0.46, 0.5, 0.905, dark);
        quad(
          rubber,
          [
            [x0, side * 0.89, 0.5],
            [x1, side * 0.89, 0.5],
            [x1, side * 0.905, 0.5],
            [x0, side * 0.905, 0.5],
          ],
          dark,
          [0, 0, 0],
        );
        flank(metal, side, x0, x1, 0.474, 0.484, 0.9065, chrome);
      }
      // Shut lines run up the flank and over the shoulder to the glass.
      for (const [x, z0] of [
        [0.85, SILL_Z],
        [-0.3, SILL_Z],
        [-1.15, 0.655],
      ] as const) {
        flank(body, side, x, x + 0.008, z0, CREASE_Z, SIDE_Y + 0.0015, seam);
        const shoulder = SECTIONS.map((section) => ringOf(section, 4));
        for (let j = 0; j < 3; j++) {
          const p = loftAt(shoulder, x, j, side),
            q = loftAt(shoulder, x, j + 1, side);
          quad(body, [p, [p[0] + 0.008, p[1], p[2]], [q[0] + 0.008, q[1], q[2]], q], seam, [
            x,
            0,
            0.6,
          ]);
        }
      }
      for (const x of [0.45, -0.62]) {
        flank(rubber, side, x, x + 0.13, 0.76, 0.772, SIDE_Y + 0.002, dark);
        flank(metal, side, x, x + 0.13, 0.772, 0.79, SIDE_Y + 0.004, chrome);
      }
      mirror(metal, windows, side);
      b.add(
        'metal',
        solidTube(
          [
            [0.75, side * 0.875, 0.955],
            [0.725, side * 0.94, 0.99],
          ],
          0.009,
          chrome,
          5,
        ),
      );
    } else if (high) flank(rubber, side, -0.97, 0.97, 0.46, 0.5, 0.902, dark);
  }

  // Livery: the door band, fleet number and the lit roof sign.
  livery(body, scheme, level, seed);
  roofSign(glow, rubber, level);

  b.add('paint', body)
    .add('metal', metal)
    .add('glass', windows)
    .add('rubber', rubber)
    .add('glow', glow);
  return b.build();
}

/** A rounded chrome door mirror, its glass facing back. */
function mirror(metal: MeshData, windows: MeshData, side: number): void {
  const n = 10,
    y = side * 0.975,
    z = 1.0;
  const centre: Vec3 = [0.715, y, z];
  const rim = (x: number, k: number): Vec3[] =>
    around(n, (a): Vec3 => [x, y + 0.055 * k * Math.cos(a), z + 0.036 * k * Math.sin(a)]);
  const front = rim(0.737, 0.78),
    back = rim(0.7, 1);
  polygon(metal, front, chrome, centre);
  for (let i = 0; i < n; i++) {
    const p = front[i],
      q = front[(i + 1) % n],
      r = back[(i + 1) % n],
      t = back[i];
    if (p && q && r && t) quad(metal, [p, q, r, t], chrome, centre);
  }
  polygon(metal, back, chrome, centre);
  polygon(windows, rim(0.6985, 0.88), glass, centre);
}

function pick(list: readonly Section[], indices: readonly number[]): Section[] {
  return indices.flatMap((i) => {
    const section = list[i];
    return section ? [section] : [];
  });
}

/** One body section, from the -Y sill (or swage line on Ultra) over the deck to +Y. */
function ringOf([x, w, top]: Section, level: number): Vec3[] {
  const rise = (k: number): number => CREASE_Z + (top - CREASE_Z) * k;
  const half: (readonly [number, number])[] =
    level === 4
      ? [
          [1, rise(0)],
          [0.993, rise(0.25)],
          [0.975, rise(0.55)],
          [0.935, rise(0.85)],
          [0.75, rise(0.97)],
          [0.4, top],
        ]
      : level === 3
        ? [
            [1, SILL_Z],
            [1, CREASE_Z],
            [0.975, rise(0.55)],
            [0.86, top],
          ]
        : level === 2
          ? [
              [1, SILL_Z],
              [1, CREASE_Z],
              [0.88, top],
            ]
          : [
              [1, SILL_Z],
              [1, top],
            ];
  const left = half.map(([f, z]): Vec3 => [x, -w * f, z]);
  const right = [...half].reverse().map(([f, z]): Vec3 => [x, w * f, z]);
  const crown: Vec3[] = level >= 3 ? [[x, 0, top + 0.012]] : [];
  return [...left, ...crown, ...right];
}

/** Point `j` up from the swage line of an Ultra ring, at any x along the body. */
function loftAt(rings: readonly Vec3[][], x: number, j: number, side: number): Vec3 {
  for (let i = 0; i + 1 < rings.length; i++) {
    const a = rings[i] ?? [],
      c = rings[i + 1] ?? [];
    const index = side < 0 ? j : a.length - 1 - j;
    const p = a[index],
      q = c[index];
    if (!p || !q || x < p[0] || x > q[0]) continue;
    const t = (x - p[0]) / (q[0] - p[0]);
    return [x, p[1] + (q[1] - p[1]) * t + side * 0.0015, p[2] + (q[2] - p[2]) * t];
  }
  return [x, side * SIDE_Y, CREASE_Z];
}

/** The body colour for a seed: a small shade shift on its scheme's colour. */
function taxiPaint(seed: number, hex: number, override?: Vec3): Paint {
  if (override) return { color: [override[0], override[1], override[2]] };
  const base = srgb(hex);
  // Each scheme's cars step through five shades, with a little jitter on top.
  const step = Math.floor((Math.trunc(seed) - 1) / TAXI_SCHEMES.length);
  const shade =
    1 + ((((step * 2 + 2) % 5) + 5) % 5) * 0.03 - 0.06 + new Random(seed).range(-0.006, 0.006);
  // A small lift as well as a scale, so near-black finishes still vary.
  const tone = (c: number): number => c * shade + (shade - 1) * 0.06;
  return { color: [tone(base[0]), tone(base[1]), tone(base[2])] };
}

/** Ultra flanks: planar panels cut round open arches, a tucked sill and rounded corners. */
function ultraFlanks(body: MeshData, rubber: MeshData, paint: Paint): void {
  const archN = 10;
  const delta = Math.asin((WHEEL_R - SILL_Z) / ARCH_R);
  const arch = (x: number, a: number, r = ARCH_R): [number, number] => [
    x + r * Math.cos(a),
    WHEEL_R + r * Math.sin(a),
  ];
  const angle = (i: number): number => Math.PI + delta - (i * (Math.PI + 2 * delta)) / archN;
  const profile: [number, number][] = [[-2.24, SILL_Z]];
  for (const x of AXLES) for (let i = 0; i <= archN; i++) profile.push(arch(x, angle(i)));
  profile.push([2.22, SILL_Z], [2.22, CREASE_Z], [-2.24, CREASE_Z]);
  const tris = ShapeUtils.triangulateShape(
    profile.map(([x, z]) => new Vector2(x, z)),
    [],
  );
  const reach = ARCH_R * Math.cos(delta);
  for (const side of [-1, 1] as const) {
    const start = body.vertexCount;
    for (const tri of tris)
      polygon(
        body,
        tri.map((i): Vec3 => {
          const [x, z] = profile[i] ?? [0, 0];
          return [x, side * SIDE_Y, z];
        }),
        paint,
        [0, 0, 0.55],
      );
    // The flank is gently rounded: its normals lean down low and up high.
    for (let v = start; v < body.vertexCount; v++) {
      const z = body.positions[v * 3 + 2] ?? 0;
      const lean = (z - 0.56) * 0.4;
      const length = Math.hypot(1, lean);
      body.normals[v * 3] = 0;
      body.normals[v * 3 + 1] = side / length;
      body.normals[v * 3 + 2] = lean / length;
    }
    // The sill tucks under between the arches.
    for (const [x0, x1] of [
      [-2.24, -1.4 - reach],
      [-1.4 + reach, 1.4 - reach],
      [1.4 + reach, 2.22],
    ] as const)
      quad(
        body,
        [
          [x0, side * SIDE_Y, SILL_Z],
          [x1, side * SIDE_Y, SILL_Z],
          [x1, side * 0.85, 0.2],
          [x0, side * 0.85, 0.2],
        ],
        paint,
        [0, 0, 0.6],
      );
    // Corners between the flank and the end caps.
    for (const [i, j] of [
      [0, 1],
      [1, 2],
      [6, 7],
      [7, 8],
    ] as const) {
      const [xa, wa] = SECTIONS[i] ?? [0, 0];
      const [xc, wc] = SECTIONS[j] ?? [0, 0];
      quad(
        body,
        [
          [xa, side * wa, SILL_Z],
          [xc, side * wc, SILL_Z],
          [xc, side * wc, CREASE_Z],
          [xa, side * wa, CREASE_Z],
        ],
        paint,
        [0, 0, 0.55],
      );
    }
    for (const x of AXLES) {
      const archStart = body.vertexCount;
      for (let i = 0; i < archN; i++) {
        const a = angle(i),
          c = angle(i + 1);
        const p = (r: number, t: number, y: number): Vec3 => {
          const [px, z] = arch(x, t, r);
          return [px, side * y, z];
        };
        quad(
          rubber,
          [p(ARCH_R, a, SIDE_Y), p(ARCH_R, c, SIDE_Y), p(ARCH_R, c, 0.68), p(ARCH_R, a, 0.68)],
          dark,
          [x, 0, WHEEL_R],
        );
        quad(
          body,
          [
            p(ARCH_R, a, SIDE_Y + 0.003),
            p(ARCH_R, c, SIDE_Y + 0.003),
            p(ARCH_R + 0.035, c, SIDE_Y + 0.012),
            p(ARCH_R + 0.035, a, SIDE_Y + 0.012),
          ],
          paint,
          [x, 0, WHEEL_R],
        );
      }
      smoothSurface(body, archStart, body.vertexCount);
      // A wall behind the wheel, so the arch never shows the street through the car.
      quad(
        rubber,
        [
          [x - 0.5, side * 0.68, 0.2],
          [x + 0.5, side * 0.68, 0.2],
          [x + 0.5, side * 0.68, 0.8],
          [x - 0.5, side * 0.68, 0.8],
        ],
        dark,
        [x, 0, WHEEL_R],
      );
    }
  }
}

const around = (n: number, at: (a: number) => Vec3, offset = 0): Vec3[] =>
  Array.from({ length: n }, (_, i) => at(((i + offset) * 2 * Math.PI) / n));

/** Ultra wheel: tyre, rounded sidewall, chrome trim ring and a dished steel hubcap. */
function ultraWheel(rubber: MeshData, metal: MeshData, x: number, side: number): void {
  const n = 16,
    y = side * 0.875,
    inner = side * 0.7;
  const p = (r: number, a: number, yy: number): Vec3 => [
    x + r * Math.cos(a),
    yy,
    WHEEL_R + r * Math.sin(a),
  ];
  const centre: Vec3 = [x, 0, WHEEL_R];
  const treadStart = rubber.vertexCount;
  for (let i = 0; i < n; i++) {
    const a = (i * 2 * Math.PI) / n,
      c = ((i + 1) * 2 * Math.PI) / n;
    quad(
      rubber,
      [p(WHEEL_R, a, y), p(WHEEL_R, c, y), p(WHEEL_R, c, inner), p(WHEEL_R, a, inner)],
      tyre,
      centre,
    );
  }
  smoothSurface(rubber, treadStart, rubber.vertexCount);
  const lift = (r: number): number => y + side * (r > 0.24 ? 0 : r > 0.205 ? 0.006 : 0.012);
  // Rings from the tread inwards: sidewall, chrome trim ring, hubcap dish.
  const rings: readonly (readonly [number, number, number, MeshData, Paint])[] = [
    [WHEEL_R, 0.24, 0.006, rubber, tyre],
    [0.24, 0.205, 0.012, metal, chrome],
    [0.205, 0.085, 0.026, metal, silver],
  ];
  for (const [r0, r1, rise, mesh, paint] of rings)
    for (let i = 0; i < n; i++) {
      const a = (i * 2 * Math.PI) / n,
        c = ((i + 1) * 2 * Math.PI) / n;
      quad(
        mesh,
        [
          p(r0, a, lift(r0)),
          p(r0, c, lift(r0)),
          p(r1, c, y + side * rise),
          p(r1, a, y + side * rise),
        ],
        paint,
        centre,
      );
    }
  polygon(
    metal,
    around(n, (a) => p(0.085, a, y + side * 0.028)),
    chrome,
    centre,
  );
  // Cooling slots pressed into the dish.
  const dish = (r: number): number => y + side * (0.012 + ((0.205 - r) / 0.12) * 0.014 + 0.0015);
  for (let i = 0; i < n / 2; i++) {
    const a = (i * 4 * Math.PI) / n;
    quad(
      metal,
      [
        p(0.12, a - 0.13, dish(0.12)),
        p(0.12, a + 0.13, dish(0.12)),
        p(0.175, a + 0.1, dish(0.175)),
        p(0.175, a - 0.1, dish(0.175)),
      ],
      capGrey,
      centre,
    );
  }
}

function nearWheel(
  rubber: MeshData,
  metal: MeshData,
  x: number,
  side: number,
  high: boolean,
): void {
  const n = high ? 10 : 8,
    y = side * 0.9;
  const p = (r: number, a: number, yy = y): Vec3 => [
    x + r * Math.cos(a),
    yy,
    WHEEL_R + r * Math.sin(a),
  ];
  const centre: Vec3 = [x, 0, WHEEL_R];
  // A vertex at the bottom keeps the tyre on the ground.
  polygon(
    rubber,
    around(n, (a) => p(WHEEL_R, a), (n * 0.75) % 1),
    tyre,
    centre,
  );
  polygon(
    metal,
    around(n, (a) => p(0.215, a, y + side * 0.004)),
    silver,
    centre,
  );
  if (high)
    polygon(
      metal,
      around(6, (a) => p(0.08, a, y + side * 0.008)),
      chrome,
      centre,
    );
  for (let i = 0; i < n; i++) {
    const a = ((i + ((n * 0.75) % 1)) * 2 * Math.PI) / n,
      c = ((i + 1 + ((n * 0.75) % 1)) * 2 * Math.PI) / n;
    // The upper tread is hidden in the arch.
    if (Math.sin((a + c) / 2) < 0.3)
      quad(
        rubber,
        [p(WHEEL_R, a), p(WHEEL_R, c), p(WHEEL_R, c, side * 0.74), p(WHEEL_R, a, side * 0.74)],
        tyre,
        centre,
      );
  }
  if (high)
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 4,
        c = ((i + 1) * Math.PI) / 4;
      quad(
        rubber,
        [
          p(WHEEL_R, a, side * 0.893),
          p(WHEEL_R, c, side * 0.893),
          p(0.4, c, side * 0.893),
          p(0.4, a, side * 0.893),
        ],
        dark,
        centre,
      );
    }
}

function farWheel(rubber: MeshData, x: number, side: number, n: number): void {
  polygon(
    rubber,
    around(
      n,
      (a): Vec3 => [x + WHEEL_R * Math.cos(a), side * 0.895, WHEEL_R + WHEEL_R * Math.sin(a)],
      (n * 0.75) % 1,
    ),
    tyre,
    [x, 0, WHEEL_R],
  );
}

/** Door band (checks or a stripe) and, close up, the fleet number on the front wings. */
function livery(body: MeshData, scheme: TaxiScheme, level: number, seed: number): void {
  if (level === 0) return;
  const light = color(scheme.light),
    darker = color(scheme.dark);
  const x0 = -1.04,
    x1 = 0.84,
    z0 = 0.555,
    z1 = 0.675;
  const y = SIDE_Y + (level >= 3 ? 0.0012 : 0.003);
  const rect = (
    side: number,
    a: number,
    c: number,
    lo: number,
    hi: number,
    yy: number,
    p: Paint,
  ): void => {
    quad(
      body,
      [
        [a, side * yy, lo],
        [c, side * yy, lo],
        [c, side * yy, hi],
        [a, side * yy, hi],
      ],
      p,
      [(a + c) / 2, 0, (lo + hi) / 2],
    );
  };
  for (const side of [-1, 1] as const) {
    rect(side, x0, x1, z0, z1, y, light);
    if (level === 1) continue;
    if (scheme.band === 'stripe') {
      if (level >= 3)
        for (const z of [z0, z1 - 0.008]) rect(side, x0, x1, z, z + 0.008, y + 0.0006, darker);
      continue;
    }
    const rows = level === 2 ? 1 : 2;
    const size = (z1 - z0) / rows;
    const cols = Math.round((x1 - x0) / (level === 4 ? size : level === 3 ? 0.12 : 0.24));
    const step = (x1 - x0) / cols;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++)
        if ((r + c) % 2 === 0)
          rect(
            side,
            x0 + c * step,
            x0 + (c + 1) * step,
            z0 + r * size,
            z0 + (r + 1) * size,
            y + 0.0006,
            darker,
          );
  }
  if (level < 4) return;
  // A two-digit fleet number on each front wing, read from outside the car.
  const ink = color(scheme.ink);
  const number = 10 + ((((Math.trunc(seed) * 37) % 90) + 90) % 90);
  const wd = 0.036,
    hd = 0.065,
    st = 0.009,
    gap = 0.014;
  const segments: Record<string, readonly [number, number, number, number]> = {
    a: [0, wd, hd - st, hd],
    b: [wd - st, wd, hd / 2, hd],
    c: [wd - st, wd, 0, hd / 2],
    d: [0, wd, 0, st],
    e: [0, st, 0, hd / 2],
    f: [0, st, hd / 2, hd],
    g: [0, wd, (hd - st) / 2, (hd + st) / 2],
  };
  const DIGITS = [
    'abcdef',
    'bc',
    'abged',
    'abgcd',
    'fgbc',
    'afgcd',
    'afgedc',
    'abc',
    'abcdefg',
    'abcdfg',
  ];
  const digits = String(number).split('');
  const width = digits.length * wd + (digits.length - 1) * gap;
  for (const side of [-1, 1] as const) {
    const cx = 1.96;
    for (const [k, digit] of digits.entries())
      for (const name of DIGITS[Number(digit)] ?? '') {
        const [u0, u1, v0, v1] = segments[name] ?? [0, 0, 0, 0];
        const left = -width / 2 + k * (wd + gap);
        // On the +Y flank the reader's right is -X.
        const xa = cx - side * (left + u0),
          xc = cx - side * (left + u1);
        rect(side, Math.min(xa, xc), Math.max(xa, xc), 0.62 + v0, 0.62 + v1, SIDE_Y + 0.0012, ink);
      }
  }
}

/** The roof sign: a lit box with TAXI on both faces, a lit box alone far away. */
function roofSign(glow: MeshData, rubber: MeshData, level: number): void {
  const sx = 0.02,
    z0 = level >= 3 ? 1.48 : 1.46,
    z1 = z0 + 0.13,
    w = 0.25,
    bottom = 0.065,
    top = level >= 2 ? 0.05 : 0.065;
  const at = (d: number, y: number, z: number, out = 0): Vec3 => [
    sx + d * (bottom + ((top - bottom) * (z - z0)) / (z1 - z0) + out),
    y,
    z,
  ];
  const centre: Vec3 = [sx, 0, (z0 + z1) / 2];
  for (const d of [-1, 1])
    quad(glow, [at(d, -w, z0), at(d, w, z0), at(d, w, z1), at(d, -w, z1)], sign, centre);
  quad(glow, [at(-1, -w, z1), at(1, -w, z1), at(1, w, z1), at(-1, w, z1)], sign, centre);
  if (level >= 2)
    for (const y of [-w, w])
      quad(glow, [at(-1, y, z0), at(1, y, z0), at(1, y, z1), at(-1, y, z1)], sign, centre);
  if (level < 3) return;
  // Plinth on the roof.
  for (const d of [-1, 1])
    quad(
      rubber,
      [
        [sx + d * 0.075, -0.27, 1.45],
        [sx + d * 0.075, 0.27, 1.45],
        [sx + d * 0.075, 0.27, z0],
        [sx + d * 0.075, -0.27, z0],
      ],
      dark,
      centre,
    );
  // TAXI in dark letters, reading correctly from the front and from behind.
  const s = 0.014,
    lw = 0.055,
    lh = 0.07,
    gap = 0.018;
  const letters: readonly (readonly (readonly [number, number])[])[][] = [
    [
      [
        [0, lh - s],
        [lw, lh - s],
        [lw, lh],
        [0, lh],
      ],
      [
        [(lw - s) / 2, 0],
        [(lw + s) / 2, 0],
        [(lw + s) / 2, lh - s],
        [(lw - s) / 2, lh - s],
      ],
    ],
    [
      [
        [0, 0],
        [s, 0],
        [(lw + s) / 2, lh],
        [(lw - s) / 2, lh],
      ],
      [
        [lw - s, 0],
        [lw, 0],
        [(lw + s) / 2, lh],
        [(lw - s) / 2, lh],
      ],
      [
        [0.012, 0.022],
        [lw - 0.012, 0.022],
        [lw - 0.015, 0.034],
        [0.015, 0.034],
      ],
    ],
    [
      [
        [0, 0],
        [s + 0.002, 0],
        [lw, lh],
        [lw - s - 0.002, lh],
      ],
      [
        [lw - s - 0.002, 0],
        [lw, 0],
        [s + 0.002, lh],
        [0, lh],
      ],
    ],
    [
      [
        [(lw - s) / 2, 0],
        [(lw + s) / 2, 0],
        [(lw + s) / 2, lh],
        [(lw - s) / 2, lh],
      ],
    ],
  ];
  const span = letters.length * lw + (letters.length - 1) * gap;
  const base = z0 + (z1 - z0 - lh) / 2;
  for (const d of [-1, 1])
    for (const [k, strokes] of letters.entries())
      for (const stroke of strokes) {
        const points = stroke.map(([u, v]): Vec3 => {
          // From the front the reader's right is +Y; from behind it is -Y.
          const y = d * (-span / 2 + k * (lw + gap) + u);
          return at(d, y, base + v, 0.0015);
        });
        quad(rubber, points, dark, centre);
      }
}
