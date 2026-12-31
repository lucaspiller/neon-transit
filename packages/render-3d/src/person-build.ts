import type { Paint, Vec2, Vec3 } from '@neon-transit/assets';
import { MeshData, place, scale, shapes, srgb } from '@neon-transit/assets';
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import type { PersonType } from './person-tags.ts';
import {
  FEATURE,
  LEFT_ARM,
  LEFT_LEG,
  NECK,
  RIGHT_ARM,
  RIGHT_LEG,
  SEAT,
  TONE,
} from './person-tags.ts';

/**
 * The people's geometry: die-cast miniatures with a clear outline (a head a
 * little generous, a shoulder line, a coat tapering to the hem, two legs) and
 * no face, at three levels of detail. Every vertex is tagged (in the MeshData
 * `windows` and `facade` channels) with its tone, limb and joint, optional
 * part, level and shine, so one instanced draw can dress, pose and thin out
 * each person (see crowd-material.ts). Colours here are what is fixed; coat,
 * accent, skin and hair are white or as shot, for each person's tint.
 */

export const WHITE: Vec3 = [1, 1, 1];
const TROUSERS: Vec3 = scale(srgb(0x23252b), 0.85);
const DENIM: Vec3 = scale(srgb(0x2a3a5a), 0.8);
const SHOE: Vec3 = scale(srgb(0x141416), 0.9);
export const SKIN: Vec3 = scale(srgb(0xc49a7a), 0.75);
export const HAIR: Vec3 = scale(srgb(0x3a2a1e), 0.8);
const FELT: Vec3 = scale(srgb(0x2e2a26), 0.9);
const METAL: Vec3 = scale(srgb(0x2a2e36), 0.9);
const TYRE: Vec3 = scale(srgb(0x121214), 1);
/** Cool light: a phone, an earpiece, a badge. Linear albedo, times the vertex's shine. */
const COOL: Vec3 = srgb(0x7ad8ff);
const SCREEN: Vec3 = srgb(0xc8ecff);
const STRIP: Vec3 = srgb(0xd0d8da);

/** The height adult types are built at, before each person's `scale`. */
const ADULT = 1.75;
const KID = 1.2;

/** A part's tags, written into the vertex paint. */
interface Tag {
  readonly tone?: number;
  readonly limb?: number;
  /** The joint the limb turns about, (x, z) in the model. */
  readonly pivot?: Vec2;
  readonly feature?: number;
  /** Light it gives, times its colour. */
  readonly shine?: number;
}

/** One level of one model being built. */
class Model {
  readonly mesh = new MeshData();
  readonly level: number;
  constructor(level: number) {
    this.level = level;
  }

  paint(color: Vec3, tag: Tag = {}): Paint {
    const [px, pz] = tag.pivot ?? [0, 0];
    return {
      color,
      facade: [px, pz, tag.shine ?? 0, 0],
      windows: [tag.tone ?? TONE.fixed, tag.limb ?? 0, tag.feature ?? 0, this.level],
    };
  }

  add(part: MeshData, matrix?: Matrix4): void {
    this.mesh.append(part, matrix);
  }

  /** A square bar `w` by `d` from a to b. */
  rod(a: Vec3, b: Vec3, w: number, d: number, paint: Paint): void {
    const dir = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const length = dir.length();
    const turn = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), dir.normalize());
    const matrix = new Matrix4().compose(new Vector3(...a), turn, new Vector3(1, 1, 1));
    this.add(shapes.box(w, d, length, paint), matrix);
  }
}

/** A lathe turned to an oval: `sx` front to back, `sy` across, sheared forward by `lean` per metre up from `from`. */
function oval(sx: number, sy: number, lean = 0, from = 0, turn = 0): Matrix4 {
  const shear = new Matrix4().makeShear(0, 0, 0, 0, lean, 0);
  shear.premultiply(new Matrix4().makeTranslation(-lean * from, 0, 0));
  return shear
    .multiply(new Matrix4().makeScale(sx, sy, 1))
    .multiply(new Matrix4().makeRotationZ(turn));
}

