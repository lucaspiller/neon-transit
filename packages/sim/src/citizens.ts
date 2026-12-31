import type { City, RngState } from '@neon-transit/core';
import { nextFloat } from '@neon-transit/core';
import {
  CAN_DRIVE_DENSE,
  CAN_DRIVE_DENSE_ABOVE,
  CAN_DRIVE_SPARSE,
  CAN_DRIVE_SPARSE_BELOW,
  EARLY_SHIFT_SHARE,
  EMPLOYED_SHARE,
  SCHOOL_DISTANCE_SCALE,
  WORK_DISTANCE_SCALE,
} from './tuning.ts';
import type { ZoneUse, Zones } from './zones.ts';
import { pickLot } from './zones.ts';
import { exp } from './exp.ts';

/** What a citizen is doing. Stored in Citizens.phase. */
export const Phase = {
  /** At a lot (home, work, a shop); wakes to start the next trip. */
  at: 0,
  /** Walking from the door to the origin zone's street node; wakes there. */
  doorOut: 1,
  /** Walking along streets. */
  walk: 2,
  /** Driving along streets. */
  drive: 3,
  /** Walking from the destination zone's street node (or a lot in the same zone) to the door; wakes there. */
  doorIn: 4,
  /** Waiting at `stop` for a bus of `line`; wakes to give up. */
  wait: 5,
  /** On bus `bus`, getting off at `alight`. */
  ride: 6,
} as const;

/** Why someone is somewhere. Stored in Citizens.activity and Citizens.purpose. */
export const Activity = {
  home: 0,
  work: 1,
  dailyGoods: 2,
  bigShop: 3,
  nightOut: 4,
} as const;
export type Activity = (typeof Activity)[keyof typeof Activity];

/** Kinds of job. Stored in Citizens.job. */
export const Job = { none: 0, office: 1, industry: 2, school: 3 } as const;
export type Job = (typeof Job)[keyof typeof Job];

/** Journey shapes. Stored in Citizens.mode. */
export const Mode = { walk: 0, drive: 1, bus: 2 } as const;

/** Bits in Citizens.flags. */
export const CitizenFlag = {
  /** Has waited at the signal at the end of the current segment. */
  signalServed: 1,
  /** Gave up in a jam this trip; the trip ended off the map. */
  gaveUp: 2,
  /** This trip stays in one zone: a single walk door to door. */
  direct: 4,
  /** Gave up in a jam with no kerb space at hand: pulls over at the next free one. */
  ditching: 8,
  /** Walking to `stop` to catch a bus, not to the destination. */
  toStop: 16,
  /** Walking: stopped at the kerb of `crossing`, not on it yet. */
  atKerb: 32,
  /** Walking: the door leg runs from the pavement in front of the lot, not from a node. */
  frontDoor: 64,
  /** Driving, on foot so far: walking the pavement in front of the lot to the car at its end. */
  toCar: 128,
  /** The door leg runs between the lot and a car in a kerb space (`space`), not a node. */
  byCar: 256,
  /** Driving, nowhere free left to park: pulls off at the kerb of the next street, into a driveway, and the car is gone. */
  anyKerb: 512,
  /** Setting off in a car out of the lot's driveway (not a parking space): one car at a time at it, from getting in till out in the lane. */
  driveway: 1024,
  /** Walking, off a bus at a stop: still on board (of `bus`) till `wake`, when they step out of the door. */
  alighting: 2048,
  /** Has boarded a bus this trip: a change to another line isn't another bus trip. */
  rode: 4096,
} as const;

/**
 * Citizen state, one typed array per field, indexed by citizen. Listed here
 * once so allocation, copying, saving and hashing can't miss a field.
 */
