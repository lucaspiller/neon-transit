/**
 * Every number that shapes how people and traffic behave, in one place so
 * balance work touches one file. Times are real seconds unless the name
 * says hours (game hours: 112.5 real seconds each).
 */
import type { StreetKind } from '@neon-transit/core';

/** Citizens in a fresh simulation. The plan's budget is 15,000 to 25,000. */
export const DEFAULT_POPULATION = 20_000;

// --- Moving ---

/**
 * Everything that moves goes this many times believable real speed, so a
 * trip takes about a game hour in a 45-minute day. Walkers too, so the
 * choice between walking and driving stays believable.
 */
export const MOVEMENT_SPEED = 1.5;
/** Walking speed on the flat, m/s. Slopes go through Tobler's hiking function. */
export const WALK_SPEED = 1.4 * MOVEMENT_SPEED;
/** Slowest walking speed on stairs, m/s: stairs are slow but never a wall. */
export const STAIRS_MIN_SPEED = 0.6 * MOVEMENT_SPEED;
/** Straight-line distance to door times this is the walked distance. */
export const DOOR_DETOUR = 1.3;

/** Free-flow car speed by street kind, m/s (believable speed × MOVEMENT_SPEED). */
export const CAR_SPEED: Readonly<Record<StreetKind, number>> = {
  0: 4.5 * MOVEMENT_SPEED,
  1: 8.3 * MOVEMENT_SPEED,
  2: 11.1 * MOVEMENT_SPEED,
  3: 12.5 * MOVEMENT_SPEED,
  4: 15.3 * MOVEMENT_SPEED,
};
/** Lanes in each direction by street kind. */
export const LANES: Readonly<Record<StreetKind, number>> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 2 };
/** Metres of lane one queued car takes. Segment capacity = length × lanes / this. */
export const JAM_SPACING = 7.5;
/**
 * At capacity a segment still moves at this share of its free-flow speed.
 * Flow out of a full segment is lanes × speed / JAM_SPACING, so this sets
 * how fast a queue clears: 0.35 gives about 0.6 cars a second per lane.
 */
export const JAMMED_SPEED_SHARE = 0.35;
/** Fixed wait at a signalled junction, for every vehicle entering it (signals cycle faster too). */
export const SIGNAL_DELAY = 5 / MOVEMENT_SPEED;
/**
 * A car held at the end of a segment because the next one is full squeezes
 * on after this long anyway (MATSim's "stuck time"). Without it, rings of
 * full segments round a block lock each other for good.
 */
export const STUCK_PUSH = 10;
/**
 * A driver held this long in a row (squeezing on doesn't reset it, a clean
 * move does) abandons the car and finishes the trip off the map.
 */
export const GIVE_UP_WAIT = 120;

// --- Parking ---

/** Metres of kerb per parked car. */
export const KERB_PER_CAR = 6;
/** Kerb left clear at each end of a segment, for the junction. */
export const KERB_JUNCTION_CLEAR = 8;
/** Share of the kerb (both sides) that's parking, by street kind. Arterials have none. */
export const KERB_SHARE: Readonly<Record<StreetKind, number>> = {
  0: 0.25,
  1: 0.8,
  2: 0.6,
  3: 0.5,
  4: 0,
};
/** Kerb share falls by up to this at lot density 1, so the old core has least. */
export const KERB_DENSITY_CUT = 0.75;
/** Share of kerb spaces holding a car when a simulation starts. */
export const INITIAL_PARKED_SHARE = 0.6;
/** Parking penalty in seconds: 0 below this occupancy... */
export const PARKING_FREE_BELOW = 0.6;
/** ...rising to this when the zone's kerbs are full or it has none. */
export const PARKING_FULL_PENALTY = 420;

// --- Choosing ---

/** Generalised cost weights: a second walking feels this many seconds long. */
export const WALK_WEIGHT = 1.25;
/** Fixed cost of a car trip in seconds: getting to it, the hassle, the fuel. Walking wins below about 450 m. */
export const CAR_FIXED_COST = 360;
/** Logit spread in seconds: how far apart two costs must be before the choice is near certain. */
export const CHOICE_SPREAD = 60;

// --- Places and routes ---

/** Side of a route zone in metres. */
export const ZONE_SIZE = 150;
/** The route table is rebuilt every this many game hours, for traffic and parking. */
export const ROUTE_REFRESH_HOURS = 1;
/** Work is picked by gravity: weight falls by e every this many metres. */
export const WORK_DISTANCE_SCALE = 900;
export const SCHOOL_DISTANCE_SCALE = 500;
/** Big shops and nights out: weight falls by e every this many seconds of travel. */
export const ERRAND_COST_SCALE = 240;
/** Daily goods: one of this many nearest shops. */
export const NEAREST_SHOPS = 3;

// --- The day ---

/** Share of citizens with a job or a school place. */
export const EMPLOYED_SHARE = 0.72;
/** Industry workers on the early shift; the rest work late. */
export const EARLY_SHIFT_SHARE = 0.6;
/** A window of the day in game hours; past 24 runs into the next day. */
export interface Window {
  readonly from: number;
  readonly to: number;
}
export const RHYTHM = {
  officeIn: { from: 6.5, to: 9.5 },
  officeOut: { from: 16, to: 19 },
  earlyShiftIn: { from: 5, to: 6.5 },
  earlyShiftOut: { from: 14, to: 15 },
  lateShiftIn: { from: 13, to: 14 },
  lateShiftOut: { from: 22, to: 23 },
  schoolIn: { from: 7, to: 8.5 },
  schoolOut: { from: 14.5, to: 16 },
  lunch: { from: 11.75, to: 13.5 },
  errands: { from: 9, to: 18 },
  eveningErrands: { from: 17.5, to: 19.5 },
  nightOut: { from: 19.5, to: 23 },
  lastHome: { from: 22.5, to: 26.5 },
} as const satisfies Record<string, Window>;
/** Leaving for work or school this many hours after the window closes still counts as late, not skipped. */
export const LATE_ALLOWANCE_HOURS = 2;
/** Chances, per day, of the optional trips. */
export const LUNCH_CHANCE = 0.25;
export const AFTER_WORK_ERRAND_CHANCE = 0.2;
export const ERRAND_CHANCE_WORKER = 0.15;
export const ERRAND_CHANCE_IDLE = 0.8;
export const NIGHT_OUT_CHANCE = 0.25;
/** Of errands, this share are a big shop; the rest are daily goods. */
export const BIG_SHOP_SHARE = 0.3;
/** Shortest stays, game hours. */
export const MIN_STAY_HOURS = {
  home: 0.5,
  work: 3,
  dailyGoods: 0.25,
  bigShop: 0.5,
  nightOut: 1.5,
} as const;
/** Demand overlay: trip counts halve every this many game hours. */
export const DEMAND_HALF_LIFE_HOURS = 1;