/** How a standing type is cut. Shares are of the build height `h`. */
interface Cut {
  readonly h: number;
  /** The coat's outline from the hem up, (radius m, share of h), before the oval. */
  readonly coat: readonly Vec2[];
  readonly trousers: Vec3;
  readonly head: number;
  /** Forward lean of the body above the hips, m per m (the older walker's stoop). */
  readonly lean?: number;
  readonly hood?: boolean;
  readonly strips?: boolean;
}

const LONG_COAT: Cut = {
  h: ADULT,
  coat: [
    [0.17, 0.27],
    [0.162, 0.5],
    [0.2, 0.765],
  ],
  trousers: TROUSERS,
  head: 0.112,
};
const PARKA: Cut = {
  h: ADULT,
  coat: [
    [0.19, 0.43],
    [0.205, 0.6],
    [0.215, 0.765],
  ],
  trousers: TROUSERS,
  head: 0.112,
  hood: true,
  strips: true,
};
const HALF_COAT: Cut = {
  h: ADULT,
  coat: [
    [0.175, 0.36],
    [0.168, 0.52],
    [0.205, 0.765],
  ],
  trousers: TROUSERS,
  head: 0.112,
};
const ELDER: Cut = { ...LONG_COAT, lean: 0.2 };
const KID_PARKA: Cut = {
  h: KID,
  coat: [
    [0.15, 0.44],
    [0.16, 0.6],
    [0.16, 0.75],
  ],
  trousers: DENIM,
  head: 0.105,
  hood: true,
  strips: true,
};

const coatTop = (c: Cut): number => NECK * c.h - 0.015;
const shoulderZ = (c: Cut): number => 0.765 * c.h - 0.03;
const shoulderY = (c: Cut): number => (c.coat.at(-1)?.[0] ?? 0.2) * 1.25 - 0.04;
const hips = (c: Cut): number => 0.5 * c.h;
/** Where something at height z on the body ends up, given the stoop. */
const leanX = (c: Cut, z: number): number => (c.lean ?? 0) * Math.max(0, z - hips(c));

/** Two legs to the hips, shoes on, each swinging from its hip. */
function legs(m: Model, c: Cut): void {
  const hip = hips(c);
  const gap = c.h * 0.05;
  const w = c.h * 0.07;
  for (const side of [1, -1]) {
    const limb = side > 0 ? LEFT_LEG : RIGHT_LEG;
    const pivot: Vec2 = [0, hip];
    m.add(
      shapes.box(c.h * 0.085, w, hip, m.paint(c.trousers, { limb, pivot })),
      place(0, side * gap, 0),
    );
    if (m.level === 0) {
      m.add(
        shapes.box(c.h * 0.14, w * 0.95, c.h * 0.04, m.paint(SHOE, { limb, pivot })),
        place(c.h * 0.025, side * gap, 0),
      );
    }
  }
}

/** The coat from hem to neck: a broad shoulder line tapering to the hem. */
function coat(m: Model, c: Cut): void {
  const hem = (c.coat[0]?.[1] ?? 0.3) * c.h;
  const outline: Vec2[] = [[0, hem], ...c.coat.map(([r, z]): Vec2 => [r, z * c.h])];
  outline.push([0.085, coatTop(c)], [0, coatTop(c)]);
  const sides = m.level === 0 ? 8 : 4;
  m.add(
    shapes.lathe(outline, m.paint(WHITE, { tone: TONE.coat }), sides),
    oval(0.8, 1.25, c.lean, hips(c), m.level === 0 ? 0 : Math.PI / 4),
  );
  if (c.strips === true && m.level === 0) {
    // Reflective bands round the hem.
    const [r, z] = c.coat[0] ?? [0.2, 0.4];
    const band = m.paint(STRIP, { feature: FEATURE.strips, shine: 0.35 });
    m.add(
      shapes.lathe(
        [
          [r + 0.006, z * c.h + 0.04],
          [r + 0.008, z * c.h + 0.07],
        ],
        band,
        8,
      ),
      oval(0.8, 1.25, c.lean, hips(c)),
    );
  }
}

