import type { LandUse } from '@neon-transit/core';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { shows, showsGlow, showsLine } from '../kit/detail.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { box, cylinder, lathe } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { signPaint } from '../components.ts';

/**
 * What stands between a building's front and the pavement: the path people
 * walk out of the door on, steps where the building sits above the ground,
 * and the garden, forecourt or yard round it, dressed for the kind of
 * building. Modelled in a frame at the door: origin on the wall at floor
 * level, +y out along the path to the pavement, +x along the front, z up.
 */
export const FRONTAGE_STYLES = ['house', 'tenement', 'midrise', 'tower', 'shed'] as const;
export type FrontageStyle = (typeof FRONTAGE_STYLES)[number];

export interface FrontageInput {
  readonly style: FrontageStyle;
  readonly seed: number;
  /** Metres from the wall to the back of the pavement, along +y. */
  readonly length: number;
  /**
   * The ground's height under the path, less the floor's, every
   * FRONTAGE_STEP metres from the wall out; the last is at `length`.
   */
  readonly ground: readonly number[];
  /** Clear metres either side of the path's middle (toward -x, toward +x): the front's width. */
  readonly room: readonly [number, number];
  /** Radians from the path round to the wall's outward normal: door pieces lie on the wall. */
  readonly skew: number;
  /** Shops on the ground floor: a paved forecourt rather than a garden. */
  readonly retail: boolean;
  /** The building's main use: offices get a granite forecourt, industry a yard. */
  readonly use: LandUse;
  /**
   * How the ground climbs along +x, metres a metre, sampled with `ground`;
   * the last is the pavement's. The frontage leans to it, but for the door's
   * landing and steps, which come in level from the door.
   */
  readonly cross: readonly number[];
  /**
   * The lowest ground under a forecourt's paving at each of `ground`'s
   * samples, less the floor and the cross lean, so the paving's sides reach
   * down to it. Absent: the paving's sides go the usual skirt under `ground`.
   */
  readonly under?: readonly number[];
}

/** Metres between FrontageInput.ground's samples. */
export const FRONTAGE_STEP = 2;

/** Paving sits this far over the ground, so the terrain doesn't show through. */
const LIFT = 0.04;
/** And its edges go this far under, so a slope doesn't leave a gap below them. */
const SKIRT = 0.25;
/** Riser of a front step, metres. */
const RISE = 0.17;

const PAVING: Readonly<Record<FrontageStyle, readonly number[]>> = {
  house: [0x4e4a44, 0x55504a, 0x4a4640, 0x58524a],
  tenement: [0x4a4846, 0x504e4b],
  midrise: [0x4a4c50, 0x505256],
  tower: [0x5a5856, 0x625f5c],
  // Yard concrete: darker than the pavers, so a lit yard reads a little over the road, not white.
  shed: [0x2b2c2b, 0x2e2d2b, 0x292a2c],
};
const LEAVES = [0x1d3519, 0x22401c, 0x29461f, 0x1f3a24];
const FLOWERS = [0x8a2433, 0x9a7420, 0x5a3478, 0xa8a49a, 0x9a4a22];

export function frontage(input: FrontageInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const { length, style } = input;
  const ground = groundOf(input);
  const office = input.use === 'office' && style !== 'house';
  const forecourt = hasForecourt(input);
  const pathWidth = { house: 1.2, tenement: 1.8, midrise: 2.4, tower: 3, shed: 3 }[style];
  const paving = srgb(random.pick(PAVING[style]));

  // The door: a landing at floor level and steps down to the ground.
  const flight = frontageFlight(input) ?? { landing: 0, steps: 0, tread: 0, foot: 0 };
  const start = flight.foot;
  const width = pathWidth + 0.5;
  if (flight.steps > 0) {
    const { landing, steps, tread } = flight;
    const drop = -ground(start);
    const stone: Paint = { color: srgb(0x3e3b38) };
    b.add(
      'stone',
      slab(ground, -width / 2, width / 2, 0, landing, () => 0, stone),
    );
    for (let i = 1; i < steps; i++) {
      const y0 = landing + (i - 1) * tread;
      b.add(
        'stone',
        slab(ground, -width / 2, width / 2, y0, y0 + tread, () => -i * (drop / steps), stone),
      );
    }
  }

  if (forecourt) {
    paveForecourt(b, input, ground, start, paving);
  } else if (start < length) {
    b.add('paving', pave(ground, -pathWidth / 2, pathWidth / 2, start, length, { color: paving }));
    // A darker edging either side of the path.
    if (shows(0.12)) {
      const edging: Paint = { color: scale(paving, 0.6) };
      const w = pathWidth / 2;
      b.add(
        'stone',
        slab(ground, -w - 0.12, -w, start, length, (y) => ground(y) + LIFT + 0.03, edging),
      );
      b.add(
        'stone',
        slab(ground, w, w + 0.12, start, length, (y) => ground(y) + LIFT + 0.03, edging),
      );
    }
  }

  const frame = new Dresser(b, ground, random);
  switch (style) {
    case 'house':
      dressHouse(frame, input, pathWidth, start);
      break;
    case 'tenement':
    case 'midrise':
      if (office) {
        dressOffice(frame, input);
      } else if (forecourt) {
        dressForecourt(frame, input);
      } else {
        dressGarden(frame, input, pathWidth, start);
      }
      if (style === 'midrise' && !input.retail) {
        entrance(b, input.skew, random);
      }
      break;
    case 'tower':
      dressPlaza(frame, input);
      entrance(b, input.skew, random);
      break;
    case 'shed':
      dressYard(frame, input);
      break;
  }
  return leaned(b.build(), input);
}

