/**
 * A depot's garage, in the city's old civic brick: a long shed on the depot's
 * lots under a saw-tooth roof of slate or standing seam, its north lights glowing sodium
 * at night; pilasters down the long walls with tall windows between; the walls,
 * windows and roof are the houses' own shaders (brick and dressed stone from the facade
 * shader, a covering from the roof's), so they match; a pale plinth and cornice; and at the front a stepped brick gable over the
 * arched bay door, lettered in light with what it keeps and its district,
 * a clock at the top and one neon strip in its line's colour over the arch.
 * The door is as wide as the access road's carriageway and the road runs on
 * through it a little way. Its size comes from the sim (DepotView.shed).
 * Pure: it only works out triangles, so it's tested without a GPU.
 *
 * The sim keeps vehicles in the shed out of sight (a bus's whole body goes
 * in through the door, a tram car by car).
 */
import { Matrix4 } from 'three';
import { DETAIL_FROM, DETAILS } from '../kit/detail.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { MeshData } from '../kit/mesh.ts';
import { scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { BACK, FRONT, LEFT, Pen, RIGHT, textCells } from './depot-pen.ts';
import type { Out, P3, Skin } from './depot-pen.ts';
import { BRICK, PALE, PIER, skin, STEEL } from './depot-skin.ts';
import type { WindowGrid } from './depot-skin.ts';
import { coveringPaint, pickCovering } from './roof-trim.ts';

/** Eaves height and the saw-tooth's rise, metres. */
export const SHED_HEIGHT = 8.5;
export const TOOTH_RISE = 1.6;
const TOOTH_LENGTH = 7;
/** The covering's uv scale on the saw-tooth: 0.5 doubles the size of its slates and panels. */
const GRAIN = { slate: 0.5, seam: 0.6 } as const;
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
/** Hall windows run from 2.2 m to 7.1 m up: tall, under the cornice. */
const WINDOW_TOP = 7.1;
const WINDOW_HEIGHT = 4.9;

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
  /**
   * Everything drawn with the facade shader: brick walls with their windows, dressed stone trim,
   * and the plain concrete, steel and bay inside (the yard's too).
   */
  readonly walls: MeshData;
  /** The saw-tooth's covering and ridge caps, from the roof shader; none at the lowest level. */
  readonly roof: MeshData;
  /** North lights, the lettering, the neon and lamps. */
  readonly glow: MeshData;
  /** The yard's flagstones, from the paving shader, at the two nearest levels; further off they are in `walls`. */
  readonly paving: MeshData;
}

/** A shed's detail levels, most detailed first, and the metres from which each is drawn: the buildings'. */
export const SHED_LEVELS = DETAILS;
export const SHED_LEVEL_FROM = DETAIL_FROM;

/** The gable clock's hands, to be turned to the time (clockMatrix). */
export interface ShedClock {
  /** The face's centre, city space, just proud of it. */
  readonly centre: Vec3;
  /** The way the face looks: out to the street. */
  readonly ux: number;
  readonly uy: number;
  /** Each hand in the clock's frame, pointing at twelve. */
  readonly hour: MeshData;
  readonly minute: MeshData;
}