/** An arm from the shoulder to `hand`, a hand on it; swinging unless `limb` is 0. */
function arm(m: Model, c: Cut, side: number, hand: Vec3, limb: number, strips = false): void {
  const sz = shoulderZ(c);
  const shoulder: Vec3 = [leanX(c, sz), side * shoulderY(c), sz];
  const pivot: Vec2 = [shoulder[0], sz];
  const w = c.h * 0.055;
  if (m.level > 0) {
    // Past arm's reach the coat's outline carries the figure.
    return;
  }
  m.rod(shoulder, hand, w, w * 1.05, m.paint(scale(WHITE, 0.9), { tone: TONE.coat, limb, pivot }));
  m.add(
    shapes.box(0.07, 0.06, 0.09, m.paint(SKIN, { tone: TONE.skin, limb, pivot })),
    place(hand[0], hand[1], hand[2] - 0.08),
  );
  if (strips) {
    const band = m.paint(STRIP, { feature: FEATURE.strips, limb, pivot, shine: 0.35 });
    m.add(shapes.box(w + 0.012, w * 1.05 + 0.012, 0.03, band), place(hand[0], hand[1], hand[2]));
  }
}

/** Where a hanging, swinging hand is. */
const hangingHand = (c: Cut, side: number): Vec3 => [
  leanX(c, 0.42 * c.h) + 0.02,
  side * (shoulderY(c) + 0.015),
  0.42 * c.h,
];

/**
 * A head at (x, z) on a neck, and what may go on it: hair, a beanie, a brimmed
 * hat, a hood up or down, a scarf, an earpiece.
 */
