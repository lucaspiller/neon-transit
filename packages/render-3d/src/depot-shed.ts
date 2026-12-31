/**
 * A depot's garage, in the city's old civic brick: a long shed on the depot's
 * lots under a saw-tooth roof of dark metal, its north lights glowing sodium
 * at night; pilasters down the long walls with tall arched windows between;
 * a pale plinth and cornice; and at the front a stepped brick gable over the
 * arched bay door, lettered in light with what it keeps and its district,
 * a clock at the top and one neon strip in its line's colour over the arch.
 * The door is as wide as the access road's carriageway and the road runs on
 * through it a little way. Its size comes from the sim (DepotView.shed).
 * Pure: it only works out triangles, so it's tested without a GPU.
 *
 * The sim keeps vehicles in the shed out of sight (a bus's whole body goes
 * in through the door, a tram car by car).
 */
import type { Vec3 } from '@neon-transit/assets';
import { GLYPHS, glyphRects, MeshData, Random, srgb } from '@neon-transit/assets';

/** Eaves height and the saw-tooth's rise, metres. */
export const SHED_HEIGHT = 8.5;
export const TOOTH_RISE = 1.6;
const TOOTH_LENGTH = 7;
/** The bay door's height at its jambs (the arch springs there), metres. */
export const DOOR_HEIGHT = 5;
/** How much higher the arch's crown is than its springing: a bus's arch is flatter. */
const ARCH_RISE = { bus: 1.3, tram: 2 } as const;
/** Each step of the front gable, metres up. */
const GABLE_STEP = 1.7;
/** The pale stone plinth's top and how far it stands out, metres. */
const PLINTH = 1;
/** The cornice band under the eaves: its depth and how far it stands out. */
const CORNICE = 0.5;
/** Pilasters every this many metres or so down the long walls. */
const BAY = 7;
/** Metres the bay runs in behind the door before its lit back wall. */
const BAY_DEPTH = 14;
/** Glow stands this far off a face, so it never fights it. */
const PROUD = 0.04;
/** Of the depot's windows, the share left dark. */
const DARK_WINDOWS = 0.25;

export type Rgb = readonly [number, number, number];

/** A shed in its own frame: x along the road (front at +halfLength), y across, z up from the floor. */
export interface ShedFit {
  readonly halfLength: number;
  readonly halfWidth: number;
  /** Half the door's width: the access road's, kerb to kerb. */
  readonly doorHalfWidth: number;
  /** Metres the road runs on inside the door, left bare of the shed's floor so it shows. */
  readonly roadInside: number;
}

/** What the shed says and how it's dressed: none of it changes its size. */
export interface ShedLook {
  readonly mode: 'bus' | 'tram';
  /** The district's name, lettered under the depot's own. */
  readonly district: string;
  /** The neon strip over the door: its line's colour, linear. */
  readonly neon: Rgb;
  /** Picks which windows are dark. */
  readonly seed: number;
}

/** Plain triangles with a colour per vertex, xyz and rgb triples. */
export interface Triangles {
  readonly positions: number[];
  readonly colors: number[];
}

/** One level of detail of a depot, in the city's own materials. */
export interface ShedParts {
  /** Brick, stone, concrete, the roof's metal and steel: lit like the buildings. */
  readonly stone: MeshData;
  /** Windows, north lights, the lettering, the neon and lamps. */
  readonly glow: MeshData;
}

export interface ShedMesh {
  /** Close up: every brick pier and window. */
  readonly near: ShedParts;
  /** Far off: a coloured box, the lit roof and name baked into its colour. */
  readonly far: ShedParts;
  /** The light inside the bay, brightened while a bus passes. */
  readonly door: Triangles;
  /** Where the door is, city space: buses near this are in the doorway. */
  readonly doorX: number;
  readonly doorY: number;
}

export interface ShedPlace {
  /** The shed's centre, city space, and the floor's height (the road's end there). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Unit direction from the shed's back to its door: along the access road, out to the street. */
  readonly ux: number;
  readonly uy: number;
  /** The lowest ground under the shed, where the walls start so they never float. */
  readonly base: number;
}

