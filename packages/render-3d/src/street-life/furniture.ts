import type { AssetBuild, Detail, LightSpec, Paint } from '@neon-transit/assets';
import { atDetail, light, place, Random, scale, shapes, srgb } from '@neon-transit/assets';
import { detailNow } from '../parks/detail.ts';
import { bench, bikeRack, Parts } from '../parks/furniture.ts';
import type { StreetThing } from './types.ts';

/**
 * The street things of types.ts as geometry: café tables with their chairs,
 * parasols, A-boards, planters, tubs, bins, bollards, an advertising column,
 * and the park bench and bike rack, after the concept's hand-placed street.
 * Seated people come later and are not drawn here. Everything is placed and
 * turned in city space and merged by material.
 *
 * Each thing draws all its random choices first and only then decides what
 * to keep, so a seed gives the same look at every level of detail. These
 * appear by the thousand, so they are cheap: a table set stays near 300
 * triangles and a small item near 100 at `full`, `medium` keeps about half,
 * `low` keeps only blocks for the big things (parasol, column, planter) and
 * `lowest` keeps nothing.
 */

/** The warm of a lit terrace at night. */
const WARM = 0xffc27a;
const STEEL: Paint = { color: scale(srgb(0x2a2e36), 0.9) };
const FABRIC = [0xe8dcc0, 0x7a1e22, 0x1f4a3a, 0x23304a, 0xd8d2c4, 0x8a5a2a];
const CORTEN: Paint = { color: scale(srgb(0x5a3020), 0.7) };
const PLANTER_STONE: Paint = { color: scale(srgb(0x4a4c52), 0.28) };
const SOIL: Paint = { color: scale(srgb(0x1a1a18), 0.5) };
const LEAVES = [0x1d3519, 0x22401c, 0x29461f, 0x1f3a24, 0x2e4a1a, 0x30401c];
/** Muted blooms: under the lamps, saturated ones read as bright dots. */
const FLOWERS = [0x80404c, 0x8a7a48, 0x8a8684, 0x6a4a68, 0x80523a];
/** Foliage is near-black green: in the 'stone' material, lamp light turns it pale. */
const LEAF_DARK: readonly [number, number] = [0.16, 0.24];
const FLOWER_DARK: readonly [number, number] = [0.3, 0.45];
const CHAIR: Paint = { color: scale(srgb(0x1c1e22), 1.1) };
const RATTAN: Paint = { color: scale(srgb(0x6a4a30), 0.8) };
const TABLE: Paint = { color: scale(srgb(0xb0aca0), 0.7) };
const BIN: Paint = { color: scale(srgb(0x1f3328), 0.9) };
const BOLLARD_BAND: Paint = { color: srgb(0xb0b0a8) };
const COLUMN: Paint = { color: scale(srgb(0x1f3a2e), 0.9) };
const POSTERS = [0xd8c8a0, 0xc04030, 0x2a5ad0, 0xe8b030, 0xe8e0d0, 0x3a7a5a];
const BOARDS = [0x1a1a1e, 0x2a3a2a, 0x3a2620];

/** A café table's height, and where its chair seats are. */
const TABLE_HEIGHT = 0.72;
const SEAT_HEIGHT = 0.42;
/** The canopy of a parasol is this high. */
const PARASOL_TOP = 2.6;
/** A closed parasol is one in this many. */
const CLOSED_PARASOLS = 0.25;
/** The planter's length when its `size` is 0, metres. */
const PLANTER_LENGTH = 1.5;
/** The column's height to its cap, metres. */
const COLUMN_HEIGHT = 2.85;

/** The parts of one model (in its own frame) and the lights it casts. */
interface Model {
  readonly parts: Parts;
  readonly lights: LightSpec[];
}