function head(m: Model, x: number, z: number, r: number, hood: boolean, neck: number): void {
  const k = r / 0.112;
  const skin = m.paint(SKIN, { tone: TONE.skin });
  const at = place(x, 0, z);
  if (m.level === 2) {
    m.add(shapes.box(r * 1.8, r * 1.8, 0.22 * k, skin), at);
    m.add(
      shapes.box(
        r * 1.9,
        r * 1.9,
        0.07 * k,
        m.paint(WHITE, { tone: TONE.accent, feature: FEATURE.beanie }),
      ),
      place(x, 0, z + 0.17 * k),
    );
    return;
  }
  const near = m.level === 0;
  const lathe = (outline: readonly Vec2[], paint: Paint, sides: number, dx = 0): void => {
    m.add(
      shapes.lathe(
        outline.map(([a, b]): Vec2 => [a * k, b * k]),
        paint,
        sides,
      ),
      place(x + dx, 0, z, near ? 0 : Math.PI / 4),
    );
  };
  const sides = near ? 6 : 4;
  lathe(
    near
      ? [
          [0, 0],
          [0.084, 0.015],
          [0.112, 0.1],
          [0.098, 0.185],
          [0, 0.235],
        ]
      : [
          [0, 0],
          [0.12, 0.1],
          [0, 0.235],
        ],
    skin,
    sides,
  );
  const hat = (feature: number, tone: number, color: Vec3): Paint =>
    m.paint(color, { tone, feature });
  if (near) {
    lathe(
      [
        [0.116, 0.115],
        [0.102, 0.2],
        [0, 0.25],
      ],
      hat(FEATURE.hair, TONE.hair, HAIR),
      6,
      -0.008,
    );
    lathe(
      [
        [0.121, 0.09],
        [0.119, 0.17],
        [0.08, 0.245],
        [0, 0.272],
      ],
      hat(FEATURE.beanie, TONE.accent, WHITE),
      6,
    );
    lathe(
      [
        [0, 0.15],
        [0.175, 0.152],
        [0.104, 0.178],
        [0.099, 0.28],
        [0, 0.285],
      ],
      hat(FEATURE.brim, TONE.fixed, FELT),
      6,
    );
  } else {
    lathe(
      [
        [0, 0.12],
        [0.13, 0.12],
        [0, 0.27],
      ],
      hat(FEATURE.beanie, TONE.accent, WHITE),
      4,
    );
    lathe(
      [
        [0, 0.12],
        [0.13, 0.12],
        [0, 0.25],
      ],
      hat(FEATURE.hair, TONE.hair, HAIR),
      4,
    );
  }
  if (hood) {
    lathe(
      near
        ? [
            [0.14, -0.03],
            [0.145, 0.1],
            [0.12, 0.22],
            [0, 0.29],
          ]
        : [
            [0, 0.02],
            [0.15, 0.02],
            [0, 0.29],
          ],
      m.paint(scale(WHITE, 0.85), { tone: TONE.coat, feature: FEATURE.hoodUp }),
      sides,
      -0.035,
    );
    if (near) {
      m.add(
        shapes.lathe(
          [
            [0.13 * k, 0],
            [0.15 * k, 0.05],
            [0.1 * k, 0.1],
          ],
          m.paint(scale(WHITE, 0.8), { tone: TONE.coat, feature: FEATURE.hoodDown }),
          6,
        ),
        new Matrix4()
          .makeTranslation(x - 0.05, 0, z - 0.06)
          .multiply(new Matrix4().makeScale(1, 1.3, 1)),
      );
    }
  }
  // A scarf round the neck, its end down the front.
  const scarf = m.paint(WHITE, { tone: TONE.accent, feature: FEATURE.scarf });
  if (near) {
    m.add(
      shapes.lathe(
        [
          [0.118 * k, 0],
          [0.124 * k, 0.045],
          [0.096 * k, 0.08],
        ],
        scarf,
        6,
      ),
      new Matrix4()
        .makeTranslation(x, 0, neck - 0.05)
        .multiply(new Matrix4().makeScale(0.95, 1.2, 1)),
    );
    m.add(shapes.box(0.03, 0.075, 0.26 * k, scarf), place(x + 0.14 * k, 0.06, neck - 0.31 * k));
    m.add(
      shapes.box(0.024, 0.012, 0.03, m.paint(COOL, { feature: FEATURE.earpiece, shine: 3 })),
      place(x + 0.01, r + 0.004, z + 0.09 * k),
    );
  } else {
    m.add(shapes.box(0.2 * k, 0.36 * k, 0.07, scarf), place(x, 0, neck - 0.06));
  }
}