export const CITIZEN_FIELDS = {
  /** Lots: where they live and work (-1 for no job). */
  home: Int32Array,
  work: Int32Array,
  /** A Job. */
  job: Uint8Array,
  /** Industry only: 0 early shift, 1 late shift. */
  shift: Uint8Array,
  /** A Phase. */
  phase: Uint8Array,
  /** The lot they're at, or left from on the current trip. */
  lot: Int32Array,
  /** The activity at `lot`. */
  activity: Uint8Array,
  /** The lot of the next or current trip, and the activity there. */
  dest: Int32Array,
  purpose: Uint8Array,
  /** Where to go after an errand. */
  after: Int32Array,
  /** Tick of the next scheduled event: a departure or the end of a door leg. */
  wake: Int32Array,
  /** Tick the current door leg began, for drawing. */
  legStart: Int32Array,
  /** Last day (from 0) each optional part of the day was decided. */
  workDay: Int32Array,
  errandDay: Int32Array,
  nightDay: Int32Array,
  lunchDay: Int32Array,
  /** A Mode for the current trip. */
  mode: Uint8Array,
  /** CitizenFlag bits. */
  flags: Uint16Array,
  /** Street node they stand at when not on a segment. */
  node: Int32Array,
  /** Directed edge they're on, or -1. */
  edge: Int32Array,
  /**
   * Metres along it. Driving, metres into its lane (see lanes.ts): negative
   * while still on the connector through the junction from `from`.
   */
  along: Float64Array,
  /** Driving: the tick they came onto `edge` (or pulled out into its lane), for the router's drive times. */
  edgeTick: Int32Array,
  /** Driving: the directed edge they came off onto `edge`, or -1 from the kerb. */
  from: Int32Array,
  /** Driving: metres a second. */
  speed: Float32Array,
  /**
   * Driving: the lane they're in on `edge` by rank (0 the inside one; -1 not
   * picked yet), the lane they're moving over to (the same when not), and
   * how far over they are, 0 to 1 (see traffic.ts).
   */
  lane: Int8Array,
  laneTo: Int8Array,
  laneShift: Float32Array,
  /** Driving: the lane they left `from` by, by rank. */
  fromLane: Int8Array,
  /** Ticks waited to get onto a full segment. */
  wait: Int32Array,
  /** Driving: ticks left at a signal. Walking: ticks left looking at the kerb before crossing. */
  hold: Int32Array,
  /** Walking: their hold on the crossing they stand at or walk over (see crossings.ts), 0 for none. */
  crossing: Int32Array,
  /** Walking: the pavement they keep to on `edge`, +1 right of travel, -1 left. */
  side: Int8Array,
  /** Tick the current trip began. */
  tripStart: Int32Array,
  /** Bus trips: the stop id walked to or waited at, the line id waited for, the stop id to get off at, the bus id ridden. */
  stop: Int32Array,
  line: Int32Array,
  alight: Int32Array,
  bus: Int32Array,
  /**
   * Driving: the kerb parking space (see parking.ts) they walk to the car in,
   * sit in it at, or are pulling in to, plus one; 0 for none.
   */
  space: Int32Array,
  /** Driving: metres into the lane they pull in to the kerb at (a space, or a driveway with `space` 0); 0 for not. */
  goal: Float32Array,
  /** Driving: how far over to the kerb they are, 0 in the lane to 1 pulled in. */
  park: Float32Array,
  /**
   * Driving, no space found by the destination: the directed edge with the
   * nearest free one they drive to instead, plus one; 0 for none.
   */
  aim: Int32Array,
  /** Driving: the directed edge they last looked along for a kerb space to pull in to, plus one; 0 for none. */
  looked: Int32Array,
  /** Driving: which car they're in, its look (model and colour; see SimOutput.agentLook). */
  car: Int32Array,
  /** Driving out of a lot's driveway, from getting in till out in the lane: which (see Parking), plus one; 0 for none. */
  driveway: Int32Array,
  /** 1 if they can drive; 0 and they walk or take transit (see drives()). Set when the city is made. */
  drives: Uint8Array,
} as const;

type FieldName = keyof typeof CITIZEN_FIELDS;
export type CitizenArrays = {
  -readonly [K in FieldName]: InstanceType<(typeof CITIZEN_FIELDS)[K]>;
};
export interface Citizens extends CitizenArrays {
  readonly count: number;
}
export const CITIZEN_FIELD_NAMES = Object.keys(CITIZEN_FIELDS) as FieldName[];

export function allocateCitizens(count: number): Citizens {
  const arrays = {} as Record<FieldName, unknown>;
  for (const name of CITIZEN_FIELD_NAMES) {
    arrays[name] = new CITIZEN_FIELDS[name](count);
  }
  return { count, ...(arrays as CitizenArrays) };
}

export function copyCitizens(source: Citizens): Citizens {
  const arrays = {} as Record<FieldName, unknown>;
  for (const name of CITIZEN_FIELD_NAMES) {
    arrays[name] = source[name].slice(0, source.count);
  }
  return { count: source.count, ...(arrays as CitizenArrays) };
}

/**
 * Creates the population: homes in proportion to each lot's homes, and
 * jobs picked once by a gravity model, so most people work near home and
 * some commute across town. Everyone starts at home.
 */
