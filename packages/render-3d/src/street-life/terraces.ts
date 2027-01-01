import type { Vec2 } from '@neon-transit/assets';
import { forecourtTop, hasForecourt, polygon, Random } from '@neon-transit/assets';
import {
  cityRoads,
  fromRoadLab,
  polygonCount,
  roadType,
  StreetFlag,
  toRoadLab,
} from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { types, verge } from '@neon-transit/roadlab/network.ts';
import type { FittedLot } from '../fit.ts';
import { fitLot } from '../fit.ts';
import type { FittedFrontage } from '../frontage.ts';
import { lotFloor } from '../floors.ts';
import { fitFrontage } from '../frontage.ts';
import { hash3, liveliness, mix, unit } from './noise.ts';
import type { StreetThingKind } from './types.ts';
import { KERB_TOP } from './types.ts';
import type { World } from './world.ts';
import { edgeDistance } from './world.ts';

/**
 * Café terraces and boards at shops. A shop is a tenement or midrise with
 * shops on the ground floor. A share of them, high in the busy quarters and
 * low in the quiet ones, put tables out; the rest stay bare, and many get an
 * A-board by the door. Where a shop's front wall is up against the pavement,
 * a pair of two-seat tables stand along the wall with their chairs in a row
 * beside it, on the pavement's back strip so a walker keeps 0.9 m or more at
 * the kerb side. Where a shop stands well back (a forecourt paved wall to
 * pavement, see the assets' frontage generator) up to four tables stand there
 * to either side of the door's path, tucked between the wall and the
 * forecourt's own planters. Tables get parasols, mostly.
 *
 * Each shop rolls for itself, from its lot and the city's seed alone, so the
 * result does not depend on how the city is cut into tiles. Its things carry
 * the lot, so a depot clearing the lot takes them away.
 */

/** A shop's chance of tables out: from the quietest quarter to the busiest. */
const QUIET_SHARE = 0.03;
const BUSY_SHARE = 0.4;
/** A shop's chance of an A-board, before the quarter's liveliness scales it. */
const BOARD_SHARE = 0.3;
/** Chance a terrace's tables all have parasols. */
const PARASOL_SHARE = 0.75;
/** Chance a forecourt table has four seats rather than two. */
const FOUR_SEATS = 0.35;
/** Tables on a forecourt: 1 to this many, fewer likelier; on a pavement, 1 to PAVEMENT_TABLES. */
const MOST_TABLES = 4;
const PAVEMENT_TABLES = 3;
/** What a forecourt table takes: its table and chairs, by seats, metres. */
const RADIUS_2 = 0.95;
const RADIUS_4 = 1.15;
/** What a pavement table (two chairs in a row beside the wall) takes, as a circle. */
const PAVEMENT_RADIUS = 0.7;
/** Forecourt slots sit on a grid of this pitch, metres; tables sit a little off their slot. */
const PITCH = 2.5;
const JITTER = 0.15;
/** The door's path and steps are this wide each side of the door's middle (see frontage.ts). */
const PATH_HALF_TENEMENT = 1.15;
const PATH_HALF_MIDRISE = 1.45;
/** Clear metres between the path and a table's chairs, and from the wall. */
const PATH_GAP = 0.5;
const WALL_GAP = 0.35;
/** Forecourt tables stay this far back from the pavement's edge: the forecourt's planters stand there. */
const PLANTER_ROW = 1.6;
/** Where the forecourt's bench may stand, back from the pavement, and the room it takes. */
const BENCH_BACK = 2.2;
const BENCH_ROOM = 1.5;
/** Wall to pavement, metres: forecourts shorter than the first have no planters, and tables need the second. */
const BARE_FORECOURT = 2.5;
const LEAST_FORECOURT = 3.6;
/** Only forecourts shorter than this are paved across (see the frontage generator). */
const PAVED_LENGTH = 14;
/** A pavement table's middle stands this far out from the wall. */
const WALL_OUT = 0.5;
/** And at least this far behind the kerb: its chairs and a 0.9 m walkway. */
const LEAST_BEHIND_KERB = 1.35;
/** First table's distance from the door's middle along the wall, and between tables, metres. */
const FIRST_TABLE = 2.4;
const TABLE_PITCH = 2;
/** Room each side of a door for a board beside its path, and what it takes. */
const BOARD_BESIDE = 1.15;
const BOARD_RADIUS = 0.4;
/** A front wall's way to the street may be skewed this much (cos 35°) and still count as facing it. */
const MOST_SKEW = Math.cos((35 * Math.PI) / 180);
/** A street this far above the ground is on a deck. */
const DECK_HEIGHT = 2;