/** A low rounded bush `r` across, `h` tall, standing at (x, y, z). */
function bush(
  m: Model,
  x: number,
  y: number,
  z: number,
  r: number,
  h: number,
  paint: Paint,
  n: number,
) {
  const profile: [number, number][] = [
    [0, 0],
    [r, h * 0.45],
    [r * 0.7, h * 0.85],
    [0, h],
  ];
  m.parts.add('stone', shapes.lathe(profile, paint, n), place(x, y, z));
}

/** A plant in a bed: a bush, or a clump of flowers (bushes are taller). */
interface Plant {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly h: number;
  readonly flowers: boolean;
  readonly paint: Paint;
}

/** Bushes and flowers over a `w` by `d` patch of soil, `lush` crowding them. */
function plants(random: Random, w: number, d: number, lush: number): Plant[] {
  const list: Plant[] = [];
  const n = Math.max(1, Math.round(((w * d) / 1.2) * lush));
  for (let i = 0; i < n; i++) {
    const r = Math.min(random.range(0.3, 0.6), w / 2, d / 2);
    const x = random.range(-w / 2 + r * 0.7, w / 2 - r * 0.7);
    const y = random.range(-d / 2 + r * 0.7, d / 2 - r * 0.7);
    const flowers = random.chance(0.3);
    const colors = flowers ? FLOWERS : LEAVES;
    const dark = flowers ? FLOWER_DARK : LEAF_DARK;
    const paint = { color: scale(srgb(random.pick(colors)), random.range(...dark)) };
    const h = flowers ? random.range(0.2, 0.35) : random.range(0.4, 0.9);
    list.push({ x, y, r: flowers ? r * 0.5 : r, h, flowers, paint });
  }
  return list;
}

/** A seat round a café table, in the table's frame: its middle, and the way it faces. */
interface Seat {
  readonly x: number;
  readonly y: number;
  readonly face: number;
}

/** How a café table is laid out: its top, its chairs, and where they stand. */
function tableLayout(
  random: Random,
  size: number,
): { round: boolean; chair: Paint; seats: Seat[] } {
  const count = size >= 4 ? 4 : 2;
  const round = count <= 2 || random.chance(0.5);
  const chair = random.chance(0.5) ? CHAIR : RATTAN;
  const turn0 = random.range(-0.2, 0.2) + (count === 2 ? Math.PI / 2 : 0);
  const seats: Seat[] = [];
  for (let k = 0; k < count; k++) {
    const a = turn0 + (k * Math.PI * 2) / count + random.range(-0.15, 0.15);
    // Four round a table sit further out, so their knees don't meet under it.
    const d = count > 2 ? random.range(0.74, 0.8) : random.range(0.62, 0.7);
    // The chair faces the table: its front points back at the middle.
    seats.push({ x: Math.cos(a) * d, y: Math.sin(a) * d, face: a + Math.PI });
  }
  return { round, chair, seats };
}

/**
 * A café table's seats in city space: the middle of each seat, on the ground
 * (its top is SEAT_HEIGHT plus 0.04 up: the people's SEAT), and the heading of
 * someone sat on it facing the table.
 */
export function cafeSeats(
  thing: StreetThing,
): { x: number; y: number; z: number; heading: number }[] {
  const c = Math.cos(thing.turn);
  const s = Math.sin(thing.turn);
  return tableLayout(new Random(thing.seed), thing.size).seats.map((seat) => ({
    x: thing.x + c * seat.x - s * seat.y,
    y: thing.y + s * seat.x + c * seat.y,
    z: thing.z,
    heading: seat.face + thing.turn,
  }));
}