/** Dark red brick, as the older blocks between the wars, and a darker one for the piers. */
export const BRICK = srgb(0x4a3229);
const PIER = srgb(0x3e2922);
/** Pale stone for the plinth, cornice, sills, copings and the arch. */
export const PALE = srgb(0x6e695f);
const ROOF = srgb(0x26282c);
/** Painted steel: the door frame, railings, masts. */
export const STEEL = srgb(0x222428);
const INSIDE = srgb(0x2c2925);
/** Warm lit windows: a deep amber, under the window shader's so it never blows to white. */
export const WINDOW: Vec3 = scaled(srgb(0xff9a3c), 0.75);
const DARK: Vec3 = [0.008, 0.008, 0.01];
/** The north lights: sodium, not cyan. */
const NORTH: Vec3 = scaled(srgb(0xff9030), 0.55);
const LETTERS: Vec3 = scaled(srgb(0xffd9a0), 2.2);
const CLOCK: Vec3 = scaled(srgb(0xfff0d0), 0.9);
const BAY_LIGHT: Rgb = [0.32, 0.21, 0.1];
const BAY_LAMP: Rgb = [1.1, 0.85, 0.5];
/** Far off, the roof's colour: dark metal with the north lights' glow spread over it. */
const ROOF_FAR: Vec3 = scaled(NORTH, 0.35);
const LETTERS_FAR: Vec3 = scaled(LETTERS, 0.3);

function scaled(c: Vec3, k: number): Vec3 {
  return [c[0] * k, c[1] * k, c[2] * k];
}

type P3 = readonly [number, number, number];
/** A wall's outward direction in the shed frame, (along, across). */
type Out = readonly [number, number];
const FRONT: Out = [1, 0];
const BACK: Out = [-1, 0];
const LEFT: Out = [0, 1];
const RIGHT: Out = [0, -1];

/**
 * Draws faces in the shed frame (along, across, up) into a mesh in city
 * space. Walls are drawn in their own (s, z): s runs along the wall so that
 * a shape counter-clockwise in (s, z) faces out of it.
 */
export class Pen {
  readonly mesh: MeshData;
  private readonly to: (a: number, c: number, z: number) => Vec3;

  constructor(mesh: MeshData, to: (a: number, c: number, z: number) => Vec3) {
    this.mesh = mesh;
    this.to = to;
  }

  /** The parallelogram p, p+e1, p+e1+e2, p+e2: it faces e1 × e2. */
  face(colour: Vec3, p: P3, e1: P3, e2: P3): void {
    const at = (s: number, t: number): Vec3 =>
      this.to(p[0] + e1[0] * s + e2[0] * t, p[1] + e1[1] * s + e2[1] * t, p[2] + e1[2] * s + e2[2] * t);
    this.mesh.quad(at(0, 0), at(1, 0), at(1, 1), at(0, 1), { color: colour });
  }

  /** A triangle facing (q - p) × (r - p). */
  tri(colour: Vec3, p: P3, q: P3, r: P3): void {
    const [a, b, c] = [p, q, r].map(([x, y, z]) => this.to(x, y, z));
    if (a !== undefined && b !== undefined && c !== undefined) {
      this.mesh.tri(a, b, c, { color: colour }, [
        [0, 0],
        [1, 0],
        [0, 1],
      ]);
    }
  }

  /** A box's sides and top (no bottom). */
  box(colour: Vec3, a0: number, a1: number, c0: number, c1: number, z0: number, z1: number): void {
    const [da, dc, dz] = [a1 - a0, c1 - c0, z1 - z0];
    this.face(colour, [a1, c0, z0], [0, dc, 0], [0, 0, dz]);
    this.face(colour, [a0, c1, z0], [0, -dc, 0], [0, 0, dz]);
    this.face(colour, [a1, c1, z0], [-da, 0, 0], [0, 0, dz]);
    this.face(colour, [a0, c0, z0], [da, 0, 0], [0, 0, dz]);
    this.face(colour, [a0, c0, z1], [da, 0, 0], [0, dc, 0]);
  }

  /** The point s along the wall facing `out`, `d` out from the centre, z up. */
  wall(out: Out, d: number, s: number, z: number): P3 {
    return [out[0] * d - out[1] * s, out[1] * d + out[0] * s, z];
  }