const radius = (seats: number): number => (seats === 4 ? RADIUS_4 : RADIUS_2);

/** Café terraces and boards of every shop in the city. */
export function placeTerraces(world: World): void {
  const { city } = world;
  const lots = polygonCount(city.lots.polygons);
  const fields = new Map<number, ReturnType<typeof roadField>>();
  for (let lot = 0; lot < lots; lot++) {
    shop(world, lot, fields);
  }
}

function shop(world: World, lot: number, fields: Map<number, ReturnType<typeof roadField>>): void {
  const { city } = world;
  if ((city.lots.uses.retail[lot] ?? 0) <= 0) {
    return;
  }
  const fit = fitLot(city, lot);
  if (
    fit === undefined ||
    !fit.input.retail ||
    (fit.archetype !== 'tenement' && fit.archetype !== 'midrise') ||
    fit.input.use === 'office'
  ) {
    return;
  }
  const h = hash3(city.seed ^ 0x7e44a1c3, lot, 0);
  const busy = liveliness(city.seed, fit.x, fit.y);
  const tables = unit(mix(h, 1)) < QUIET_SHARE + (BUSY_SHARE - QUIET_SHARE) * busy;
  const board = unit(mix(h, 2)) < BOARD_SHARE * (0.4 + busy);
  if (!tables && !board) {
    return;
  }
  const front = new Front(world, fit, fields);
  if (!front.onStreet) {
    return;
  }
  const random = new Random(mix(h, 3) % 1_000_000);
  if (front.length >= LEAST_FORECOURT && front.length < PAVED_LENGTH) {
    new Forecourt(front, random).fill(tables, board);
  } else if (front.length < BARE_FORECOURT) {
    new Pavement(front, random).fill(tables, board);
  }
}

/** A shop's front wall and the street it faces. */
class Front {
  readonly world: World;
  readonly fit: FittedLot;
  readonly footprint: Vec2[];
  /** The wall's middle, and its outward normal and along-wall unit vectors, city space. */
  readonly mx: number;
  readonly my: number;
  readonly nx: number;
  readonly ny: number;
  readonly wall: number;
  /** Whether it faces a street it stands up to: ground-level, not a path, not a path too skewed. */
  readonly onStreet: boolean;
  /** Metres from the wall's middle to the back of the pavement (a forecourt, or none when near 0). */
  readonly length: number;
  private readonly edge: number;
  private framed: FittedFrontage | null | undefined;
  private readonly rows: readonly { p: { x: number; y: number }; s: number }[];
  private readonly half: number;
  /** The front street's pavement width behind the kerb. */
  private readonly verge: number;
  private readonly field: ReturnType<typeof roadField> | undefined;