/** A café table with two or four chairs, its candle a warm dot. */
function cafeTable(random: Random, size: number, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const { round, chair, seats } = tableLayout(random, size);
  if (level <= 1) {
    const top = round
      ? shapes.cylinder(0.36, 0.03, TABLE, level === 0 ? 8 : 6)
      : shapes.box(0.75, 0.75, 0.03, TABLE);
    m.parts.add('metal', top, place(0, 0, TABLE_HEIGHT));
    m.parts.add('metal', shapes.cylinder(0.03, TABLE_HEIGHT, STEEL, 4));
  }
  if (level === 0) {
    m.parts.add('metal', shapes.cylinder(0.22, 0.03, STEEL, 6));
    // A candle in a glass: the warm dot of a terrace at night.
    const candle = { color: light(WARM, 4) };
    m.parts.add('glow', shapes.cylinder(0.035, 0.08, candle, 5), place(0, 0, TABLE_HEIGHT + 0.03));
  }
  for (const { x, y, face } of seats) {
    const a = face - Math.PI;
    if (level > 1) {
      continue;
    }
    m.parts.add('metal', shapes.box(0.4, 0.4, 0.04, chair), place(x, y, SEAT_HEIGHT, face));
    const back = place(x + Math.cos(a) * 0.2, y + Math.sin(a) * 0.2, SEAT_HEIGHT + 0.04, face);
    m.parts.add('metal', shapes.box(0.04, 0.4, 0.42, chair), back);
    if (level === 0) {
      // Two side frames for the four legs: from above or across a street they read the same.
      for (const side of [-0.17, 0.17]) {
        const sx = x - side * Math.sin(face);
        const sy = y + side * Math.cos(face);
        m.parts.add('metal', shapes.box(0.36, 0.025, SEAT_HEIGHT, chair), place(sx, sy, 0, face));
      }
    }
  }
  return m;
}

/** A square market parasol over a table, open (with a warm lamp under it) or closed. */
function parasol(random: Random, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const r = random.range(1.2, 1.6);
  const color = scale(srgb(random.pick(FABRIC)), random.range(0.75, 0.9));
  const closed = random.chance(CLOSED_PARASOLS);
  const fabric = { color };
  if (closed) {
    if (level <= 1) {
      m.parts.add('metal', shapes.cylinder(0.025, PARASOL_TOP + 0.2, STEEL, 4));
      const furled = shapes.lathe(
        [
          [0, 1.9],
          [0.09, 2.05],
          [0.1, 2.6],
          [0, 2.85],
        ],
        fabric,
        level === 0 ? 6 : 4,
      );
      m.parts.add('paint', furled);
    }
    return m;
  }
  const top = PARASOL_TOP;
  const edge = r * Math.SQRT2;
  if (level <= 1) {
    m.parts.add('metal', shapes.cylinder(0.025, top + 0.2, STEEL, 4));
  }
  if (level === 0) {
    m.parts.add('stone', shapes.box(0.45, 0.45, 0.08, PLANTER_STONE), place(0, 0, 0));
  }
  // Four sloping panels to a point, and a short valance round the edge.
  const profile: [number, number][] =
    level === 0
      ? [
          [0, top - 0.02],
          [edge, top - 0.02],
          [edge, top],
          [0.05, top + 0.45],
          [0, top + 0.47],
        ]
      : [
          [edge, top - 0.02],
          [edge, top],
          [0, top + 0.47],
        ];
  m.parts.add('paint', shapes.lathe(profile, fabric, 4), place(0, 0, 0, Math.PI / 4));
  if (level === 0) {
    const lamp = { color: light(WARM, 1.6) };
    m.parts.add('glow', shapes.box(0.5, 0.5, 0.04, lamp), place(0, 0, top - 0.1));
  }
  if (level <= 2) {
    m.lights.push({ position: [0, 0, top - 0.2], color: light(WARM, 1), intensity: 20, range: 5 });
  }
  return m;
}

/** A pavement board in front of a shop: an A-frame, its faces to ±x. */
function aBoard(random: Random, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const face: Paint = { color: srgb(random.pick(BOARDS)) };
  if (level > 1) {
    return m;
  }
  for (const x of [-0.14, 0.14]) {
    m.parts.add('paint', shapes.box(0.04, 0.6, 0.95, face), place(x, 0, 0));
  }
  m.parts.add(
    'glow',
    shapes.box(0.05, 0.45, 0.4, { color: light(0xf0e8d8, 0.35) }),
    place(0.16, 0, 0.35),
  );
  if (level === 0) {
    m.parts.add('paint', shapes.box(0.3, 0.6, 0.04, face), place(0, 0, 0.92));
  }
  return m;
}