/** A standing figure of cut `c`: legs, coat, arms to `hands`, head and headwear, gadgets. */
function standing(
  m: Model,
  c: Cut,
  hands: { left?: Vec3; right?: Vec3; rightLimb?: number } = {},
): void {
  if (m.level === 2) {
    m.add(
      shapes.box(
        0.28 * (c.h / ADULT),
        0.44 * (c.h / ADULT),
        coatTop(c),
        m.paint(WHITE, { tone: TONE.coat }),
      ),
    );
    head(m, leanX(c, coatTop(c)), coatTop(c) - 0.01, c.head, false, coatTop(c));
    return;
  }
  if (m.level === 1) {
    // One block for both legs: at this range they read as one.
    m.add(
      shapes.box(c.h * 0.09, c.h * 0.15, (c.coat[0]?.[1] ?? 0.4) * c.h + 0.02, m.paint(c.trousers)),
    );
  } else {
    legs(m, c);
  }
  coat(m, c);
  const strips = c.strips === true;
  arm(m, c, 1, hands.left ?? hangingHand(c, 1), hands.left === undefined ? LEFT_ARM : 0, strips);
  const right = hands.right ?? hangingHand(c, -1);
  const rightLimb = hands.rightLimb ?? (hands.right === undefined ? RIGHT_ARM : 0);
  arm(m, c, -1, right, rightLimb, strips);
  const top = coatTop(c);
  head(m, leanX(c, top), top - 0.01, c.head, c.hood === true, top);
  if (m.level === 0) {
    // A phone lit in the right hand, a badge on the chest.
    const pivot: Vec2 = [leanX(c, shoulderZ(c)), shoulderZ(c)];
    m.add(
      shapes.box(
        0.075,
        0.016,
        0.12,
        m.paint(SCREEN, { feature: FEATURE.phone, shine: 2.2, limb: rightLimb, pivot }),
      ),
      place(right[0] + 0.05, right[1] + 0.02, right[2] - 0.1),
    );
    const chest = 0.62 * c.h;
    m.add(
      shapes.box(0.012, 0.05, 0.035, m.paint(COOL, { feature: FEATURE.badge, shine: 1.6 })),
      place(leanX(c, chest) + 0.2 * 0.8 + 0.004, 0.08, chest),
    );
  }
}

/** An umbrella held at `hand`, its canopy over the head; a lit rim on some. */
function umbrella(m: Model, hand: Vec3, top: number): void {
  const canopy = m.paint(WHITE, { tone: TONE.accent });
  const over: Vec3 = [0.12, -0.08, top];
  if (m.level === 2) {
    m.add(shapes.box(0.95, 0.95, 0.08, canopy), place(over[0], over[1], top));
    return;
  }
  m.rod(hand, [over[0], over[1], top + 0.26], 0.022, 0.022, m.paint(METAL));
  const near = m.level === 0;
  m.add(
    shapes.lathe(
      near
        ? [
            [0, 0.07],
            [0.56, 0],
            [0.46, 0.14],
            [0.26, 0.235],
            [0, 0.28],
          ]
        : [
            [0, 0.05],
            [0.56, 0],
            [0, 0.28],
          ],
      canopy,
      near ? 8 : 6,
    ),
    place(over[0], over[1], top),
  );
  if (near) {
    m.add(
      shapes.lathe(
        [
          [0.565, -0.012],
          [0.565, 0.012],
        ],
        m.paint(COOL, { feature: FEATURE.rim, shine: 1.5 }),
        8,
      ),
      place(over[0], over[1], top),
    );
  }
}

/** A wheeled cabin bag behind, its handle in the right hand. */
function cabinBag(m: Model, hand: Vec3): void {
  const body = m.paint(scale(WHITE, 0.5), { tone: TONE.accent });
  const tilt = new Matrix4().makeRotationY(0.35);
  const at = new Matrix4().makeTranslation(-0.62, hand[1], 0.05).multiply(tilt);
  m.add(shapes.box(0.22, 0.36, 0.52, body), at);
  if (m.level > 0) {
    return;
  }
  const top = new Vector3(0.02, 0, 0.52).applyMatrix4(at);
  m.rod([top.x, top.y, top.z], hand, 0.018, 0.018, m.paint(METAL));
  for (const s of [-0.13, 0.13]) {
    m.add(shapes.box(0.06, 0.04, 0.06, m.paint(TYRE)), place(-0.66, hand[1] + s, 0));
  }
}