  /** A convex polygon in a wall's plane, its corners (s, z) counter-clockwise. */
  poly(colour: Vec3, out: Out, d: number, corners: readonly (readonly [number, number])[]): void {
    const [first, ...rest] = corners.map(([s, z]) => this.wall(out, d, s, z));
    for (let i = 0; first !== undefined && i + 1 < rest.length; i++) {
      const q = rest[i];
      const r = rest[i + 1];
      if (q !== undefined && r !== undefined) {
        this.tri(colour, first, q, r);
      }
    }
  }

  rect(colour: Vec3, out: Out, d: number, s0: number, s1: number, z0: number, z1: number): void {
    if (s1 > s0 && z1 > z0) {
      this.poly(colour, out, d, [
        [s0, z0],
        [s1, z0],
        [s1, z1],
        [s0, z1],
      ]);
    }
  }

  /**
   * A band standing `proud` out of a wall at `d`, s0 to s1 and z0 to z1: its face, ends,
   * and its top and underside where asked.
   */
  band(
    colour: Vec3,
    out: Out,
    d: number,
    s0: number,
    s1: number,
    z0: number,
    z1: number,
    proud: number,
    top = true,
    under = false,
  ): void {
    if (s1 <= s0 || z1 <= z0) {
      return;
    }
    this.rect(colour, out, d + proud, s0, s1, z0, z1);
    const o: P3 = [out[0] * proud, out[1] * proud, 0];
    const along = (len: number): P3 => [-out[1] * len, out[0] * len, 0];
    const up: P3 = [0, 0, z1 - z0];
    if (top) {
      this.face(colour, this.wall(out, d, s0, z1), o, along(s1 - s0));
    }
    if (under) {
      this.face(colour, this.wall(out, d, s0, z0), along(s1 - s0), o);
    }
    this.face(colour, this.wall(out, d, s0, z0), o, up);
    this.face(colour, this.wall(out, d, s1, z0), up, o);
  }

  /** A window: a rectangle up to `spring`, under a round arch as wide as it is. */
  arched(colour: Vec3, out: Out, d: number, s0: number, s1: number, z0: number, spring: number): void {
    this.rect(colour, out, d, s0, s1, z0, spring);
    const r = (s1 - s0) / 2;
    const m = s0 + r;
    const segments = 6;
    for (let i = 0; i < segments; i++) {
      const u = (Math.PI * i) / segments;
      const v = (Math.PI * (i + 1)) / segments;
      this.poly(colour, out, d, [
        [m, spring],
        [m + r * Math.cos(u), spring + r * Math.sin(u)],
        [m + r * Math.cos(v), spring + r * Math.sin(v)],
      ]);
    }
  }

  /** Words in 5x7 capitals of `height`, centred on s = 0 with their top at `top`; spaces are narrow. */
  letters(colour: Vec3, out: Out, d: number, text: string, height: number, top: number): void {
    const cell = height / 7;
    let s = (-textCells(text) * cell) / 2;
    for (const ch of text) {
      const rows = GLYPHS[ch];
      if (rows === undefined) {
        s += SPACE_CELLS * cell;
        continue;
      }
      for (const [gx, gy, gw, gh] of glyphRects(rows)) {
        const z1 = top - gy * cell;
        this.rect(colour, out, d, s + gx * cell, s + (gx + gw) * cell, z1 - gh * cell, z1);
      }
      s += ((rows[0]?.length ?? 5) + 1) * cell;
    }
  }
}

const SPACE_CELLS = 3;

/** Cells wide a line of 5x7 capitals is, a cell between letters. */
export function textCells(text: string): number {
  let n = 0;
  for (const ch of text) {
    const rows = GLYPHS[ch];
    n += rows === undefined ? SPACE_CELLS : (rows[0]?.length ?? 5) + 1;
  }
  return Math.max(0, n - 1);
}

/** What the gable says a depot is. */
export function depotTitle(mode: 'bus' | 'tram'): string {
  return mode === 'tram' ? 'TRAM DEPOT' : 'BUS GARAGE';
}

/** A name in the capitals the lettering has: other letters dropped, accents and all. */
export function letterable(name: string): string {
  return name
    .replace(/[Łł]/g, 'L')
    .replace(/[Øø]/g, 'O')
    .normalize('NFD')
    .toUpperCase()
    .replace(/[-–/]/g, ' ')
    .replace(/[^A-Z ]/g, '')
    .replace(/ +/g, ' ')
    .trim();
}