/** A rectangular planter `length` along x, planted; corten or concrete. */
function planter(random: Random, length: number, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const w = length > 0 ? length : PLANTER_LENGTH;
  const d = random.range(0.55, 0.7);
  const h = random.range(0.45, 0.6);
  const wall = random.chance(0.5) ? CORTEN : PLANTER_STONE;
  const list = plants(random, w - 0.2, d - 0.2, 1.2);
  const [first] = list;
  m.parts.add('stone', shapes.box(w, d, h, wall), place(0, 0, 0));
  if (level === 2 && first !== undefined) {
    // One green block for the planting.
    m.parts.add('stone', shapes.box(w - 0.2, d - 0.2, 0.35, first.paint), place(0, 0, h));
  }
  if (level <= 1) {
    m.parts.add('stone', shapes.box(w - 0.12, d - 0.12, 0.02, SOIL), place(0, 0, h - 0.04));
    for (const p of list) {
      if (!p.flowers) {
        bush(m, p.x, p.y, h - 0.09, p.r, p.h, p.paint, level === 0 ? 6 : 4);
      } else if (level === 0) {
        const profile: [number, number][] = [
          [0, 0],
          [p.r, p.h * 0.3],
          [0, p.h],
        ];
        m.parts.add('stone', shapes.lathe(profile, p.paint, 6), place(p.x, p.y, h - 0.04));
      }
    }
  }
  return m;
}

/** A round planter on the pavement, with a small tree or a big shrub in it. */
function tub(random: Random, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const r = random.range(0.4, 0.55);
  const wall = random.chance(0.5) ? CORTEN : PLANTER_STONE;
  const shrub = random.chance(0.5);
  const paint = { color: scale(srgb(random.pick(LEAVES)), random.range(...LEAF_DARK)) };
  const height = random.range(0.8, 1.2);
  if (level > 1) {
    return m;
  }
  const n = level === 0 ? 10 : 6;
  m.parts.add('stone', shapes.cylinder(r, 0.55, wall, n));
  if (level === 0) {
    m.parts.add('stone', shapes.cylinder(r - 0.05, 0.02, SOIL, 8), place(0, 0, 0.55));
  }
  if (shrub) {
    bush(m, 0, 0, 0.5, r + 0.1, height, paint, level === 0 ? 6 : 4);
  } else {
    m.parts.add(
      'stone',
      shapes.cylinder(0.04, 1.4, { color: srgb(0x2a2018) }, 4),
      place(0, 0, 0.5),
    );
    bush(m, 0, 0, 1.6, 0.45, 0.8, paint, level === 0 ? 6 : 4);
  }
  return m;
}

/** A litter bin, dark green with a steel lid. */
function bin(level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  if (level === 0) {
    m.parts.add('paint', shapes.cylinder(0.24, 0.85, BIN, 8));
    m.parts.add('metal', shapes.cylinder(0.27, 0.06, STEEL, 8), place(0, 0, 0.85));
  } else if (level === 1) {
    m.parts.add('paint', shapes.cylinder(0.25, 0.9, BIN, 6));
  }
  return m;
}

/** A steel bollard with a pale band. */
function bollard(level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  if (level === 0) {
    m.parts.add('metal', shapes.cylinder(0.09, 0.9, STEEL, 6));
    m.parts.add('paint', shapes.cylinder(0.095, 0.06, BOLLARD_BAND, 6), place(0, 0, 0.74));
  } else if (level === 1) {
    m.parts.add('metal', shapes.cylinder(0.09, 0.9, STEEL, 4));
  }
  return m;
}