/**
 * A build with z raised by the cross slope × x, so it lies on ground that
 * slopes across the frame. Within `level` of the door's line the lean comes
 * in from none at the door to full at the pavement, keeping the landing
 * level. Verticals stay vertical.
 */
function leaned(build: AssetBuild, input: FrontageInput): AssetBuild {
  if (input.cross.every((c) => c === 0) || input.length <= 0) {
    return build;
  }
  const lift = (x: number, y: number): number => leanAt(input, x, y);
  for (const mesh of build.parts.values()) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      p[i + 2] = (p[i + 2] ?? 0) + lift(p[i] ?? 0, p[i + 1] ?? 0);
    }
  }
  return {
    parts: build.parts,
    lights: build.lights.map((l) => ({
      ...l,
      position: [l.position[0], l.position[1], l.position[2] + lift(l.position[0], l.position[1])],
    })),
  };
}

/**
 * How much a frontage's build is raised at (x, y) by its cross lean (see
 * `leaned`), metres. The door's own width, `level` each side, stays level.
 */
function leanAt(input: FrontageInput, x: number, y: number): number {
  const { length } = input;
  if (input.cross.every((c) => c === 0) || length <= 0) {
    return 0;
  }
  const pathWidth = { house: 1.2, tenement: 1.8, midrise: 2.4, tower: 3, shed: 3 }[input.style];
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  const level = (pathWidth + 0.5) / 2;
  return (
    sampled(input.cross, length)(y) *
    x *
    Math.max(clamp(y / length), clamp((Math.abs(x) - level) / 2))
  );
}

/**
 * The top of a forecourt's paving at frame point (x, y), metres over the
 * floor: what everything that stands on the forecourt (tables, boards, the
 * dressing's planters) takes its height from, so it sits on the paving.
 */
export function forecourtTop(input: FrontageInput): (x: number, y: number) => number {
  const ground = groundOf(input);
  return (x, y) => ground(y) + LIFT + leanAt(input, x, y);
}

/** How far the lean lifts the build at frame point (x, y): `forecourtTop` less the paving itself. */
export function frontageLean(input: FrontageInput): (x: number, y: number) => number {
  return (x, y) => leanAt(input, x, y);
}

/** The door's steps: a landing at floor level, then `steps` risers down to the ground at `foot`. */
export interface FrontageFlight {
  readonly landing: number;
  readonly steps: number;
  readonly tread: number;
  /** Where the steps meet the ground, metres out from the door. */
  readonly foot: number;
}

/** No frontage when the door is more steps than this above the ground. */
const MOST_STEPS = 18;
/** The shallowest and deepest treads the door's steps take. */
const TREADS = [0.25, 0.32] as const;

/**
 * The steps down from the door to the ground, the flight running out until
 * it meets the falling ground. None when the door is at the ground;
 * undefined when the ground falls too fast for steps to reach it short of
 * the pavement, and the frontage should not be built.
 */
export function frontageFlight(input: FrontageInput): FrontageFlight | undefined {
  const ground = groundOf(input);
  const { length } = input;
  if (-ground(Math.min(1.2, length)) <= 0.08) {
    return { landing: 0, steps: 0, tread: 0, foot: 0 };
  }
  const landing = Math.min(1.1, length * 0.3);
  for (let foot = landing; foot <= length - 0.3; foot += 0.05) {
    const steps = Math.max(1, Math.ceil(-ground(foot) / RISE));
    if (steps > MOST_STEPS) {
      return undefined;
    }
    if (landing + (steps - 1) * TREADS[0] <= foot) {
      const tread = steps > 1 ? Math.min(TREADS[1], (foot - landing) / (steps - 1)) : 0;
      return { landing, steps, tread, foot: landing + (steps - 1) * tread };
    }
  }
  return undefined;
}

/** The ground's height at y metres out, from the samples. */
function groundOf(input: FrontageInput): (y: number) => number {
  return sampled(input.ground, input.length);
}

/** A value sampled every FRONTAGE_STEP metres out to `length`, between the samples. */
function sampled(ground: readonly number[], length: number): (y: number) => number {
  return (y: number): number => {
    const t = Math.min(Math.max(y, 0), length) / FRONTAGE_STEP;
    const i = Math.min(Math.floor(t), ground.length - 2);
    if (i < 0) {
      return ground[0] ?? 0;
    }
    const a = ground[i] ?? 0;
    const b = ground[i + 1] ?? a;
    const span = Math.min(FRONTAGE_STEP, length - i * FRONTAGE_STEP);
    const u = span > 0 ? Math.min(1, (y - i * FRONTAGE_STEP) / span) : 0;
    return a + (b - a) * u;
  };
}

/**
 * The y values from y0 to y1 where the ground's slope changes, ends
 * included. Samples on a straight run are left out, so flat ground is one
 * piece however long.
 */