/** A pram pushed ahead, both hands on its bar. */
function pram(m: Model, bar: number): void {
  const body = m.paint(scale(WHITE, 0.55), { tone: TONE.accent });
  m.add(shapes.box(0.62, 0.46, 0.34, body), place(0.92, 0, 0.36));
  if (m.level > 0) {
    m.add(shapes.box(0.12, 0.4, 0.3, m.paint(METAL)), place(0.5, 0, 0.7));
    return;
  }
  // The hood over the back half, the bar and the frame to it, four wheels.
  m.add(shapes.box(0.3, 0.48, 0.3, body), place(0.75, 0, 0.7, 0, [1, 1, 1]));
  const metal = m.paint(METAL);
  m.rod([0.46, -0.21, bar], [0.46, 0.21, bar], 0.025, 0.025, metal);
  for (const s of [-0.2, 0.2]) {
    m.rod([0.46, s, bar], [0.64, s, 0.5], 0.02, 0.02, metal);
  }
  for (const [x, y] of [
    [0.7, -0.24],
    [0.7, 0.24],
    [1.14, -0.24],
    [1.14, 0.24],
  ] as const) {
    m.add(
      shapes.cylinder(0.11, 0.04, m.paint(TYRE), 6),
      new Matrix4()
        .makeTranslation(x, y - Math.sign(y) * 0.02, 0.11)
        .multiply(new Matrix4().makeRotationX(Math.PI / 2)),
    );
  }
}

/** Where a dog walks, beside its owner on the left. */
const DOG: Vec2 = [0.75, 0.62];

/** A dog on a lead, at DOG from its owner, trotting with diagonal legs together. */
function dog(m: Model): void {
  const [ox, oy] = DOG;
  const fur = m.paint(WHITE, { tone: TONE.coat });
  if (m.level === 2) {
    m.add(shapes.box(0.6, 0.2, 0.45, fur), place(ox, oy, 0));
    return;
  }
  m.add(shapes.box(0.52, 0.18, 0.2, fur), place(ox, oy, 0.27));
  m.add(shapes.box(0.17, 0.14, 0.15, fur), place(ox + 0.34, oy, 0.4));
  if (m.level === 1) {
    m.add(shapes.box(0.5, 0.14, 0.28, fur), place(ox, oy, 0));
    return;
  }
  const dark = m.paint(scale(WHITE, 0.6), { tone: TONE.coat });
  m.add(shapes.box(0.11, 0.08, 0.07, dark), place(ox + 0.47, oy, 0.42));
  for (const s of [-0.045, 0.045]) {
    m.add(shapes.box(0.04, 0.04, 0.07, dark), place(ox + 0.3, oy + s, 0.54));
  }
  m.rod([ox - 0.25, oy, 0.42], [ox - 0.38, oy, 0.6], 0.035, 0.035, fur);
  for (const [dx, dy, limb] of [
    [0.2, 0.06, LEFT_LEG],
    [0.2, -0.06, RIGHT_LEG],
    [-0.2, 0.06, RIGHT_LEG],
    [-0.2, -0.06, LEFT_LEG],
  ] as const) {
    m.add(
      shapes.box(
        0.055,
        0.055,
        0.3,
        m.paint(WHITE, { tone: TONE.coat, limb, pivot: [ox + dx, 0.3] }),
      ),
      place(ox + dx, oy + dy, 0),
    );
  }
  // The lead, from the owner's left hand to the collar, in the accent colour.
  m.rod(
    [0.03, 0.25, 0.72],
    [ox + 0.28, oy, 0.47],
    0.014,
    0.014,
    m.paint(WHITE, { tone: TONE.accent }),
  );
}

/**
 * A person sat on a seat SEAT high, facing +x (a table ahead), their seat's
 * middle at the origin: leaning in a little, forearms on the table.
 */