/** An advertising column: posters round a green drum under a domed cap, lit from the cap. */
function column(random: Random, level: number): Model {
  const m: Model = { parts: new Parts(), lights: [] };
  const posters = [0, 1, 2, 3].map((k) => ({
    a: (k * Math.PI) / 2 + random.range(-0.2, 0.2),
    color: light(random.pick(POSTERS), random.range(0.5, 0.8)),
    w: random.range(0.9, 1.3),
    z: random.range(0.9, 1.3),
  }));
  if (level === 3) {
    return m;
  }
  if (level === 2) {
    m.parts.add('paint', shapes.cylinder(0.58, COLUMN_HEIGHT + 0.1, COLUMN, 6, 0.55));
    return m;
  }
  const n = level === 0 ? 10 : 8;
  m.parts.add(
    'paint',
    shapes.cylinder(0.56, COLUMN_HEIGHT - 0.35, COLUMN, n, 0.56),
    place(0, 0, 0.35),
  );
  m.parts.add('paint', shapes.cylinder(0.62, 0.35, COLUMN, n));
  for (const p of posters) {
    const poster = shapes.box(0.04, 0.62, p.w, { color: p.color });
    m.parts.add('glow', poster, place(Math.cos(p.a) * 0.57, Math.sin(p.a) * 0.57, p.z, p.a));
  }
  m.parts.add('paint', shapes.cylinder(0.68, 0.12, COLUMN, n), place(0, 0, COLUMN_HEIGHT));
  if (level === 0) {
    const dome: [number, number][] = [
      [0.6, 2.97],
      [0.45, 3.25],
      [0.1, 3.4],
      [0, 3.5],
    ];
    m.parts.add('paint', shapes.lathe(dome, COLUMN, n));
    m.parts.add(
      'glow',
      shapes.cylinder(0.6, 0.06, { color: light(WARM, 2) }, n),
      place(0, 0, 2.79),
    );
  }
  m.lights.push({ position: [0, 0, 2.7], color: light(WARM, 1), intensity: 30, range: 7 });
  return m;
}

/** Builds one thing in its own frame, or an empty model when this level keeps none of it. */
function model(thing: StreetThing, level: number): Model {
  const random = new Random(thing.seed);
  switch (thing.kind) {
    case 'cafeTable':
      return cafeTable(random, thing.size, level);
    case 'parasol':
      return parasol(random, level);
    case 'aBoard':
      return aBoard(random, level);
    case 'planter':
      return planter(random, thing.size, level);
    case 'tub':
      return tub(random, level);
    case 'bin':
      return bin(level);
    case 'bollard':
      return bollard(level);
    case 'column':
      return column(random, level);
    case 'bench': {
      // The park bench, kept by the same rule: nothing from low down.
      const m: Model = { parts: new Parts(), lights: [] };
      if (level <= 1) {
        m.parts.include(bench());
      }
      return m;
    }
    case 'bikeRack': {
      // The park rack always has five stands, whatever the thing's size; its hoops and bikes
      // are too fine to show past full.
      const m: Model = { parts: new Parts(), lights: [] };
      if (level === 0) {
        m.parts.include(bikeRack(thing.seed));
      }
      return m;
    }
  }
}

/** Every thing, placed and turned in city space, merged by material, at one level of detail. */
export function buildStreetThings(things: readonly StreetThing[], detail: Detail): AssetBuild {
  return atDetail(detail, () => {
    const level = detailNow();
    const all = new Parts();
    const lights: LightSpec[] = [];
    if (level >= 3) {
      return all.build();
    }
    for (const thing of things) {
      const m = model(thing, level);
      const at = place(thing.x, thing.y, thing.z, thing.turn);
      all.include(m.parts.build(), at);
      const c = Math.cos(thing.turn);
      const s = Math.sin(thing.turn);
      for (const lamp of m.lights) {
        const [lx, ly, lz] = lamp.position;
        lights.push({
          ...lamp,
          position: [thing.x + c * lx - s * ly, thing.y + s * lx + c * ly, thing.z + lz],
        });
      }
    }
    return { parts: all.meshes, lights };
  });
}