function breaks(ground: (y: number) => number, y0: number, y1: number): number[] {
  const out = [y0];
  for (
    let y = (Math.floor(y0 / FRONTAGE_STEP) + 1) * FRONTAGE_STEP;
    y < y1 - 1e-6;
    y += FRONTAGE_STEP
  ) {
    const last = out[out.length - 1] ?? y0;
    const next = Math.min(y + FRONTAGE_STEP, y1);
    const between = ground(last) + ((ground(next) - ground(last)) * (y - last)) / (next - last);
    if (Math.abs(ground(y) - between) > 0.02) {
      out.push(y);
    }
  }
  out.push(y1);
  return out;
}

/**
 * A slab from x0 to x1 and y0 to y1 with its top at top(y), bent at each
 * ground sample, and sides down past the ground.
 */
function slab(
  ground: (y: number) => number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  top: (y: number) => number,
  paint: Paint,
  mesh = new MeshData(),
  size = 1,
  under = ground,
): MeshData {
  if (y1 - y0 < 1e-3 || x1 - x0 < 1e-3) {
    return mesh;
  }
  const ys = breaks(ground, y0, y1);
  const low = (y: number): number => Math.min(top(y), under(y)) - SKIRT;
  for (let k = 0; k + 1 < ys.length; k++) {
    const a = ys[k] ?? 0;
    const c = ys[k + 1] ?? 0;
    const za = top(a);
    const zc = top(c);
    mesh.quad([x0, a, za], [x1, a, za], [x1, c, zc], [x0, c, zc], paint, [
      [x0 / size, a / size],
      [x1 / size, a / size],
      [x1 / size, c / size],
      [x0 / size, c / size],
    ]);
    mesh.quad([x0, c, low(c)], [x0, a, low(a)], [x0, a, za], [x0, c, zc], paint);
    mesh.quad([x1, a, low(a)], [x1, c, low(c)], [x1, c, zc], [x1, a, za], paint);
  }
  const zs = top(y0);
  const ze = top(y1);
  mesh.quad([x1, y0, low(y0)], [x0, y0, low(y0)], [x0, y0, zs], [x1, y0, zs], paint);
  mesh.quad([x0, y1, low(y1)], [x1, y1, low(y1)], [x1, y1, ze], [x0, y1, ze], paint);
  return mesh;
}

/**
 * Paving over the ground from x0 to x1, y0 to y1: one slab, its flags drawn
 * by the paving shader, `size` times their usual size.
 */
function pave(
  ground: (y: number) => number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  paint: Paint,
  size = 1,
  under = ground,
): MeshData {
  return slab(ground, x0, x1, y0, y1, (y) => ground(y) + LIFT, paint, new MeshData(), size, under);
}

/** Forecourts are paved wall to pavement across the whole front; other fronts get a path. */
export function hasForecourt(input: FrontageInput): boolean {
  const { style } = input;
  return (
    style === 'shed' ||
    (input.use === 'office' && style !== 'house') ||
    style === 'tower' ||
    (style !== 'house' && input.retail && input.length < 14)
  );
}

/** A forecourt's paving, wall to pavement, either side of the door's steps. */
function paveForecourt(
  b: AssetBuilder,
  input: FrontageInput,
  ground: (y: number) => number,
  start: number,
  paving: Paint['color'],
): void {
  const { length, style } = input;
  const [left, right] = input.room;
  const width = { house: 1.2, tenement: 1.8, midrise: 2.4, tower: 3, shed: 3 }[style] + 0.5;
  // Yards are cast in big concrete bays, offices in broad granite slabs.
  const size = style === 'shed' ? 4.5 : input.use === 'office' ? 1.4 : 1;
  const under = input.under === undefined ? ground : sampled(input.under, length);
  b.add('paving', pave(ground, -left, right, start, length, { color: paving }, size, under));
  // Beside the steps, down at the ground.
  if (start > 0) {
    b.add('paving', pave(ground, -left, -width / 2, 0, start, { color: paving }, size, under));
    b.add('paving', pave(ground, width / 2, right, 0, start, { color: paving }, size, under));
  }
}

/**
 * Only the paving of a frontage with a forecourt, the same slabs in the same
 * colour as `frontage` lays; undefined for one that is a path. For the levels
 * too far for the rest of the frontage to show, where a yard still reads as a
 * pale slab beside the street.
 */
export function forecourtPaving(input: FrontageInput): AssetBuild | undefined {
  if (!hasForecourt(input)) {
    return undefined;
  }
  const flight = frontageFlight(input);
  if (flight === undefined) {
    return undefined;
  }
  const paving = srgb(new Random(input.seed).pick(PAVING[input.style]));
  const b = new AssetBuilder();
  paveForecourt(b, input, groundOf(input), flight.foot, paving);
  return b.build();
}

/** Places things on the ground in the door's frame. */
class Dresser {
  readonly b: AssetBuilder;
  readonly ground: (y: number) => number;
  readonly random: Random;

  constructor(b: AssetBuilder, ground: (y: number) => number, random: Random) {
    this.b = b;
    this.ground = ground;
    this.random = random;
  }

  /** A box w by d by h standing on the ground at (x, y), sunk a little so a slope doesn't lift it. */
  box(
    material: 'stone' | 'metal' | 'paint' | 'rubber',
    x: number,
    y: number,
    w: number,
    d: number,
    h: number,
    paint: Paint,
  ): void {
    if (!shows(Math.min(Math.max(w, d), h))) {
      return;
    }
    const sink = 0.15 + slopeUnder(this.ground, y, d);
    this.b.add(material, box(w, d, h + sink, paint), place(x, y, this.ground(y) - sink));
  }