/** The shed's triangles in city space. */
export function buildShed(fit: ShedFit, place: ShedPlace, look: ShedLook): ShedMesh {
  const near: ShedParts = { stone: new MeshData(), glow: new MeshData() };
  const far: ShedParts = { stone: new MeshData(), glow: new MeshData() };
  const door: Triangles = { positions: [], colors: [] };
  const { halfLength: L, halfWidth: W } = fit;
  const H = SHED_HEIGHT;
  const base = Math.min(place.base - place.z, 0) - 0.5;
  const dw = Math.min(fit.doorHalfWidth, W - 1);
  const bare = Math.min(Math.max(fit.roadInside, 0), 2 * L);
  const spring = DOOR_HEIGHT;
  // Room left over the arch's ring for the neon strip, under the cornice.
  const crown = Math.min(spring + ARCH_RISE[look.mode], H - CORNICE - 1.1);
  const vx = -place.uy;
  const vy = place.ux;
  const to = (a: number, c: number, z: number): Vec3 => [
    place.x + place.ux * a + vx * c,
    place.y + place.uy * a + vy * c,
    place.z + z,
  ];
  const stone = new Pen(near.stone, to);
  const glow = new Pen(near.glow, to);
  const random = new Random(look.seed);
  const pane = (): Vec3 => (random.chance(DARK_WINDOWS) ? DARK : WINDOW);

  // The arch over the door: a segment of a circle through its springings and crown.
  const rise = crown - spring;
  const radius = (dw * dw + rise * rise) / (2 * rise);
  const archAt = (s: number): number =>
    crown - radius + Math.sqrt(Math.max(0, radius * radius - s * s));

  // Long walls: brick to the eaves, a plinth and cornice, pilasters, arched windows between them.
  const bays = Math.max(2, Math.round((2 * L) / BAY));
  const bay = (2 * L) / bays;
  const windowWidth = Math.min(2.6, bay - 2.4);
  for (const out of [LEFT, RIGHT]) {
    stone.rect(BRICK, out, W, -L, L, base, H);
    stone.band(PALE, out, W, -L, L, base, PLINTH, 0.12);
    stone.band(PALE, out, W, -L - 0.3, L + 0.3, H - CORNICE, H, 0.3, true, true);
    for (let k = 0; k <= bays; k++) {
      const s = -L + k * bay;
      stone.band(PIER, out, W, Math.max(-L, s - 0.4), Math.min(L, s + 0.4), PLINTH, H - CORNICE, 0.25, false);
      if (k < bays && windowWidth > 0.8) {
        const m = s + bay / 2;
        const [s0, s1] = [m - windowWidth / 2, m + windowWidth / 2];
        stone.band(PALE, out, W, s0 - 0.2, s1 + 0.2, 1.7, 1.9, 0.12);
        glow.arched(pane(), out, W + PROUD, s0, s1, 1.9, H - CORNICE - 0.5 - windowWidth / 2);
      }
    }
  }
  // The back: plain brick.
  stone.rect(BRICK, BACK, L, -W, W, base, H);
  stone.band(PALE, BACK, L, -W, W, base, PLINTH, 0.12);
  stone.band(PALE, BACK, L, -W - 0.3, W + 0.3, H - CORNICE, H, 0.3, true, true);

  // The front: brick either side of the door and over its arch, the arch in pale stone.
  stone.rect(BRICK, FRONT, L, -W, -dw, base, H);
  stone.rect(BRICK, FRONT, L, dw, W, base, H);
  const segments = 8;
  for (let i = 0; i < segments; i++) {
    const s0 = -dw + (2 * dw * i) / segments;
    const s1 = -dw + (2 * dw * (i + 1)) / segments;
    stone.poly(BRICK, FRONT, L, [
      [s0, archAt(s0)],
      [s1, archAt(s1)],
      [s1, H],
      [s0, H],
    ]);
    // The arch's voussoirs, a ring of pale stone round it, standing out.
    const ring = 0.7;
    stone.poly(PALE, FRONT, L + 0.15, [
      [s0, archAt(s0)],
      [s1, archAt(s1)],
      [s1 * (1 + ring / dw), archAt(s1) + ring],
      [s0 * (1 + ring / dw), archAt(s0) + ring],
    ]);
  }
  if (base < 0) {
    stone.rect(BRICK, FRONT, L, -dw, dw, base, 0);
  }
  stone.band(PALE, FRONT, L, -W, -dw - 0.7, base, PLINTH, 0.12);
  stone.band(PALE, FRONT, L, dw + 0.7, W, base, PLINTH, 0.12);
  // Pale stone piers either side of the door, under the arch's ring.
  stone.band(PALE, FRONT, L, -dw - 0.7, -dw, base, spring, 0.15, true);
  stone.band(PALE, FRONT, L, dw, dw + 0.7, base, spring, 0.15, true);
  stone.band(PALE, FRONT, L, -W - 0.3, W + 0.3, H - CORNICE, H, 0.3, true, true);
  // Either side of the door, an arched window where there's room.
  const side = W - dw - 0.7;
  if (side > 4) {
    const w = Math.min(2.4, side - 2.4);
    for (const m of [-(dw + 0.7 + side / 2), dw + 0.7 + side / 2]) {
      stone.band(PALE, FRONT, L, m - w / 2 - 0.2, m + w / 2 + 0.2, 1.7, 1.9, 0.12);
      glow.arched(pane(), FRONT, L + PROUD, m - w / 2, m + w / 2, 1.9, H - CORNICE - 0.5 - w / 2);
    }
  }
  // The steel frame of the doorway, slim, and the one neon strip, over the arch.
  stone.box(STEEL, L - 0.15, L + 0.1, -dw, -dw + 0.18, 0, spring);
  stone.box(STEEL, L - 0.15, L + 0.1, dw - 0.18, dw, 0, spring);
  glow.rect(scaled(look.neon, 3), FRONT, L + 0.15 + PROUD, -0.7 * dw, 0.7 * dw, crown + 0.85, crown + 1.01);

  // In through the door: the bay's walls and ceiling, its floor past the road, its lit back.
  const depth = Math.min(BAY_DEPTH, 2 * L - 1);
  stone.face(INSIDE, [L, -dw, 0], [-depth, 0, 0], [0, 0, crown]);
  stone.face(INSIDE, [L - depth, dw, 0], [depth, 0, 0], [0, 0, crown]);
  stone.face(INSIDE, [L - depth, -dw, crown], [0, 2 * dw, 0], [depth, 0, 0]);
  if (depth > bare) {
    stone.face(INSIDE, [L - depth, -dw, 0.05], [depth - bare, 0, 0], [0, 2 * dw, 0]);
  }
  plain(door, to, BAY_LIGHT, [L - depth + 0.05, -dw, 0], [L - depth + 0.05, dw, 0], [L - depth + 0.05, dw, crown], [L - depth + 0.05, -dw, crown]);
  for (const a of [L - 2.5, L - 8]) {
    if (a > L - depth) {
      plain(door, to, BAY_LAMP, [a - 0.4, -dw + 0.5, crown - 0.05], [a - 0.4, dw - 0.5, crown - 0.05], [a + 0.4, dw - 0.5, crown - 0.05], [a + 0.4, -dw + 0.5, crown - 0.05]);
    }
  }

  // Saw-tooth roof: each tooth rises towards the front and drops through
  // its glazed north light, the ridges running across the shed.
  const teeth = Math.max(1, Math.round((2 * L) / TOOTH_LENGTH));
  const step = (2 * L) / teeth;
  for (let t = 0; t < teeth; t++) {
    const a = L - t * step;
    const b = a - step;
    stone.face(ROOF, [b, -W, H], [step, 0, TOOTH_RISE], [0, 2 * W, 0]);
    stone.tri(BRICK, [a, W, H], [b, W, H], [a, W, H + TOOTH_RISE]);
    stone.tri(BRICK, [b, -W, H], [a, -W, H], [a, -W, H + TOOTH_RISE]);
    if (t > 0) {
      // The north light: steel mullions, glass between them, lit from inside.
      stone.face(ROOF, [a, -W, H], [0, 2 * W, 0], [0, 0, TOOTH_RISE]);
      const lights = Math.max(1, Math.round((2 * W) / 3));
      const width = (2 * W) / lights;
      for (let i = 0; i < lights; i++) {
        const c0 = -W + i * width + 0.15;
        glow.face(NORTH, [a + PROUD, c0, H + 0.15], [0, width - 0.3, 0], [0, 0, TOOTH_RISE - 0.3]);
      }
    }
  }

  // The stepped gable over the front, coped in stone: the depot's name, its district, a clock.
  const gableHalf = (k: number): number => W * (1 - 0.24 * k);
  for (let k = 0; k < 3; k++) {
    const half = gableHalf(k);
    const z0 = H + k * GABLE_STEP;
    stone.box(BRICK, L - 0.6, L, -half, half, z0, z0 + GABLE_STEP);
    stone.box(PALE, L - 0.7, L + 0.1, -half - 0.1, half + 0.1, z0 + GABLE_STEP, z0 + GABLE_STEP + 0.2);
  }
  const title = depotTitle(look.mode);
  const titleHeight = Math.min(1.1, ((2 * gableHalf(0) - 2) * 7) / textCells(title));
  glow.letters(LETTERS, FRONT, L + PROUD, title, titleHeight, H + GABLE_STEP / 2 + titleHeight / 2);
  const district = letterable(look.district);
  if (district.length > 0) {
    const height = Math.min(0.8, ((2 * gableHalf(1) - 1.5) * 7) / textCells(district));
    const mid = H + GABLE_STEP * 1.5;
    glow.letters(LETTERS, FRONT, L + PROUD, district, height, mid + height / 2);
  }
  clock(glow, L, H + GABLE_STEP * 2.5, Math.min(0.7, gableHalf(2) - 0.4), look.seed);

  // Far off: the brick box, the gable's first step, the roof's glow, the name and door as light.
  const farStone = new Pen(far.stone, to);
  const farGlow = new Pen(far.glow, to);
  for (const out of [LEFT, RIGHT]) {
    farStone.rect(BRICK, out, W, -L, L, base, H);
  }
  farStone.rect(BRICK, BACK, L, -W, W, base, H);
  farStone.rect(BRICK, FRONT, L, -W, W, base, H);
  farStone.box(BRICK, L - 0.6, L, -W, W, H, H + GABLE_STEP);
  farGlow.face(ROOF_FAR, [-L, -W, H + TOOTH_RISE / 2], [2 * L, 0, 0], [0, 2 * W, 0]);
  farGlow.rect(LETTERS_FAR, FRONT, L + PROUD, -gableHalf(0) + 1, gableHalf(0) - 1, H + 0.3, H + GABLE_STEP - 0.3);
  farGlow.rect(scaled([BAY_LIGHT[0], BAY_LIGHT[1], BAY_LIGHT[2]], 0.8), FRONT, L + PROUD, -dw, dw, 0, spring);

  const [doorX, doorY] = to(L, 0, 0);
  return { near, far, door, doorX, doorY };
}