  constructor(world: World, fit: FittedLot, fields: Map<number, ReturnType<typeof roadField>>) {
    const { city } = world;
    this.world = world;
    this.fit = fit;
    const { footprint, front } = fit.input;
    this.footprint = footprint.map(([x, y]): Vec2 => [x + fit.x, y + fit.y]);
    const a = this.footprint[front] ?? [0, 0];
    const b = this.footprint[(front + 1) % this.footprint.length] ?? a;
    this.mx = (a[0] + b[0]) / 2;
    this.my = (a[1] + b[1]) / 2;
    [this.nx, this.ny] = polygon.edgeNormal(this.footprint, front);
    this.wall = Math.hypot(b[0] - a[0], b[1] - a[1]);
    this.edge = city.lots.frontEdge[fit.lot] ?? -1;
    const { network, layout } = cityRoads(city);
    this.rows = layout.streets[this.edge]?.rows ?? [];
    const type = roadType(city.edges.kind[this.edge] ?? 0, city.edges.flags[this.edge] ?? 0);
    this.half = this.edge < 0 ? 0 : types[type].half;
    this.verge = this.edge < 0 ? 0 : verge(type);
    let field = fields.get(this.edge);
    if (field === undefined && this.rows.length > 1) {
      field = roadField(network, layout, this.edge);
      fields.set(this.edge, field);
    }
    this.field = field;
    const near = this.nearest(this.mx, this.my);
    // The street's way to the door must be square enough to the wall, and the ground a street's, not a deck.
    const toward =
      near === undefined
        ? 0
        : ((near.x - this.mx) * this.nx + (near.y - this.my) * this.ny) / (near.d || 1);
    this.length = near === undefined ? Infinity : near.d - this.half - this.verge;
    this.onStreet =
      near !== undefined &&
      toward >= MOST_SKEW &&
      !near.deck &&
      ((city.edges.flags[this.edge] ?? 0) & StreetFlag.path) === 0;
  }

  /** Where the street's centre line is nearest (x, y): that point (city space), how far, the pavement's top there, and whether it's a deck. */
  nearest(
    x: number,
    y: number,
  ): { x: number; y: number; d: number; z: number; deck: boolean } | undefined {
    const { rows, field } = this;
    if (field === undefined || rows.length < 2) {
      return undefined;
    }
    const q = toRoadLab(x, y);
    let best = Infinity;
    let at = rows[0]?.p ?? q;
    for (let i = 1; i < rows.length; i++) {
      const p = rows[i - 1]?.p ?? q;
      const r = rows[i]?.p ?? p;
      const sx = r.x - p.x;
      const sy = r.y - p.y;
      const span = sx * sx + sy * sy;
      const t =
        span > 0 ? Math.min(1, Math.max(0, ((q.x - p.x) * sx + (q.y - p.y) * sy) / span)) : 0;
      const px = p.x + sx * t;
      const py = p.y + sy * t;
      const d = Math.hypot(q.x - px, q.y - py);
      if (d < best) {
        best = d;
        at = { x: px, y: py };
      }
    }
    const c = fromRoadLab(at);
    return {
      x: c.x,
      y: c.y,
      d: best,
      z: field.at(at) + KERB_TOP,
      deck: field.at(at) - field.ground(at) > DECK_HEIGHT,
    };
  }

  /** The room behind the kerb of a point on the street's pavement or forecourt, metres. */
  behindKerb(x: number, y: number): number {
    const near = this.nearest(x, y);
    return near === undefined ? -1 : near.d - this.half;
  }

  /**
   * The top of this shop's forecourt paving under a city point, the surface
   * from the floor to the pavement that its paving is built to; undefined
   * off the forecourt, where the ground is the pavement's.
   */
  forecourtTop(x: number, y: number): number | undefined {
    if (this.framed === undefined) {
      const { city } = this.world;
      this.framed = fitFrontage(city, this.fit, lotFloor(city, this.fit)) ?? null;
    }
    const f = this.framed;
    if (f === null || !hasForecourt(f.input)) {
      return undefined;
    }
    const dx = x - f.x;
    const dy = y - f.y;
    const cos = Math.cos(f.rotation);
    const sin = Math.sin(f.rotation);
    const fx = dx * cos + dy * sin;
    const fy = dy * cos - dx * sin;
    const [left, right] = f.input.room;
    if (fx < -left || fx > right || fy < 0 || fy > f.input.length) {
      return undefined;
    }
    return f.z + forecourtTop(f.input)(fx, fy);
  }

  /** Whether a thing of radius `r` at (x, y) stands only on this shop's ground: off the building, on no other lot, clear of the rest. */
  fits(x: number, y: number, r: number, wall: number, doors = true): boolean {
    const { world } = this;
    const probes: [number, number][] = [
      [x, y],
      [x + r, y],
      [x - r, y],
      [x, y + r],
      [x, y - r],
    ];
    for (const [px, py] of probes) {
      const there = world.lotAt(px, py);
      if ((there !== -1 && there !== this.fit.lot) || world.inPark(px, py)) {
        return false;
      }
    }
    if (polygon.contains(this.footprint, x, y) || edgeDistance(this.footprint, x, y) < wall) {
      return false;
    }
    return world.dry(x, y) && world.clear(x, y, r, doors);
  }