  /**
   * A run of box from y0 to y1 at x, w wide: one piece per straight run of
   * ground, split again where its flat top would leave the ground by much.
   */
  runY(x: number, y0: number, y1: number, w: number, h: number, paint: Paint): void {
    const ys = breaks(this.ground, y0, y1);
    for (let i = 0; i + 1 < ys.length; i++) {
      const from = ys[i] ?? y0;
      const to = ys[i + 1] ?? y1;
      const fall = Math.abs(this.ground(to) - this.ground(from));
      const pieces = Math.max(1, Math.ceil(fall / 0.15));
      for (let k = 0; k < pieces; k++) {
        const a = from + ((to - from) * k) / pieces;
        const c = from + ((to - from) * (k + 1)) / pieces;
        this.box('stone', x, (a + c) / 2, w, c - a, h, paint);
      }
    }
  }

  /** A rounded shrub r across, h tall. */
  bush(x: number, y: number, r: number, h: number): void {
    if (!shows(Math.min(r * 2, h))) {
      return;
    }
    const paint: Paint = {
      color: scale(srgb(this.random.pick(LEAVES)), this.random.range(0.85, 1.2)),
    };
    const mesh = lathe(
      [
        [0, -0.1],
        [r * 0.7, 0],
        [r, h * 0.45],
        [r * 0.7, h * 0.85],
        [0, h],
      ],
      paint,
      7,
    );
    this.b.add('stone', mesh, place(x, y, this.ground(y), this.random.range(0, Math.PI)));
  }

  /** A small street tree: a trunk and a rounded crown. */
  tree(x: number, y: number, height: number): void {
    const z = this.ground(y);
    if (showsLine(0.14)) {
      this.b.add(
        'stone',
        cylinder(0.12, height * 0.55, { color: srgb(0x2a2018) }, 6),
        place(x, y, z - 0.2),
      );
    }
    const r = height * 0.3;
    if (shows(r)) {
      const paint: Paint = {
        color: scale(srgb(this.random.pick(LEAVES)), this.random.range(0.9, 1.2)),
      };
      const crown = lathe(
        [
          [0, 0],
          [r * 0.8, r * 0.3],
          [r, r * 0.95],
          [r * 0.75, r * 1.6],
          [0, r * 1.9],
        ],
        paint,
        6,
      );
      this.b.add('stone', crown, place(x, y, z + height * 0.4, this.random.range(0, Math.PI)));
    }
  }

  /** A bed of flowers from y0 to y1 at x: dark soil and dots of colour. */
  flowers(x: number, y0: number, y1: number, w: number): void {
    if (!shows(w)) {
      return;
    }
    this.runY(x, y0, y1, w, 0.1, { color: srgb(0x1e1812) });
    if (!shows(0.15)) {
      return;
    }
    // Clumps of leaves, some in flower, in two colours.
    const colors = [srgb(this.random.pick(FLOWERS)), srgb(this.random.pick(FLOWERS))];
    for (let y = y0 + 0.25; y < y1 - 0.2; y += this.random.range(0.45, 0.8)) {
      const dx = this.random.range(-w / 3, w / 3);
      const h = this.random.range(0.15, 0.4);
      const s = this.random.range(0.18, 0.3);
      const bloom = this.random.chance(0.55);
      const leaf = srgb(this.random.pick(LEAVES));
      const color = bloom ? scale(this.random.pick(colors), this.random.range(0.7, 1.15)) : leaf;
      this.box('stone', x + dx, y, s, s, h, { color });
    }
  }

  /** A short post with a lamp in its top. */
  bollard(x: number, y: number, sodium: boolean): void {
    this.box('metal', x, y, 0.16, 0.16, 0.8, { color: srgb(HEX.metal) });
    if (showsGlow(0.12, 0.1)) {
      const z = this.ground(y);
      this.b.add(
        'glow',
        box(0.17, 0.17, 0.08, { color: light(sodium ? HEX.sodium : HEX.led, 2.4) }),
        place(x, y, z + 0.62),
      );
    }
  }

  /** A wheelie bin, lid and all. */
  bin(x: number, y: number, turn: number): void {
    if (!shows(0.6)) {
      return;
    }
    const color = srgb(this.random.pick([0x1b2a1f, 0x202226, 0x1c2433, 0x3a2a14]));
    const z = this.ground(y);
    this.b.add('paint', box(0.58, 0.7, 1.0, { color }), place(x, y, z - 0.1, turn));
    if (shows(0.08)) {
      this.b.add(
        'paint',
        box(0.62, 0.76, 0.06, { color: scale(color, 0.8) }),
        place(x, y, z + 0.9, turn),
      );
    }
  }

  /** A concrete planter with a shrub or a small tree in it. */
  planter(x: number, y: number, size: number, tall: boolean): void {
    this.box('stone', x, y, size, size, 0.55, { color: srgb(0x45474b) });
    if (tall) {
      this.tree(x, y, this.random.range(3.2, 4.5));
    } else {
      const z = this.ground(y) + 0.5;
      const r = size * 0.42;
      if (shows(r)) {
        const paint: Paint = {
          color: scale(srgb(this.random.pick(LEAVES)), this.random.range(0.9, 1.2)),
        };
        this.b.add(
          'stone',
          lathe(
            [
              [0, 0],
              [r, 0.05],
              [r * 0.9, 0.35],
              [0, 0.55],
            ],
            paint,
            7,
          ),
          place(x, y, z),
        );
      }
    }
  }