/** A clock face of `radius` on the gable's front at height `z`, its hands at a seeded hour. */
function clock(glow: Pen, L: number, z: number, radius: number, seed: number): void {
  if (radius < 0.3) {
    return;
  }
  const d = L + PROUD;
  const n = 12;
  for (let i = 0; i < n; i++) {
    const u = (2 * Math.PI * i) / n;
    const v = (2 * Math.PI * (i + 1)) / n;
    glow.poly(CLOCK, FRONT, d, [
      [0, z],
      [radius * Math.cos(u), z + radius * Math.sin(u)],
      [radius * Math.cos(v), z + radius * Math.sin(v)],
    ]);
  }
  const hour = ((seed % 12) + 12) % 12;
  for (const [angle, length] of [
    [Math.PI / 2 - (hour * Math.PI) / 6, 0.5],
    [Math.PI / 2 - ((seed * 7) % 60) * (Math.PI / 30), 0.8],
  ] as const) {
    const [cs, sn] = [Math.cos(angle), Math.sin(angle)];
    const w = 0.05;
    const r = radius * length;
    glow.poly(DARK, FRONT, d + 0.02, [
      [sn * w, z - cs * w],
      [cs * r + sn * w, z + sn * r - cs * w],
      [cs * r - sn * w, z + sn * r + cs * w],
      [-sn * w, z + cs * w],
    ]);
  }
}

/** A plain quad of colour into a triangle list, in the shed frame. */
function plain(
  out: Triangles,
  to: (a: number, c: number, z: number) => Vec3,
  colour: Rgb,
  ...corners: P3[]
): void {
  const [a, b, c, d] = corners.map(([x, y, z]) => to(x, y, z));
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return;
  }
  for (const v of [a, b, c, a, c, d]) {
    out.positions.push(...v);
    out.colors.push(...colour);
  }
}