  put(
    kind: StreetThingKind,
    x: number,
    y: number,
    z: number,
    turn: number,
    random: Random,
    size: number,
    takes: number,
  ): void {
    this.world.add(
      { kind, x, y, z, turn, seed: random.seed() * 1000 + random.seed(), size, lot: this.fit.lot },
      takes,
    );
  }
}

/**
 * Tables along a wall that stands up to the pavement: pairs of two-seaters
 * either side of the door, the chairs in a row beside the wall.
 */
class Pavement {
  private readonly front: Front;
  private readonly random: Random;

  constructor(front: Front, random: Random) {
    this.front = front;
    this.random = random;
  }

  /** The city point `along` metres from the door's middle along the wall and `out` metres off it. */
  private at(along: number, out: number): Vec2 {
    const { mx, my, nx, ny } = this.front;
    return [mx + along * -ny + out * nx, my + along * nx + out * ny];
  }

  fill(tables: boolean, board: boolean): void {
    const { front, random } = this;
    const outward = Math.atan2(front.ny, front.nx);
    const reach = front.wall / 2 - 0.9;
    const side0 = random.chance(0.5) ? 1 : -1;
    if (tables) {
      const wanted = 1 + Math.floor(random.range(0, 1) ** 1.5 * PAVEMENT_TABLES);
      const parasols = random.chance(PARASOL_SHARE);
      let placed = 0;
      for (let k = 0; placed < wanted && FIRST_TABLE + k * TABLE_PITCH <= reach; k++) {
        for (const side of [side0, -side0]) {
          if (placed >= wanted || random.chance(0.2)) {
            continue;
          }
          const [x, y] = this.at(side * (FIRST_TABLE + k * TABLE_PITCH), WALL_OUT);
          const near = front.nearest(x, y);
          if (
            near === undefined ||
            near.deck ||
            front.behindKerb(x, y) < LEAST_BEHIND_KERB ||
            !front.fits(x, y, PAVEMENT_RADIUS, WALL_OUT - 0.1)
          ) {
            continue;
          }
          const turn = outward + random.range(-0.12, 0.12);
          const z = front.forecourtTop(x, y) ?? near.z;
          front.put('cafeTable', x, y, z, turn, random, 2, PAVEMENT_RADIUS);
          if (parasols) {
            front.put('parasol', x, y, z, turn, random, 2, 0);
          }
          placed++;
        }
      }
    }
    if (board) {
      const side = random.chance(0.5) ? 1 : -1;
      const [x, y] = this.at(side * BOARD_BESIDE, 0.45);
      const near = front.nearest(x, y);
      if (
        near !== undefined &&
        !near.deck &&
        front.behindKerb(x, y) >= LEAST_BEHIND_KERB - 0.1 &&
        front.fits(x, y, BOARD_RADIUS, 0.3, false)
      ) {
        front.put(
          'aBoard',
          x,
          y,
          front.forecourtTop(x, y) ?? near.z,
          outward + random.range(-0.3, 0.3),
          random,
          0,
          BOARD_RADIUS,
        );
      }
    }
  }
}

/** One shop's paved forecourt, in the frame at its door. */
class Forecourt {
  private readonly cos: number;
  private readonly sin: number;
  private readonly front: Front;
  private readonly random: Random;
  private readonly framed: FittedFrontage | undefined;
  private readonly length: number;
  private readonly room: readonly [number, number];
  private readonly pathHalf: number;
  private readonly outward: number;