  /** A painted mark on the paving from x0 to x1, y0 to y1: one quad per straight run of ground. */
  mark(x0: number, x1: number, y0: number, y1: number, paint: Paint): void {
    if (!shows(Math.min(x1 - x0, y1 - y0) * 4)) {
      return;
    }
    const ys = breaks(this.ground, y0, y1);
    const mesh = new MeshData();
    for (let i = 0; i + 1 < ys.length; i++) {
      const a = ys[i] ?? y0;
      const c = ys[i + 1] ?? y1;
      const za = this.ground(a) + LIFT + 0.01;
      const zc = this.ground(c) + LIFT + 0.01;
      mesh.quad([x0, a, za], [x1, a, za], [x1, c, zc], [x0, c, zc], paint);
    }
    this.b.add('paint', mesh);
  }

  /** A run of fence across the frame at y from x0 to x1: posts, rails, a mesh panel. */
  fence(x0: number, x1: number, y: number, h: number): void {
    const span = x1 - x0;
    if (span < 0.5) {
      return;
    }
    const metal: Paint = { color: srgb(0x2a2d31) };
    const mid = (x0 + x1) / 2;
    const z = this.ground(y);
    if (showsLine(0.06)) {
      const posts = Math.max(1, Math.round(span / 2.5));
      for (let i = 0; i <= posts; i++) {
        this.box('metal', x0 + (span * i) / posts, y, 0.07, 0.07, h, metal);
      }
      this.b.add('metal', box(span, 0.05, 0.05, metal), place(mid, y, z + h - 0.05));
    }
    // The wire mesh reads as a haze from the street: one flat sheet, as an
    // edge seen side on would catch the light like glass.
    const top = z + h - 0.08;
    const bottom = z + 0.02;
    const sheet = new MeshData();
    sheet.quad([x0, y, bottom], [x1, y, bottom], [x1, y, top], [x0, y, top], {
      color: srgb(0x5a6068),
    });
    this.b.add('clear', sheet);
  }

  /** A lit sign on two legs, its face to the street. */
  sign(x: number, y: number, w: number, h: number, up: number, color: Vec3): void {
    const legs: Paint = { color: srgb(HEX.metal) };
    for (const dx of [-w / 2 + 0.15, w / 2 - 0.15]) {
      this.box('metal', x + dx, y, 0.1, 0.1, up + h, legs);
    }
    const z = this.ground(y);
    this.b.add('metal', box(w + 0.1, 0.22, h + 0.1, legs), place(x, y, z + up - 0.05));
    if (showsGlow(w, 0.1)) {
      this.b.add(
        'sign',
        box(w, 0.24, h, signPaint(color, h * 0.4, this.random.seed())),
        place(x, y, z + up),
      );
    }
  }

  /** A tall pole with a floodlight leaning out over the yard. */
  floodlight(x: number, y: number, height: number, sodium: boolean): void {
    const metal: Paint = { color: srgb(HEX.metal) };
    if (showsLine(0.14)) {
      this.box('metal', x, y, 0.14, 0.14, height, metal);
    }
    const z = this.ground(y) + height;
    this.b.add('metal', box(0.7, 0.4, 0.2, metal), place(x, y - 0.2, z));
    if (showsGlow(0.6, 0.1)) {
      this.b.add(
        'glow',
        box(0.74, 0.44, 0.1, { color: light(sodium ? HEX.sodium : HEX.led, 3) }),
        place(x, y - 0.2, z - 0.1),
      );
    }
  }

  /** A stack of pallets, some with a load wrapped on top. */
  pallets(x: number, y: number): void {
    const wood: Paint = { color: srgb(0x4a3a26) };
    const count = this.random.int(1, 4);
    this.box('stone', x, y, 1.2, 1.0, 0.15 * count, wood);
    if (this.random.chance(0.5)) {
      const load: Paint = { color: srgb(this.random.pick([0x2a3a4a, 0x6a6a64, 0x3a2a1a])) };
      const z = this.ground(y) + 0.15 * count;
      this.b.add('paint', box(1.1, 0.9, this.random.range(0.5, 1), load), place(x, y, z));
    }
  }

  /** A builder's skip, open at the top. */
  skip(x: number, y: number): void {
    if (!shows(1)) {
      return;
    }
    const color = srgb(this.random.pick([0x7a5a10, 0x1f3a2a, 0x4a1a14]));
    const z = this.ground(y);
    this.b.add(
      'paint',
      lathe(
        [
          [0.8, 0],
          [1.45, 1.1],
          [1.2, 1.1],
          [0.6, 0.15],
          [0, 0.15],
        ],
        { color },
        4,
      ),
      place(x, y, z, Math.PI / 4).multiply(place(0, 0, 0).makeScale(1.3, 0.75, 1)),
    );
  }

  /** A slatted bench facing along +x or -x. */
  bench(x: number, y: number, along: boolean): void {
    if (!shows(0.45)) {
      return;
    }
    const wood: Paint = { color: srgb(0x3a2818) };
    const w = along ? 1.8 : 0.5;
    const d = along ? 0.5 : 1.8;
    this.box('stone', x, y, w, d, 0.45, wood);
  }
}

