import { Random } from '@neon-transit/assets';
import { cityRoads, fromRoadLab, ROAD_TYPE, StreetFlag, StreetKind } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import type { Station } from '@neon-transit/roadlab/math.ts';
import { types } from '@neon-transit/roadlab/network.ts';
import { liveliness, mix } from './noise.ts';
import type { StreetThingKind } from './types.ts';
import { KERB_TOP } from './types.ts';
import type { World } from './world.ts';

/**
 * Furniture along the pavements: bins, bollards, benches, planters, tubs,
 * advertising columns and bike racks. Each street is walked side by side from
 * one end to the other; at each stop (spaced further apart in quiet quarters
 * and on small streets, closer in busy quarters and on avenues) the street
 * rolls for what, if anything, goes there. Avenues and boulevards get the
 * seating and planting; lanes and streets mostly bins. Benches gather by
 * parks and squares, bollards and a bin sit by the corners at a street's
 * ends. Everything keeps off lamps, crossings, doors' paths, trees, parks
 * and water, and each stands where the ground is free of what's placed.
 */

/** Keep this far from a street's own ends, where the junction's corners are. */
const END_GAP = 2.5;
/** A street whose pavement is this far over the ground is on a deck: left bare. */
const DECK_HEIGHT = 2;
/** Parks and squares draw benches within this many metres of their edge. */
const PARK_EDGE = 9;

interface Item {
  readonly kind: StreetThingKind;
  /** Weight of its being picked. */
  readonly weight: number;
}

/**
 * What a stop on a street of each kind may hold: the usual weights; and the
 * mean metres between stops (before the quarter's liveliness shortens or
 * lengthens it).
 */
const RULES: Readonly<
  Record<StreetKind, { readonly gap: number; readonly items: readonly Item[] }>
> = {
  [StreetKind.lane]: {
    gap: 55,
    items: [
      { kind: 'bin', weight: 3 },
      { kind: 'tub', weight: 1 },
    ],
  },
  [StreetKind.street]: {
    gap: 32,
    items: [
      { kind: 'bin', weight: 3 },
      { kind: 'tub', weight: 2 },
      { kind: 'planter', weight: 1 },
      { kind: 'bikeRack', weight: 1.5 },
      { kind: 'bench', weight: 0.6 },
    ],
  },
  [StreetKind.avenue]: {
    gap: 18,
    items: [
      { kind: 'bin', weight: 2 },
      { kind: 'bench', weight: 3 },
      { kind: 'planter', weight: 3 },
      { kind: 'tub', weight: 2 },
      { kind: 'column', weight: 0.8 },
      { kind: 'bikeRack', weight: 2 },
    ],
  },
  [StreetKind.boulevard]: {
    gap: 15,
    items: [
      { kind: 'bin', weight: 2 },
      { kind: 'bench', weight: 3 },
      { kind: 'planter', weight: 2.5 },
      { kind: 'tub', weight: 2 },
      { kind: 'column', weight: 1 },
      { kind: 'bikeRack', weight: 2 },
    ],
  },
  [StreetKind.sixLane]: {
    gap: 20,
    items: [
      { kind: 'bin', weight: 2 },
      { kind: 'bench', weight: 2 },
      { kind: 'planter', weight: 3 },
      { kind: 'tub', weight: 2 },
      { kind: 'column', weight: 0.8 },
      { kind: 'bikeRack', weight: 1.5 },
    ],
  },
};

/**
 * Where each kind stands across the pavement, metres behind the kerb, and the
 * ground it takes (a radius; a planter's or a rack's is its half length).
 */
const ACROSS: Readonly<Record<StreetThingKind, number>> = {
  cafeTable: 0,
  parasol: 0,
  aBoard: 0,
  planter: 1.4,
  tub: 1.35,
  bin: 0.55,
  bollard: 0.35,
  column: 1.3,
  bench: 1.4,
  bikeRack: 1.35,
};
const RADIUS: Readonly<Record<StreetThingKind, number>> = {
  cafeTable: 1,
  parasol: 0,
  aBoard: 0.4,
  planter: 0.6,
  tub: 0.45,
  bin: 0.3,
  bollard: 0.15,
  column: 0.5,
  bench: 0.9,
  bikeRack: 0.9,
};
/** Planters' lengths, and bike racks' stands, to choose from. */
const PLANTER_LENGTHS = [1.2, 1.8, 2.4] as const;
const RACK_STANDS = [3, 4, 5, 6] as const;

/** Stops a street's rolls pass up in the quietest quarters: the share it keeps at a liveliness of 0. */
const QUIET_KEEP = 0.25;
/** Chance a street end's corner gets bollards, and its own bin. */
const BOLLARDS = 0.03;
const CORNER_BIN = 0.2;

/** Furniture along every street. */
export function placePavements(world: World): void {
  const { city } = world;
  const { network, layout } = cityRoads(city);
  const { edges } = city;
  for (let e = 0; e < edges.from.length; e++) {
    const rows = layout.streets[e]?.rows ?? [];
    const first = rows[0];
    const last = rows.at(-1);
    if (
      ((edges.flags[e] ?? 0) & StreetFlag.path) !== 0 ||
      first === undefined ||
      last === undefined ||
      last.s - first.s < 2 * END_GAP + 4
    ) {
      continue;
    }
    const kind = (edges.kind[e] ?? 0) as StreetKind;
    const field = roadField(network, layout, e);
    const half = types[ROAD_TYPE[kind]].half;
    for (const side of [1, -1]) {
      new Walk(world, e, kind, rows, half, side, (p) => ({
        z: field.at(p) + KERB_TOP,
        deck: field.at(p) - field.ground(p) > DECK_HEIGHT,
      })).run(first.s, last.s);
    }
  }
}