export interface ShedMesh {
  /** One per SHED_LEVELS: full has every pier and window, lowest is a lit box. */
  readonly levels: readonly ShedParts[];
  /** The light inside the bay at full detail, brightened while a bus passes. */
  readonly door: Triangles;
  /** The clock's hands, if the gable has room for a clock; drawn at full and medium detail. */
  readonly clock: ShedClock | undefined;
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

/** The saw-tooth's sash, the frames round the north lights: dark steel. */
const SASH = srgb(0x2a2b2d);
const INSIDE = srgb(0x2c2925);
/** Warm lit windows: a deep amber, under the window shader's so it never blows to white. */
export const WINDOW: Vec3 = scaled(srgb(0xff9a3c), 0.75);
const DARK: Vec3 = [0.008, 0.008, 0.01];
/** The north lights: sodium, not cyan. */
const NORTH: Vec3 = scaled(srgb(0xff9030), 0.55);
const LETTERS: Vec3 = scaled(srgb(0xffd9a0), 2.2);
const CLOCK: Vec3 = scaled(srgb(0xfff0d0), 0.9);
const BAY_LIGHT: Rgb = [0.32, 0.21, 0.1];
/** A parked vehicle's lit windscreen. */
const BAY_SCREEN: Vec3 = [0.3, 0.22, 0.11];
/** The lamps' light on the back wall. */
const BAY_PATCH: Rgb = [0.6, 0.42, 0.2];
/** Lamps on the bay's back wall: across from, across to, up from, up to (metres; clipped to the door). */
const BAY_PATCHES: readonly (readonly [number, number, number, number])[] = [
  [-3.4, -1.8, 3.1, 3.7],
  [-0.8, 0.8, 3.1, 3.7],
  [1.8, 3.4, 3.1, 3.7],
];
const BAY_LAMP: Rgb = [1.1, 0.85, 0.5];
/** Parked buses and trams in the bay: near black with a hint of blue. */
const VEHICLE = srgb(0x171a20);
/** How bright the city keeps the bay's light with no bus in the doorway (the far levels bake it in). */
export const DOOR_IDLE = 0.8;
/** Far off, the roof's colour: dark metal with the north lights' glow spread over it. */
const ROOF_FAR: Vec3 = scaled(NORTH, 0.35);
const LETTERS_FAR: Vec3 = scaled(LETTERS, 0.3);

function scaled(c: Vec3, k: number): Vec3 {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export { BRICK, PALE, Pen, STEEL, textCells };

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

/** The shed's triangles in city space, at each of SHED_LEVELS. */
export function buildShed(fit: ShedFit, place: ShedPlace, look: ShedLook): ShedMesh {
  const vx = -place.uy;
  const vy = place.ux;
  const to = (a: number, c: number, z: number): Vec3 => [
    place.x + place.ux * a + vx * c,
    place.y + place.uy * a + vy * c,
    place.z + z,
  ];
  const door: Triangles = { positions: [], colors: [] };
  const levels = SHED_LEVELS.map((_, level) => {
    const parts: ShedParts = {
      walls: new MeshData(),
      roof: new MeshData(),
      glow: new MeshData(),
      paving: new MeshData(),
    };
    const pens = {
      walls: new Pen(parts.walls, to),
      roof: new Pen(parts.roof, to),
      glow: new Pen(parts.glow, to),
    };
    drawShed(pens, level, fit, place, look, door);
    return parts;
  });
  const clockFace = clockSpot(fit);
  const clock =
    clockFace === undefined
      ? undefined
      : {
          centre: to(fit.halfLength + PROUD + 0.03, 0, clockFace.z),
          ux: place.ux,
          uy: place.uy,
          ...clockHands(clockFace.radius),
        };
  const [doorX, doorY] = to(fit.halfLength, 0, 0);
  return { levels, door, clock, doorX, doorY };
}

interface Pens {
  /** The facade shader's: walls, trim, concrete and steel. */
  readonly walls: Pen;
  /** The roof shader's. */
  readonly roof: Pen;
  readonly glow: Pen;
}

/**
 * The saw-tooth: each tooth rises towards the front and drops through its glazed north light,
 * the ridges running across the shed. Slopes are the roof shader's covering (uv in metres along
 * the eaves and up the slope); the gable ends are brick; a ridge cap at medium, a valley gutter
 * at full. Furthest off there is no roof to draw: the glow stands in (lowestShed).
 */
function sawTooth(
  pens: Pens,
  level: number,
  L: number,
  W: number,
  cover: Paint,
  brick: Skin,
  seed: number,
): void {
  const { walls, roof } = pens;
  const H = SHED_HEIGHT;
  const full = level === 0;
  const teeth = Math.max(1, Math.round((2 * L) / TOOTH_LENGTH));
  const step = (2 * L) / teeth;
  const slope = Math.hypot(step, TOOTH_RISE);
  const cap = scale(cover.color, 1.2);
  // A hall's roof is laid in large sheets and slabs: the covering's uvs run slower, so its courses
  // show from the road.
  const grain = GRAIN[cover.windows?.[0] === 3 ? 'seam' : 'slate'];
  const at = roof.at;
  for (let t = 0; t < teeth; t++) {
    const a = L - t * step;
    const b = a - step;
    roof.mesh.quad(
      at(b, -W, H),
      at(a, -W, H + TOOTH_RISE),
      at(a, W, H + TOOTH_RISE),
      at(b, W, H),
      cover,
      [
        [0, 0],
        [0, slope * grain],
        [2 * W * grain, slope * grain],
        [2 * W * grain, 0],
      ],
    );
    // The tooth's two gable ends, in the long walls' plane: brick under the slope.
    walls.poly(brick, LEFT, W, [
      [-a, H],
      [-b, H],
      [-a, H + TOOTH_RISE],
    ]);
    walls.poly(brick, RIGHT, W, [
      [b, H],
      [a, H],
      [a, H + TOOTH_RISE],
    ]);
    if (t === 0) {
      continue;
    }
    // The north light: a glazed wall in steel bars, a few panes lit from inside. Its storey is its
    // height, so it is one row of windows, a bay of about 5.5 m each.
    const bays = Math.max(1, Math.round((2 * W) / 5.5));
    walls.face(
      skin(SASH, 'render', 0, seed, {
        bay: (2 * W) / bays,
        storey: TOOTH_RISE,
        winW: 0.93,
        winH: 0.74,
        ground: H,
      }),
      [a, -W, H],
      [0, 2 * W, 0],
      [0, 0, TOOTH_RISE],
    );
    if (level <= 1) {
      roof.box(
        cap,
        a - 0.3,
        a + 0.02,
        -W - 0.03,
        W + 0.03,
        H + TOOTH_RISE - 0.06,
        H + TOOTH_RISE + 0.1,
      );
    }
    if (full) {
      walls.box(STEEL, a, a + 0.3, -W, W, H, H + 0.12);
    }
  }
}

/**
 * One level of the shed (SHED_LEVELS). Full has every pilaster, sill and lintel, the
 * district's name and the lit bay behind the door (`door`, drawn only then); medium keeps the
 * door's arch, the cornices, the names, the clock and the ridge caps; low is the brick mass under
 * its saw-tooth, the stepped gable, windows and door as light; lowest, a box with the roof's glow
 * and the name as a band. The walls' brick, stone and windows are the facade shader's.
 */
function drawShed(
  pens: Pens,
  level: number,
  fit: ShedFit,
  place: ShedPlace,
  look: ShedLook,
  door: Triangles,
): void {
  const { walls, glow } = pens;
  const { halfLength: L, halfWidth: W } = fit;
  const H = SHED_HEIGHT;
  const base = Math.min(place.base - place.z, 0) - 0.5;
  const dw = Math.min(fit.doorHalfWidth, W - 1);
  const bare = Math.min(Math.max(fit.roadInside, 0), 2 * L);
  const spring = DOOR_HEIGHT;
  const full = level === 0;
  const medium = level <= 1;
  const low = level <= 2;
  const seed = look.seed % 89;
  const brick = (u0: number, grid?: WindowGrid): Skin => skin(BRICK, 'brick', u0, seed, grid);
  const stone = skin(PALE, 'stone', 0, seed);
  const grid = (bay: number, width: number): WindowGrid => ({
    bay,
    storey: H,
    winW: width / bay,
    winH: WINDOW_HEIGHT / H,
  });
  if (!low) {
    lowestShed(pens, L, W, base, dw, brick);
    return;
  }
  // Room left over the arch's ring for the neon strip, under the cornice.
  const crown = Math.min(spring + ARCH_RISE[look.mode], H - CORNICE - 1.1);
  // A window's stone sill and lintel, standing out of the wall's own painted frame.
  const trim = (out: Out, d: number, m: number, width: number): void => {
    if (full) {
      walls.band(
        stone,
        out,
        d,
        m - width / 2 - 0.2,
        m + width / 2 + 0.2,
        1.9,
        WINDOW_TOP - WINDOW_HEIGHT - 0.1,
        0.1,
      );
      walls.band(
        stone,
        out,
        d,
        m - width / 2 - 0.2,
        m + width / 2 + 0.2,
        WINDOW_TOP + 0.05,
        WINDOW_TOP + 0.3,
        0.1,
        true,
        true,
      );
    }
  };
  const plinth = (out: Out, d: number, s0: number, s1: number): void => {
    if (full) {
      walls.band(stone, out, d, s0, s1, base, PLINTH, 0.08);
    }
  };
  const cornice = (out: Out, d: number, s: number): void => {
    if (medium) {
      walls.band(stone, out, d, -s - 0.3, s + 0.3, H - CORNICE, H, 0.3, true, true);
    }
  };

  // The arch over the door: a segment of a circle through its springings and crown.
  const rise = crown - spring;
  const radius = (dw * dw + rise * rise) / (2 * rise);
  const archAt = (s: number): number =>
    crown - radius + Math.sqrt(Math.max(0, radius * radius - s * s));

  // Long walls: brick to the eaves with the hall windows, a plinth and cornice, pilasters between.
  const bays = Math.max(2, Math.round((2 * L) / BAY));
  const bay = (2 * L) / bays;
  const windowWidth = Math.min(2.6, bay - 2.4);
  for (const out of [LEFT, RIGHT]) {
    walls.rect(
      brick(-L, windowWidth > 0.8 ? grid(bay, windowWidth) : undefined),
      out,
      W,
      -L,
      L,
      base,
      H,
    );
    plinth(out, W, -L, L);
    cornice(out, W, L);
    for (let k = 0; k <= bays; k++) {
      const s = -L + k * bay;
      if (full) {
        walls.band(
          skin(PIER, 'brick', -L, seed),
          out,
          W,
          Math.max(-L, s - 0.4),
          Math.min(L, s + 0.4),
          PLINTH,
          H - CORNICE,
          0.1,
        );
      }
      if (k < bays && windowWidth > 0.8) {
        trim(out, W, s + bay / 2, windowWidth);
      }
    }
  }
  // The back: plain brick.
  walls.rect(brick(-W), BACK, L, -W, W, base, H);
  plinth(BACK, L, -W, W);
  cornice(BACK, L, W);

  // The front: brick either side of the door and over its arch, the arch in pale stone.
  // Where there is room, a window each side, in a wall piece whose one bay is that room.
  const side = W - dw - 0.7;
  const w = Math.min(2.4, side - 2.4);
  const windowed = side > 4 ? grid(side, w) : undefined;
  walls.rect(brick(-W, windowed), FRONT, L, -W, -dw - 0.7, base, H);
  walls.rect(brick(dw + 0.7, windowed), FRONT, L, dw + 0.7, W, base, H);
  walls.rect(brick(-W), FRONT, L, -dw - 0.7, -dw, base, H);
  walls.rect(brick(dw + 0.7), FRONT, L, dw, dw + 0.7, base, H);
  const segments = full ? 6 : 4;
  for (let i = 0; i < segments; i++) {
    const s0 = -dw + (2 * dw * i) / segments;
    const s1 = -dw + (2 * dw * (i + 1)) / segments;
    walls.poly(brick(-W), FRONT, L, [
      [s0, archAt(s0)],
      [s1, archAt(s1)],
      [s1, H],
      [s0, H],
    ]);
    if (medium) {
      // The arch's voussoirs, a ring of pale stone round it, standing out.
      const ring = 0.7;
      walls.poly(stone, FRONT, L + 0.15, [
        [s0, archAt(s0)],
        [s1, archAt(s1)],
        [s1 * (1 + ring / dw), archAt(s1) + ring],
        [s0 * (1 + ring / dw), archAt(s0) + ring],
      ]);
    }
  }
  if (base < 0) {
    walls.rect(brick(-W), FRONT, L, -dw, dw, base, 0);
  }
  plinth(FRONT, L, -W, -dw - 0.7);
  plinth(FRONT, L, dw + 0.7, W);
  if (full) {
    // Pale stone piers either side of the door, under the arch's ring.
    walls.band(stone, FRONT, L, -dw - 0.7, -dw, base, spring, 0.15, true);
    walls.band(stone, FRONT, L, dw, dw + 0.7, base, spring, 0.15, true);
    // The steel frame of the doorway, slim.
    walls.box(STEEL, L - 0.15, L + 0.1, -dw, -dw + 0.18, 0, spring);
    walls.box(STEEL, L - 0.15, L + 0.1, dw - 0.18, dw, 0, spring);
  }
  cornice(FRONT, L, W);
  if (windowed !== undefined) {
    for (const m of [-(dw + 0.7 + side / 2), dw + 0.7 + side / 2]) {
      trim(FRONT, L, m, w);
    }
  }
  // The one neon strip, over the arch.
  glow.rect(
    scaled(look.neon, 3),
    FRONT,
    L + 0.15 + PROUD,
    -0.7 * dw,
    0.7 * dw,
    crown + 0.85,
    crown + 1.01,
  );

  // In through the door: the bay's walls and ceiling, its floor past the road, its lit back.
  const depth = Math.min(BAY_DEPTH, 2 * L - 1);
  if (medium) {
    walls.face(INSIDE, [L, -dw, 0], [-depth, 0, 0], [0, 0, crown]);
    walls.face(INSIDE, [L - depth, dw, 0], [depth, 0, 0], [0, 0, crown]);
    walls.face(INSIDE, [L - depth, -dw, crown], [0, 2 * dw, 0], [depth, 0, 0]);
  }
  if (full) {
    if (depth > bare) {
      walls.face(INSIDE, [L - depth, -dw, 0.05], [depth - bare, 0, 0], [0, 2 * dw, 0]);
    }
    bayLight(door, walls, L, dw, depth, crown, bare, look.mode);
  } else if (medium) {
    // The bay's back wall, dark with a few lamps lit as the city leaves them with no bus in the doorway.
    glow.rect(bayIdle(0.2), FRONT, L - depth + 0.06, -dw, dw, 0, crown);
    for (const [c0, c1, z0, z1] of BAY_PATCHES) {
      glow.rect(
        scaled(BAY_PATCH, DOOR_IDLE),
        FRONT,
        L - depth + 0.08,
        Math.max(c0, -dw),
        Math.min(c1, dw),
        z0,
        z1,
      );
    }
    bayFittings(walls, undefined, L, dw, depth, crown, bare, look.mode, glow);
  } else {
    glow.rect(bayIdle(0.3), FRONT, L + PROUD, -dw, dw, 0, spring);
  }

  // The saw-tooth, in slate or standing seam (a depot's own pick, the same at every level).
  const cover = coveringPaint(pickCovering(new Random(look.seed * 53 + 11), ['slate', 'seam']), 1);
  sawTooth(pens, level, L, W, cover, brick(-L), seed);

  // The stepped gable over the front, coped in stone: the depot's name, its district, a clock.
  const gableHalf = (k: number): number => W * (1 - 0.24 * k);
  for (let k = 0; k < 3; k++) {
    const half = gableHalf(k);
    const z0 = H + k * GABLE_STEP;
    walls.box(brick(-W), L - 0.6, L, -half, half, z0, z0 + GABLE_STEP);
    if (medium) {
      walls.box(
        stone,
        L - 0.7,
        L + 0.1,
        -half - 0.1,
        half + 0.1,
        z0 + GABLE_STEP,
        z0 + GABLE_STEP + 0.2,
      );
    }
  }
  const title = depotTitle(look.mode);
  const titleHeight = Math.min(1.1, ((2 * gableHalf(0) - 2) * 7) / textCells(title));
  const titleTop = H + GABLE_STEP / 2 + titleHeight / 2;
  if (!medium) {
    // The name too small to read: a band of its light.
    const half = (textCells(title) * titleHeight) / 14;
    glow.rect(LETTERS_FAR, FRONT, L + PROUD, -half, half, titleTop - titleHeight, titleTop);
    return;
  }
  glow.letters(LETTERS, FRONT, L + PROUD, title, titleHeight, titleTop);
  const district = letterable(look.district);
  if (district.length > 0) {
    const height = Math.min(0.8, ((2 * gableHalf(1) - 1.5) * 7) / textCells(district));
    const mid = H + GABLE_STEP * 1.5;
    glow.letters(LETTERS, FRONT, L + PROUD, district, height, mid + height / 2);
  }
  const face = clockSpot(fit);
  if (face !== undefined) {
    clockFace(glow, L, face.z, face.radius);
  }
}

/** Furthest off: the brick box, the gable's first step, the roof's glow, the name and door as light. */
function lowestShed(
  pens: Pens,
  L: number,
  W: number,
  base: number,
  dw: number,
  brick: (u0: number) => Skin,
): void {
  const { walls, glow } = pens;
  const H = SHED_HEIGHT;
  for (const out of [LEFT, RIGHT]) {
    walls.rect(brick(-L), out, W, -L, L, base, H);
  }
  walls.rect(brick(-W), BACK, L, -W, W, base, H);
  walls.rect(brick(-W), FRONT, L, -W, W, base, H);
  walls.box(brick(-W), L - 0.6, L, -W, W, H, H + GABLE_STEP);
  glow.face(ROOF_FAR, [-L, -W, H + TOOTH_RISE / 2], [2 * L, 0, 0], [0, 2 * W, 0]);
  glow.rect(LETTERS_FAR, FRONT, L + PROUD, -W + 1, W - 1, H + 0.3, H + GABLE_STEP - 0.3);
  glow.rect(bayIdle(0.8), FRONT, L + PROUD, -dw, dw, 0, DOOR_HEIGHT);
}

/** The bay's light, as bright as the city keeps it with no bus in the doorway, times `k`. */
function bayIdle(k: number): Vec3 {
  return scaled([BAY_LIGHT[0], BAY_LIGHT[1], BAY_LIGHT[2]], DOOR_IDLE * k);
}

/** Close up: the bay's dim back wall and lamps, as triangles the city brightens while a bus passes. */
function bayLight(
  door: Triangles,
  stone: Pen,
  L: number,
  dw: number,
  depth: number,
  crown: number,
  bare: number,
  mode: 'bus' | 'tram',
): void {
  const to = stone.at;
  const back = L - depth + 0.05;
  const dim = BAY_LIGHT.map((v) => v * 0.25) as unknown as Rgb;
  plain(
    door,
    to,
    dim,
    [back + 0.02, -dw, 0],
    [back + 0.02, dw, 0],
    [back + 0.02, dw, crown],
    [back + 0.02, -dw, crown],
  );
  for (const [c0, c1, z0, z1] of BAY_PATCHES) {
    const [a, b] = [Math.max(c0, -dw), Math.min(c1, dw)];
    plain(
      door,
      to,
      BAY_LIGHT,
      [back + 0.03, a, z0],
      [back + 0.03, b, z0],
      [back + 0.03, b, z1],
      [back + 0.03, a, z1],
    );
  }
  for (const a of [L - 2.5, L - 6.5, L - 10.5]) {
    if (a > L - depth) {
      plain(
        door,
        to,
        BAY_LAMP,
        [a - 0.4, -dw + 0.5, crown - 0.5],
        [a - 0.4, dw - 0.5, crown - 0.5],
        [a + 0.4, dw - 0.5, crown - 0.5],
        [a + 0.4, -dw + 0.5, crown - 0.5],
      );
    }
  }
  bayFittings(stone, door, L, dw, depth, crown, bare, mode);
}

/**
 * What stands in the bay: the dark back wall, roof beams and a vehicle parked
 * along each wall (their windows lit when `door` is given, as it brightens with the bay).
 */
function bayFittings(
  walls: Pen,
  door: Triangles | undefined,
  L: number,
  dw: number,
  depth: number,
  crown: number,
  bare: number,
  mode: 'bus' | 'tram',
  glow?: Pen,
): void {
  const back = L - depth + 0.05;
  for (let a = L - 3; a > back + 1; a -= 3.5) {
    walls.box(INSIDE, a - 0.15, a + 0.15, -dw, dw, crown - 0.5, crown);
  }
  walls.face(INSIDE, [back, -dw, 0], [0, 2 * dw, 0], [0, 0, crown]);
  // Nose to the doorway, clear of the road's bare run; where the road runs to the back wall,
  // two buses' rears stand at the wall, where it ends.
  const tail = back + 0.6;
  const nose = Math.max(Math.min(tail + 10, L - bare - 1.5), tail + 3.2);
  const high = mode === 'tram' ? 3.6 : 3.1;
  for (const side of [-1, 1]) {
    const [c0, c1] = side < 0 ? [-dw + 0.3, -dw + 2.7] : [dw - 2.7, dw - 0.3];
    walls.box(VEHICLE, tail, nose, c0, c1, 0, high);
    // Their windscreens, lit: in the city's bay light near, in the glow at standard detail.
    glow?.rect(scaled(BAY_SCREEN, DOOR_IDLE), FRONT, nose + PROUD, c0 + 0.2, c1 - 0.2, 1.6, 2.6);
    if (door !== undefined) {
      const lane = side < 0 ? c1 + 0.01 : c0 - 0.01;
      const [z0, z1] = [1.3, 2.4];
      const lit: Rgb = [BAY_LAMP[0] * 0.35, BAY_LAMP[1] * 0.35, BAY_LAMP[2] * 0.35];
      plain(
        door,
        walls.at,
        lit,
        [tail + 0.5, lane, z0],
        [nose - 0.5, lane, z0],
        [nose - 0.5, lane, z1],
        [tail + 0.5, lane, z1],
      );
      plain(
        door,
        walls.at,
        lit,
        [nose + 0.01, c0 + 0.2, z0 + 0.3],
        [nose + 0.01, c1 - 0.2, z0 + 0.3],
        [nose + 0.01, c1 - 0.2, z1 + 0.2],
        [nose + 0.01, c0 + 0.2, z1 + 0.2],
      );
    }
  }
}

/** Where the clock is on the gable's top step: its centre's height and radius; none if too small. */
function clockSpot(fit: ShedFit): { z: number; radius: number } | undefined {
  const radius = Math.min(0.7, fit.halfWidth * (1 - 0.48) - 0.4);
  return radius < 0.3 ? undefined : { z: SHED_HEIGHT + GABLE_STEP * 2.5, radius };
}

/** The clock's face: a disc of `radius` on the gable's front at height `z`. */
function clockFace(glow: Pen, L: number, z: number, radius: number): void {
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
}

/**
 * The clock's two hands, each pointing at twelve in the clock's own frame: x to the right as
 * seen from the street, y up, z out of the face. clockMatrix turns and places them.
 */
function clockHands(radius: number): { hour: MeshData; minute: MeshData } {
  const hand = (length: number): MeshData => {
    const mesh = new MeshData();
    const w = 0.05;
    const r = radius * length;
    mesh.quad([-w, -w, 0], [w, -w, 0], [w, r, 0], [-w, r, 0], { color: DARK });
    return mesh;
  };
  return { hour: hand(0.5), minute: hand(0.8) };
}

/** How far round each hand is at `hours` past midnight, in turns from twelve. */
export function clockTurns(hours: number): { hour: number; minute: number } {
  return { hour: (((hours % 12) + 12) % 12) / 12, minute: ((hours % 1) + 1) % 1 };
}

/**
 * A hand's matrix: its clock-frame mesh (ShedClock) turned `turns` clockwise as seen from the
 * street, then stood on the gable at the clock's centre less `origin`.
 */
export function clockMatrix(clock: ShedClock, turns: number, origin: Vec3 = [0, 0, 0]): Matrix4 {
  const angle = -2 * Math.PI * turns;
  const [cs, sn] = [Math.cos(angle), Math.sin(angle)];
  // The face's frame in city space: right (-uy, ux, 0), up (0, 0, 1), out (ux, uy, 0).
  const [rx, ry] = [-clock.uy, clock.ux];
  // Turned in the face's plane: x' = x cos - y sin, y' = x sin + y cos.
  return new Matrix4().set(
    rx * cs,
    -rx * sn,
    clock.ux,
    clock.centre[0] - origin[0],
    ry * cs,
    -ry * sn,
    clock.uy,
    clock.centre[1] - origin[1],
    sn,
    cs,
    0,
    clock.centre[2] - origin[2],
    0,
    0,
    0,
    1,
  );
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