/** How far the ground falls across d metres about y: what a box there must sink by. */
function slopeUnder(ground: (y: number) => number, y: number, d: number): number {
  const a = ground(y - d / 2);
  const c = ground(y + d / 2);
  return Math.abs(a - c) / 2;
}

/**
 * A house's front garden: a low hedge, wall or fence along the pavement
 * with gate posts at the path, beds and shrubs either side, bins by the door.
 */
function dressHouse(d: Dresser, input: FrontageInput, path: number, start: number): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  const edge = path / 2 + 0.15;
  // Clear of the pavement the path tucks under.
  const front = length - 0.75;
  const boundary = random.pick(['hedge', 'wall', 'fence', 'none'] as const);
  const wall: Paint = {
    color: scale(srgb(random.pick([0x4a2c24, 0x3e3a36, 0x55483c])), random.range(0.85, 1.1)),
  };
  const cap: Paint = { color: srgb(0x5a5650) };
  const gateLamps = boundary !== 'none' && random.chance(0.5);
  if (length > 2.2) {
    for (const side of [-1, 1] as const) {
      const room = side < 0 ? left : right;
      const from = edge + 0.35;
      const to = room;
      if (to - from < 0.6) {
        continue;
      }
      const mid = (side * (from + to)) / 2;
      const span = to - from;
      if (boundary === 'hedge') {
        d.box('stone', mid, front, span, 0.6, random.range(0.7, 1.0), {
          color: srgb(random.pick(LEAVES)),
        });
      } else if (boundary === 'wall') {
        d.box('stone', mid, front, span, 0.25, 0.55, wall);
        d.box('stone', mid, front, span + 0.04, 0.32, 0.06, cap);
      } else if (boundary === 'fence' && showsLine(0.06)) {
        const paint: Paint = { color: srgb(random.pick([0x6a6862, 0x1d1f22, 0x2a3a2c])) };
        for (let x = from; x <= to + 1e-6; x += 1.2) {
          d.box('paint', side * x, front, 0.07, 0.07, 0.9, paint);
        }
        d.box('paint', mid, front, span, 0.05, 0.06, paint);
        d.b.add('paint', box(span, 0.05, 0.06, paint), place(mid, front, d.ground(front) + 0.75));
      }
      // Gate posts either side of the path.
      if (boundary !== 'none') {
        d.box('stone', side * (edge + 0.15), front, 0.32, 0.32, 1.0, wall);
        d.box('stone', side * (edge + 0.15), front, 0.38, 0.38, 0.07, cap);
        if (gateLamps && showsGlow(0.2, 0.1)) {
          const lamp = box(0.2, 0.2, 0.22, { color: light(HEX.sodium, 2.2) });
          d.b.add('glow', lamp, place(side * (edge + 0.15), front, d.ground(front) + 1.07));
        }
      }
    }
  }
  // Beds along the path and shrubs in the lawn.
  const bedTo = length - (boundary === 'none' ? 0.5 : 1.2);
  if (bedTo - start > 1.2) {
    for (const side of [-1, 1] as const) {
      const room = side < 0 ? left : right;
      if (room < edge + 0.8) {
        continue;
      }
      if (random.chance(0.6)) {
        d.flowers(side * (edge + 0.3), start + 0.3, bedTo, 0.45);
      }
      const shrubs = random.int(0, Math.min(3, Math.floor((bedTo - start) / 2)));
      for (let i = 0; i < shrubs; i++) {
        const r = random.range(0.35, 0.65);
        const x = side * random.range(edge + 0.6 + r, Math.max(edge + 0.7 + r, room - r));
        if (Math.abs(x) + r > room) {
          continue;
        }
        d.bush(x, random.range(start + 0.8, bedTo - r), r, random.range(0.6, 1.3));
      }
    }
  }
  // Bins beside the door, against the wall.
  const binSide = random.chance(0.5) ? -1 : 1;
  const binRoom = binSide < 0 ? left : right;
  if (binRoom > edge + 1.6 && length > 1.5 && random.chance(0.75)) {
    const bins = random.int(1, 2);
    for (let i = 0; i < bins; i++) {
      d.bin(binSide * (edge + 0.9 + i * 0.7), 0.5, 0);
    }
  }
  // A lamp by the gate on some.
  if (length > 3 && random.chance(0.35)) {
    d.bollard(-binSide * (edge + 0.25), front - 0.5, true);
  }
}

/**
 * A block's garden: hedges either side of a wide path, lawn beyond, low
 * lamps along the path and shrubs by the door.
 */
function dressGarden(d: Dresser, input: FrontageInput, path: number, start: number): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  const edge = path / 2 + 0.15;
  const hedge = random.chance(0.7);
  const sodium = random.chance(0.5);
  for (const side of [-1, 1] as const) {
    const room = side < 0 ? left : right;
    if (room < edge + 1) {
      continue;
    }
    if (hedge && length - start > 2) {
      const h = random.range(0.6, 0.9);
      const color = srgb(random.pick(LEAVES));
      d.runY(side * (edge + 0.35), start + 0.6, length - 0.3, 0.6, h, { color });
    }
    for (let y = start + 2; y < length - 1; y += 5) {
      d.bollard(side * (edge + 0.05), y, sodium);
    }
    // Shrubs either side of the door.
    if (room > edge + 2) {
      d.bush(side * (edge + 1.3), 0.9, random.range(0.5, 0.7), random.range(0.8, 1.3));
    }
    // A tree or two in the lawn.
    if (room > edge + 4 && length > 6 && random.chance(0.6)) {
      d.tree(
        side * random.range(edge + 2.5, room - 1.5),
        random.range(2.5, length - 2.5),
        random.range(4, 6.5),
      );
    }
    if (side === 1 && room > edge + 3 && length > 4 && random.chance(0.4)) {
      d.bench(side * (edge + 0.9), random.range(1.8, length - 1.5), false);
    }
  }
}