  constructor(front: Front, random: Random) {
    this.front = front;
    this.random = random;
    const { world, fit } = front;
    const { city } = world;
    // The floor the building stands at, as the tile builder works it out.
    this.framed = fitFrontage(city, fit, lotFloor(city, fit));
    this.cos = Math.cos(this.framed?.rotation ?? 0);
    this.sin = Math.sin(this.framed?.rotation ?? 0);
    this.length = this.framed?.input.length ?? 0;
    this.room = this.framed?.input.room ?? [0, 0];
    this.pathHalf = fit.archetype === 'midrise' ? PATH_HALF_MIDRISE : PATH_HALF_TENEMENT;
    this.outward = (this.framed?.rotation ?? 0) + Math.PI / 2;
  }

  /** The city point of frame point (fx, fy): +x along the front, +y out toward the street. */
  private at(fx: number, fy: number): Vec2 {
    const f = this.framed;
    return [
      (f?.x ?? 0) + fx * this.cos - fy * this.sin,
      (f?.y ?? 0) + fx * this.sin + fy * this.cos,
    ];
  }

  /** The top of the paving at a city point of the forecourt, so what stands on it sits on it. */
  private top(x: number, y: number): number {
    return this.front.forecourtTop(x, y) ?? this.framed?.z ?? 0;
  }

  fill(tables: boolean, board: boolean): void {
    if (this.framed === undefined || this.length < LEAST_FORECOURT) {
      return;
    }
    if (tables) {
      this.tables();
    }
    if (board) {
      this.board();
    }
  }

  private tables(): void {
    const { random, front, length, pathHalf } = this;
    const [left, right] = this.room;
    // Slots on a grid in the strip between wall and planters, both sides of the path, best near the door.
    const slots: { x: number; y: number; rank: number }[] = [];
    const bias = random.range(-1.5, 1.5);
    const yMax = length - PLANTER_ROW - RADIUS_2;
    for (const side of [-1, 1]) {
      const room = side < 0 ? left : right;
      for (let x = pathHalf + PATH_GAP + RADIUS_2; x < room - 0.9; x += PITCH) {
        for (let y = WALL_GAP + RADIUS_2; y <= yMax; y += PITCH) {
          slots.push({ x: x * side, y, rank: x + y * 0.4 + side * bias + random.range(0, 1.5) });
        }
      }
    }
    slots.sort((a, b) => a.rank - b.rank);
    // The forecourt's bench may stand at either spot, up to the pavement's edge.
    const benches = [-left * 0.6, right * 0.6];
    const wanted =
      1 + Math.min(MOST_TABLES - 1, Math.floor(random.range(0, 1) ** 1.6 * MOST_TABLES));
    const parasols = random.chance(PARASOL_SHARE);
    let placed = 0;
    for (const slot of slots) {
      if (placed >= wanted) {
        break;
      }
      if (
        benches.some((b) => Math.hypot(slot.x - b, slot.y - (length - BENCH_BACK)) < BENCH_ROOM)
      ) {
        continue;
      }
      const seats = random.chance(FOUR_SEATS) ? 4 : 2;
      const r = radius(seats);
      const [x, y] = this.at(
        slot.x + random.range(-JITTER, JITTER),
        slot.y + random.range(-JITTER, JITTER),
      );
      if (!front.fits(x, y, r, r + WALL_GAP)) {
        continue;
      }
      const turn = this.outward + random.range(-0.4, 0.4);
      const z = this.top(x, y);
      front.put('cafeTable', x, y, z, turn, random, seats, r);
      if (parasols) {
        front.put('parasol', x, y, z, turn, random, seats, 0);
      }
      placed++;
    }
  }

  /** An A-board beside the door's path, a little out from the steps. */
  private board(): void {
    const { random, front, pathHalf } = this;
    const [left, right] = this.room;
    const side = random.chance(0.5) ? -1 : 1;
    const fx = side * (pathHalf + 0.6);
    if (Math.abs(fx) > (side < 0 ? left : right) - 0.4) {
      return;
    }
    const [x, y] = this.at(fx, 1.6 + random.range(0, 0.5));
    if (front.fits(x, y, BOARD_RADIUS, BOARD_RADIUS + 0.6)) {
      front.put(
        'aBoard',
        x,
        y,
        this.top(x, y),
        this.outward + random.range(-0.3, 0.3),
        random,
        0,
        BOARD_RADIUS,
      );
    }
  }
}