/** A street's one side, walked from the start. */
class Walk {
  private readonly world: World;
  private readonly e: number;
  private readonly kind: StreetKind;
  private readonly rows: readonly Station[];
  private readonly half: number;
  private readonly side: number;
  private readonly height: (p: Station['p']) => { z: number; deck: boolean };
  private readonly random: Random;
  private cursor = 1;

  constructor(
    world: World,
    e: number,
    kind: StreetKind,
    rows: readonly Station[],
    half: number,
    side: number,
    height: (p: Station['p']) => { z: number; deck: boolean },
  ) {
    this.world = world;
    this.e = e;
    this.kind = kind;
    this.rows = rows;
    this.half = half;
    this.side = side;
    this.height = height;
    this.random = new Random(
      mix(world.city.seed ^ 0x51a7e11f, e * 2 + (side > 0 ? 1 : 0)) % 1_000_000,
    );
  }

  /** The station `s` metres along the street: its point (city space), its way along, and its left. */
  private station(s: number): { x: number; y: number; dx: number; dy: number; p: Station['p'] } {
    const { rows } = this;
    while (this.cursor < rows.length - 1 && (rows[this.cursor]?.s ?? 0) < s) {
      this.cursor++;
    }
    const a = rows[this.cursor - 1] ?? rows[0];
    const b = rows[this.cursor] ?? a;
    if (a === undefined || b === undefined) {
      return { x: 0, y: 0, dx: 1, dy: 0, p: { x: 0, y: 0 } };
    }
    const u = b.s === a.s ? 0 : Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)));
    const p = { x: a.p.x + (b.p.x - a.p.x) * u, y: a.p.y + (b.p.y - a.p.y) * u };
    const c = fromRoadLab(p);
    // Road Lab's y runs south: city space flips it.
    return { x: c.x, y: c.y, dx: a.dir.x, dy: -a.dir.y, p };
  }

  run(from: number, to: number): void {
    const { world, random, kind } = this;
    const rule = RULES[kind];
    const total = rule.items.reduce((sum, item) => sum + item.weight, 0);
    this.ends(from, to);
    let s = from + END_GAP + random.range(0, rule.gap / 2);
    while (s < to - END_GAP) {
      this.cursor = 1;
      const here = this.station(s);
      const busy = liveliness(world.city.seed, here.x, here.y);
      const park = world.parkDistance(here.x, here.y, PARK_EDGE) < PARK_EDGE;
      const keep = QUIET_KEEP + (1 - QUIET_KEEP) * busy;
      // Closer stops in busy quarters, and by parks.
      const step = (rule.gap * random.range(0.6, 1.5)) / (0.45 + busy) / (park ? 1.8 : 1);
      if (random.chance(keep)) {
        let pick = random.range(0, total);
        let chosen: StreetThingKind = 'bin';
        for (const item of rule.items) {
          // A bench by a park is more welcome than anywhere else.
          pick -= item.weight * (park && item.kind === 'bench' ? 3 : 1);
          if (pick < 0) {
            chosen = item.kind;
            break;
          }
        }
        this.place(chosen, s);
      }
      s += step;
    }
  }

  /** Bollards and a bin by the corner at each end of a street that meets a junction. */
  private ends(from: number, to: number): void {
    const { random } = this;
    for (const end of [from, to]) {
      const dir = end === from ? 1 : -1;
      if (random.chance(BOLLARDS)) {
        const n = random.int(2, 3);
        for (let k = 0; k < n; k++) {
          this.place('bollard', end + dir * (1 + k * 1.2));
        }
      }
      if (random.chance(CORNER_BIN)) {
        this.place('bin', end + dir * 3.8);
      }
    }
  }

  /** Puts a thing at distance `s` along the street if the ground is clear and it fits. */
  private place(kind: StreetThingKind, s: number): void {
    const { world, rows, random } = this;
    const size =
      kind === 'planter'
        ? random.pick(PLANTER_LENGTHS)
        : kind === 'bikeRack'
          ? random.pick(RACK_STANDS)
          : 0;
    // A planter's or a rack's ground is round its middle, half its length out.
    const r = kind === 'planter' ? size / 2 : kind === 'bikeRack' ? size * 0.3 : RADIUS[kind];
    if (s < (rows[0]?.s ?? 0) || s > (rows.at(-1)?.s ?? 0) || world.atCrossing(this.e, s, r)) {
      return;
    }
    this.cursor = 1;
    const here = this.station(s);
    const out = this.half + ACROSS[kind];
    // The pavement is to the street's left (-dy, dx) on side 1, its right on side -1.
    const x = here.x - here.dy * out * this.side;
    const y = here.y + here.dx * out * this.side;
    const { z, deck } = this.height(here.p);
    if (deck || !world.dry(x, y) || world.lotAt(x, y) !== -1 || world.inPark(x, y)) {
      return;
    }
    if (!world.clear(x, y, r)) {
      return;
    }
    // Seating and columns face the street; long things lie along it.
    const along = Math.atan2(here.dy, here.dx);
    const toStreet = Math.atan2(-this.side * here.dx, this.side * here.dy);
    const turn =
      kind === 'bench' || kind === 'column'
        ? toStreet
        : kind === 'planter' || kind === 'bikeRack'
          ? along
          : random.range(0, Math.PI * 2);
    world.add(
      { kind, x, y, z, turn, seed: random.seed() * 1000 + random.seed(), size, lot: -1 },
      r,
    );
  }
}