/** A paved forecourt: planters along the pavement, a bench, a bike rack. */
function dressForecourt(d: Dresser, input: FrontageInput): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  if (length < 2.5) {
    return;
  }
  const y = length - 0.8;
  const span = left + right;
  const count = Math.max(2, Math.floor(span / 5));
  for (let i = 0; i < count; i++) {
    const x = -left + (span * (i + 0.5)) / count;
    if (Math.abs(x) < 2) {
      continue;
    }
    d.planter(x, y, random.range(0.9, 1.2), length > 5 && random.chance(0.4));
  }
  if (length > 4 && random.chance(0.6)) {
    d.bench(random.chance(0.5) ? -left * 0.6 : right * 0.6, y - 1.4, true);
  }
}

/** A tower's plaza: trees in planters in rows, bollards along the pavement. */
function dressPlaza(d: Dresser, input: FrontageInput): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  if (length < 3) {
    return;
  }
  const sodium = random.chance(0.3);
  for (let x = -left + 1; x < right - 0.5; x += 3) {
    if (Math.abs(x) > 2.5) {
      d.bollard(x, length - 0.4, sodium);
    }
  }
  const rows = Math.max(1, Math.floor((length - 3) / 5));
  for (let r = 0; r < rows; r++) {
    const y = 3 + r * 5;
    for (const side of [-1, 1] as const) {
      const room = side < 0 ? left : right;
      for (let x = 4; x < room - 1; x += 6) {
        d.planter(side * x, y, 1.4, true);
      }
    }
  }
}

/**
 * A shed's yard: concrete bays to the road, the gate open in a mesh fence
 * along the pavement, bays painted for vans and a hatched loading box at the
 * door, a lit company sign, a floodlight, pallets and a skip.
 */
function dressYard(d: Dresser, input: FrontageInput): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  if (length < 2) {
    return;
  }
  const yellow: Paint = { color: srgb(0x8a6a12) };
  const white: Paint = { color: srgb(0xc8c8c0) };
  const gate = Math.min(left + right - 1, random.range(6, 9));
  const gateX = Math.max(-left + gate / 2, Math.min(right - gate / 2, 0));
  const fenceY = length - 0.6;
  // Fence along the pavement, open at the gate.
  if (length > 3) {
    d.fence(-left, gateX - gate / 2, fenceY, 2.2);
    d.fence(gateX + gate / 2, right, fenceY, 2.2);
    for (const x of [gateX - gate / 2, gateX + gate / 2]) {
      d.box('paint', x, fenceY, 0.22, 0.22, 1.1, yellow);
    }
  } else {
    for (const x of [-left + 0.3, right - 0.3]) {
      d.box('paint', x, length - 0.4, 0.22, 0.22, 1.0, yellow);
    }
  }
  // The loading box in front of the door: an outline and hatching.
  const boxW = Math.min(5, left + right - 1);
  const boxD = Math.min(4, length - 1.5);
  if (boxD > 1.5) {
    const t = 0.12;
    d.mark(-boxW / 2, boxW / 2, 0.3, 0.3 + t, yellow);
    d.mark(-boxW / 2, boxW / 2, 0.3 + boxD - t, 0.3 + boxD, yellow);
    d.mark(-boxW / 2, -boxW / 2 + t, 0.3, 0.3 + boxD, yellow);
    d.mark(boxW / 2 - t, boxW / 2, 0.3, 0.3 + boxD, yellow);
    for (let x = -boxW / 2 + 0.8; x < boxW / 2 - 0.4; x += 0.8) {
      d.mark(x - t / 2, x + t / 2, 0.5, 0.1 + boxD, yellow);
    }
  }
  // Bays for vans along the wall, either side of the loading box.
  if (length > 6) {
    for (const side of [-1, 1] as const) {
      const room = side < 0 ? left : right;
      for (let x = boxW / 2 + 1; x + 2.8 < room; x += 2.8) {
        d.mark(side * x - 0.06, side * x + 0.06, 0.3, 5.3, white);
      }
    }
  }
  // Pallets and a skip against the wall, on the side away from the bays.
  const side = random.chance(0.5) ? -1 : 1;
  const room = side < 0 ? left : right;
  if (room > boxW / 2 + 3 && length > 4) {
    const stacks = random.int(1, 3);
    for (let i = 0; i < stacks; i++) {
      d.pallets(side * (room - 1 - i * 1.4), 0.8);
    }
    if (random.chance(0.5) && room > boxW / 2 + 7) {
      d.skip(side * (room - 6), 1.6);
    }
  }
  // The company sign by the gate, and a floodlight over the yard.
  if (length > 4) {
    const signColor = light(random.pick([0xff9a3c, 0x24e1ff, 0xff3355, 0xb4ff2b]), 2);
    const sx = gateX + (gate / 2 + 2) * (gateX > 0 ? -1 : 1);
    if (Math.abs(sx) < Math.max(left, right) - 1.5) {
      d.sign(sx, fenceY - 1, 2.6, 0.9, 1.4, signColor);
    }
  }
  if (length > 6) {
    d.floodlight(-side * (room - 0.5), 0.6, 6, random.chance(0.6));
  }
}