function sitting(m: Model): void {
  const lean = 0.12;
  const c: Cut = { ...LONG_COAT, lean };
  const top = SEAT + 0.54;
  const lx = (z: number): number => lean * (z - SEAT);
  if (m.level === 2) {
    m.add(
      shapes.box(0.3, 0.44, top - SEAT, m.paint(WHITE, { tone: TONE.coat })),
      place(0.03, 0, SEAT),
    );
    m.add(shapes.box(0.45, 0.3, 0.14, m.paint(TROUSERS)), place(0.2, 0, SEAT - 0.02));
    head(m, lx(top), top - 0.01, c.head, false, top);
    return;
  }
  const near = m.level === 0;
  const trousers = m.paint(TROUSERS);
  if (near) {
    for (const side of [1, -1]) {
      m.add(shapes.box(0.44, 0.125, 0.14, trousers), place(0.19, side * 0.085, SEAT - 0.01));
      m.add(shapes.box(0.12, 0.115, SEAT, trousers), place(0.4, side * 0.085, 0));
    }
  } else {
    m.add(shapes.box(0.44, 0.3, 0.14, trousers), place(0.19, 0, SEAT - 0.01));
    m.add(shapes.box(0.12, 0.28, SEAT, trousers), place(0.4, 0, 0));
  }
  const outline: Vec2[] = [
    [0, SEAT],
    [0.17, SEAT],
    [0.162, SEAT + 0.16],
    [0.2, top - 0.08],
    [0.085, top],
    [0, top],
  ];
  m.add(
    shapes.lathe(outline, m.paint(WHITE, { tone: TONE.coat }), near ? 8 : 4),
    oval(0.8, 1.25, lean, SEAT, near ? 0 : Math.PI / 4),
  );
  const sleeve = m.paint(scale(WHITE, 0.9), { tone: TONE.coat });
  for (const side of [1, -1]) {
    const sz = top - 0.08;
    const shoulder: Vec3 = [lx(sz), side * 0.215, sz];
    const elbow: Vec3 = [0.1, side * 0.225, SEAT + 0.25];
    const hand: Vec3 = [0.36, side * 0.12, 0.77];
    m.rod(shoulder, elbow, 0.095, 0.1, sleeve);
    m.rod(elbow, hand, 0.09, 0.09, sleeve);
    if (near) {
      m.add(
        shapes.box(0.09, 0.065, 0.05, m.paint(SKIN, { tone: TONE.skin })),
        place(hand[0] + 0.03, hand[1], hand[2] - 0.02),
      );
    }
  }
  head(m, lx(top), top - 0.01, c.head, false, top);
  if (near) {
    m.add(
      shapes.box(0.13, 0.07, 0.012, m.paint(SCREEN, { feature: FEATURE.phone, shine: 1.8 })),
      place(0.44, -0.1, 0.765, 0.3),
    );
  }
}

/** One level of a type, all its optional parts on. */
export function buildLevel(type: PersonType, level: number): MeshData {
  const m = new Model(level);
  switch (type) {
    case 'commuter':
      standing(m, LONG_COAT);
      break;
    case 'parka':
      standing(m, PARKA);
      break;
    case 'umbrella': {
      const hand: Vec3 = [0.3, -0.2, 1.08];
      standing(m, HALF_COAT, { right: hand });
      umbrella(m, hand, 1.88);
      break;
    }
    case 'elder': {
      const hand: Vec3 = [0.3, -0.26, 0.76];
      standing(m, ELDER, { right: hand, rightLimb: RIGHT_ARM });
      if (level === 0) {
        m.rod(
          hand,
          [0.42, -0.28, 0],
          0.024,
          0.024,
          m.paint(FELT, {
            limb: RIGHT_ARM,
            pivot: [leanX(ELDER, shoulderZ(ELDER)), shoulderZ(ELDER)],
          }),
        );
      }
      break;
    }
    case 'kid':
      standing(m, KID_PARKA);
      break;
    case 'bag': {
      const hand: Vec3 = [-0.3, -0.27, 0.8];
      standing(m, LONG_COAT, { right: hand });
      cabinBag(m, hand);
      break;
    }
    case 'pram': {
      const bar = 0.98;
      standing(m, HALF_COAT, { left: [0.44, 0.2, bar], right: [0.44, -0.2, bar] });
      pram(m, bar);
      break;
    }
    case 'dog':
      dog(m);
      break;
    case 'sitter':
      sitting(m);
      break;
  }
  return m.mesh;
}