export function populate(
  city: City,
  zones: Zones,
  rng: RngState,
  population: number,
  driveShare?: number,
): Citizens {
  const citizens = allocateCitizens(population);
  const homes = city.lots.uses.homes;
  let total = 0;
  for (const h of homes) {
    total += h;
  }
  if (total <= 0 || population <= 0) {
    return allocateCitizens(0);
  }
  // Systematic sampling: evenly spaced picks along the running total of homes.
  const step = total / population;
  let mark = nextFloat(rng) * step;
  let running = 0;
  let lot = 0;
  for (let c = 0; c < population; c++) {
    while (lot < homes.length - 1 && running + (homes[lot] ?? 0) <= mark) {
      running += homes[lot] ?? 0;
      lot++;
    }
    citizens.home[c] = lot;
    mark += step;
  }

  const kinds: { job: Job; use: ZoneUse; scale: number }[] = [
    { job: Job.office, use: zones.uses.office, scale: WORK_DISTANCE_SCALE },
    { job: Job.industry, use: zones.uses.industry, scale: WORK_DISTANCE_SCALE },
    { job: Job.school, use: zones.uses.school, scale: SCHOOL_DISTANCE_SCALE },
  ];
  const kindTotals = kinds.map(({ use }) => use.total.reduce((sum, v) => sum + v, 0));
  const kindSum = kindTotals.reduce((sum, v) => sum + v, 0);
  // Per (home zone, job kind): running gravity weights over destination zones.
  const gravity = new Map<number, Float64Array>();
  const weights = (homeZone: number, kind: number): Float64Array => {
    const key = homeZone * kinds.length + kind;
    let cumulative = gravity.get(key);
    if (cumulative === undefined) {
      const { use, scale } = kinds[kind] ?? { use: zones.uses.office, scale: 1 };
      const from = zones.centre(homeZone);
      cumulative = new Float64Array(zones.count);
      let sum = 0;
      for (let z = 0; z < zones.count; z++) {
        const to = zones.centre(z);
        const d = Math.hypot(to.x - from.x, to.y - from.y);
        sum += (use.total[z] ?? 0) * exp(-d / scale);
        cumulative[z] = sum;
      }
      gravity.set(key, cumulative);
    }
    return cumulative;
  };

  for (let c = 0; c < population; c++) {
    const home = citizens.home[c] ?? 0;
    citizens.lot[c] = home;
    citizens.activity[c] = Activity.home;
    citizens.dest[c] = home;
    citizens.after[c] = home;
    citizens.edge[c] = -1;
    citizens.from[c] = -1;
    citizens.work[c] = -1;
    citizens.workDay[c] = -1;
    citizens.errandDay[c] = -1;
    citizens.nightDay[c] = -1;
    citizens.lunchDay[c] = -1;
    citizens.drives[c] = drives(city, home, c, driveShare) ? 1 : 0;
    if (kindSum <= 0 || nextFloat(rng) >= EMPLOYED_SHARE) {
      continue;
    }
    let pick = nextFloat(rng) * kindSum;
    let kind = 0;
    while (kind < kinds.length - 1 && pick >= (kindTotals[kind] ?? 0)) {
      pick -= kindTotals[kind] ?? 0;
      kind++;
    }
    const cumulative = weights(zones.lotZone[home] ?? 0, kind);
    const zone = searchCumulative(cumulative, nextFloat(rng));
    const use = kinds[kind]?.use;
    const workLot = zone < 0 || use === undefined ? -1 : pickLot(use, zone, nextFloat(rng));
    if (workLot < 0) {
      continue;
    }
    citizens.work[c] = workLot;
    citizens.job[c] = kinds[kind]?.job ?? Job.none;
    citizens.shift[c] = nextFloat(rng) < EARLY_SHIFT_SHARE ? 0 : 1;
  }
  return citizens;
}

/**
 * Share of people living at a lot of this density (0 village to 1 old core)
 * who can drive: CAN_DRIVE_SPARSE out in the suburbs down to CAN_DRIVE_DENSE
 * in the core.
 */
export function driveShareAt(density: number): number {
  const t = Math.min(
    Math.max(
      (density - CAN_DRIVE_SPARSE_BELOW) / (CAN_DRIVE_DENSE_ABOVE - CAN_DRIVE_SPARSE_BELOW),
      0,
    ),
    1,
  );
  return CAN_DRIVE_SPARSE + (CAN_DRIVE_DENSE - CAN_DRIVE_SPARSE) * t;
}

/**
 * Whether citizen c, living at lot `home`, can drive: a draw from the city
 * seed and the citizen alone (not the simulation's random stream), so a save
 * from before the flag gets the same answer when it loads. `share` overrides
 * the share by home density (driveShareAt) with one for everyone.
 */
export function drives(city: City, home: number, c: number, share?: number): boolean {
  const p = share ?? driveShareAt(city.lots.density[home] ?? 0);
  let h = Math.imul(city.seed ^ 0x5bd1e995, 0x9e3779b1) ^ Math.imul(c + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 0x1_0000_0000 < p;
}

/** Index of the first entry above u × the last entry; -1 when the total is 0. */
export function searchCumulative(cumulative: Float64Array, u: number): number {
  const n = cumulative.length;
  const totalWeight = cumulative[n - 1] ?? 0;
  if (n === 0 || totalWeight <= 0) {
    return -1;
  }
  const target = u * totalWeight;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((cumulative[mid] ?? 0) > target) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}