/**
 * An office forecourt: granite to the road, a lit name stone by the way in,
 * uplights in the paving either side of it, planters with trees along the
 * pavement, a bike rack and a bench.
 */
function dressOffice(d: Dresser, input: FrontageInput): void {
  const { random } = d;
  const { length } = input;
  const [left, right] = input.room;
  if (length < 2.5) {
    return;
  }
  const way = 1.6;
  // Uplights either side of the way in.
  if (showsGlow(0.15, 0.1)) {
    for (let y = 1.5; y < length - 0.8; y += 2.5) {
      for (const x of [-way, way]) {
        d.b.add(
          'glow',
          box(0.18, 0.18, 0.03, { color: light(HEX.led, 2) }),
          place(x, y, d.ground(y) + LIFT),
        );
      }
    }
  }
  // The name stone, to one side near the pavement.
  const side = random.chance(0.5) ? -1 : 1;
  const room = side < 0 ? left : right;
  const stoneY = length - 1.2;
  if (room > way + 3) {
    const x = side * (way + 1.8);
    d.box('stone', x, stoneY, 2.4, 0.5, 1.1, { color: srgb(0x2a2b2e) });
    if (showsGlow(2, 0.1)) {
      const color = light(random.pick([HEX.led, 0x24e1ff, 0xffd08a]), 1.8);
      d.b.add(
        'sign',
        box(1.9, 0.04, 0.35, signPaint(color, 0.22, random.seed())),
        place(x, stoneY + 0.26, d.ground(stoneY) + 0.55),
      );
    }
  }
  // Planters along the pavement, clear of the way in and the stone.
  if (length > 4) {
    for (const s of [-1, 1] as const) {
      const r = s < 0 ? left : right;
      for (let x = way + (s === side ? 5 : 2); x < r - 1; x += 4.5) {
        d.planter(s * x, length - 1.1, 1.2, length > 6 && random.chance(0.7));
      }
    }
  }
  // A bike rack by the wall on the other side.
  const other = -side;
  const otherRoom = other < 0 ? left : right;
  if (otherRoom > way + 3.5 && showsLine(0.05)) {
    const metal: Paint = { color: srgb(0x5a5c60) };
    for (let i = 0; i < 4; i++) {
      d.box('metal', other * (way + 1.2 + i * 0.7), 1.2, 0.05, 0.7, 0.75, metal);
    }
  }
  if (length > 5 && room > way + 4 && random.chance(0.6)) {
    d.bench(side * (way + 1.8), Math.max(2, stoneY - 2), true);
  }
}

/** A door and lit canopy for fronts that don't model one, turned to lie on the wall. */
function entrance(b: AssetBuilder, skew: number, random: Random): void {
  const frame = place(0, 0, 0, skew);
  const width = random.range(1.8, 2.6);
  b.add(
    'glass',
    box(width, 0.1, 2.5, { color: srgb(HEX.glass) }),
    frame.clone().multiply(place(0, 0.03, 0)),
  );
  if (shows(0.15)) {
    b.add(
      'metal',
      box(width + 0.3, 0.12, 0.15, { color: srgb(HEX.metal) }),
      frame.clone().multiply(place(0, 0.04, 2.5)),
    );
  }
  const canopy: Vec3 = srgb(random.pick([0x2b2e33, 0x1b1d22, 0x3a3632]));
  b.add(
    'metal',
    box(width + 1.4, 1.6, 0.18, { color: canopy }),
    frame.clone().multiply(place(0, 0.8, 3.1)),
  );
  if (showsGlow(width, 0.1)) {
    b.add(
      'glow',
      box(width + 0.8, 0.1, 0.03, { color: light(HEX.led, 2.5) }),
      frame.clone().multiply(place(0, 1.4, 3.07)),
    );
  }
}

/**
 * A made-up frontage for the asset viewer: the style asked for (else the
 * seed's), a front set back 4 to 14 m on flat ground, and some houses with
 * the door up steps (so the floor, z = 0, is above the ground).
 */
export function sampleFrontage(seed: number, style?: FrontageStyle): FrontageInput {
  const random = new Random(seed + 7919);
  const chosen = style ?? random.pick(FRONTAGE_STYLES);
  const length = random.range(chosen === 'shed' ? 7 : 4, 14);
  const width = { house: 11, tenement: 14, midrise: 22, tower: 30, shed: 26 }[chosen];
  const drop = chosen === 'house' && random.chance(0.5) ? random.range(0.3, 0.7) : 0;
  const ground: number[] = [];
  for (let y = 0; ; y += FRONTAGE_STEP) {
    const s = Math.min(y, length);
    ground.push(-drop);
    if (s >= length) {
      break;
    }
  }
  return {
    style: chosen,
    seed,
    length,
    ground,
    room: [width / 2 - 0.25, width / 2 - 0.25],
    skew: 0,
    retail: chosen !== 'house' && random.chance(0.5),
    use:
      chosen === 'shed'
        ? 'industry'
        : chosen === 'tower' || (chosen === 'midrise' && random.chance(0.5))
          ? 'office'
          : 'homes',
    cross: [0],
  };
}
