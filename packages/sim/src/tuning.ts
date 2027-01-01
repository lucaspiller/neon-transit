/**
 * Every number that shapes how people and traffic behave, in one place so
 * balance work touches one file. Times are real seconds unless the name
 * says hours (game hours: 112.5 real seconds each).
 */
import type { StreetKind } from '@neon-transit/core';
import { gameMinutes } from '@neon-transit/core';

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
/** Coverage counts a stop fully served when a bus comes at least this often, in seconds. */
export const COVERAGE_GOOD_HEADWAY = 10 * 60;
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

// --- Driving (see traffic.ts) ---

/**
 * How a kind of vehicle drives, for the Intelligent Driver Model. Real-world
 * values, sped up like everything else: at MOVEMENT_SPEED times the speed,
 * times shrink by that factor and accelerations grow by its square, so a
 * car pulling away looks like a real one played fast.
 */
export interface DriveStyle {
  /** Comfortable acceleration and braking, m/s². */
  readonly accel: number;
  readonly brake: number;
  /** The hardest it will brake, m/s². */
  readonly hardBrake: number;
  /** Metres kept to the vehicle ahead when stopped. */
  readonly gap: number;
  /** Seconds kept to the vehicle ahead when moving. */
  readonly headway: number;
  /** On amber, how much over its usual speed it puts its foot down to make the line; without, it never rushes. */
  readonly rush?: number;
}
const SPED = MOVEMENT_SPEED * MOVEMENT_SPEED;
export const CAR_DRIVE: DriveStyle = {
  accel: 3 * SPED,
  brake: 3 * SPED,
  hardBrake: 8 * SPED,
  gap: 1.5,
  headway: 0.8 / MOVEMENT_SPEED,
  rush: 1.3,
};
export const BUS_DRIVE: DriveStyle = {
  accel: 1.2 * SPED,
  brake: 1.8 * SPED,
  hardBrake: 6 * SPED,
  gap: 2.5,
  headway: 1.5 / MOVEMENT_SPEED,
};
export const TRAM_DRIVE: DriveStyle = {
  accel: SPED,
  brake: 1.3 * SPED,
  hardBrake: 3 * SPED,
  gap: 3,
  headway: 1.8 / MOVEMENT_SPEED,
};
/** Sideways acceleration drivers take a corner at, m/s²: sets the speed through a turn. */
export const TURN_LATERAL = 2.5 * SPED;
/** Slowest a vehicle takes any turn, m/s. */
export const TURN_MIN_SPEED = 3 * MOVEMENT_SPEED;
/** Below this, m/s, a vehicle counts as stopped (brake lights, waiting, stuck). */
export const STOPPED_SPEED = 0.5;
/** Braking harder than this, m/s², shows the brake lights (cars, buses, trams). */
export const BRAKE_ACCEL = 1;
/**
 * A vehicle goes through a junction only if the lane it turns into has
 * this much room behind the last vehicle, beyond its own length, so it
 * never stops across the junction.
 */
export const JUNCTION_ROOM = 1.5;
/** Seconds of gap a driver giving way needs before the vehicle with priority gets there. */
export const GIVE_WAY_GAP = 2.4 / MOVEMENT_SPEED;
/** A vehicle looks at the junction ahead from this far before it must start braking for it, metres. */
export const JUNCTION_LOOK = 15;

// --- Lane changes (see traffic.ts) ---

/** Seconds a lane change takes at speed, and the shortest stretch of road one takes, metres. */
export const LANE_CHANGE_TIME = 3 / MOVEMENT_SPEED;
export const LANE_CHANGE_MIN = 9;
/** Gap a lane changer leaves in front and behind, metres: comfortable, and when it must. */
export const LANE_CHANGE_GAP = 2.5;
export const LANE_CHANGE_TIGHT_GAP = 1;
/** Braking a lane change may ask of the driver behind in the new lane, m/s²: when free to choose, and when it must. */
export const LANE_CHANGE_SAFE = 1.5 * SPED;
export const LANE_CHANGE_URGENT = 4 * SPED;
/** A driver that must change lanes starts looking this far before the end of the street, metres. */
export const LANE_CHANGE_LOOK = 120;
/** A driver letting someone in brakes at most this hard for them, m/s². */
export const COURTESY_BRAKE = 2 * SPED;
/** ...for a signalling driver at most this far ahead, metres. */
export const COURTESY_REACH = 30;
/**
 * A driver stuck in the wrong lane at the end of the street this long gives
 * up the turn and takes one its lane allows; the route finds a way on from there.
 */
export const WRONG_LANE_WAIT = 4 / MOVEMENT_SPEED;
/**
 * A driver held at a zebra this many seconds goes on past walkers still
 * at the kerb looking (who then wait for it), so a busy pavement can't
 * hold a street up forever. Walkers already on the zebra always go first.
 */
export const ZEBRA_PATIENCE = 4 / MOVEMENT_SPEED;
/**
 * A driver held this many seconds for room on the street it wants goes
 * another way its lane leads that has room, and finds a new way on from
 * there, as drivers do to get round a jam (and so rings of full streets
 * round a block don't lock for good).
 */
export const JAM_DETOUR = 8 / MOVEMENT_SPEED;
/** Seconds a route counts for each driver standing in a lane queue ahead (a jam costs time beyond its slow speed). */
export const QUEUE_DELAY = 3 / MOVEMENT_SPEED;
/**
 * What the router learns from cars leaving a street: each one moves the
 * street's average time on it this share of the way to its own time (older
 * ones weigh less by e every DRIVE_MEMORY_HOURS too), and once nobody has
 * left it for a while, what the average says beyond the formula fades by e
 * every DRIVE_MEMORY_HOURS, so a cleared street doesn't stay slow.
 */
export const DRIVE_SAMPLE_WEIGHT = 0.25;
export const DRIVE_MEMORY_HOURS = 0.25;
/** A detour is taken only if the way on from it is at most this many times as long as the way it wanted, plus DETOUR_EXTRA seconds. */
export const DETOUR_STRETCH = 1.3;
export const DETOUR_EXTRA = 20 / MOVEMENT_SPEED;
/** Streets a detour's way on is followed for: one that comes back through the junction it avoids within them isn't taken. */
export const DETOUR_LOOK = 8;
/**
 * Seconds routes count for turning round at a dead end, on top of driving
 * there and back: a driver goes round the block rather than into a dead end
 * to turn, unless round the block is that much longer.
 */
export const DEAD_END_TURN = 30 / MOVEMENT_SPEED;
/**
 * A driver waiting this many seconds at the kerb to pull out gets let in:
 * drivers coming along leave a gap at the start of the street for it.
 */
export const KERB_PATIENCE = 3 / MOVEMENT_SPEED;
/** Overtake a stopped bus or tram from this far behind it, metres. */
export const OVERTAKE_REACH = 35;
/** Indicators come on this far before a turn, metres. */
export const INDICATE_REACH = 40;
/** How far a vehicle reaches ahead of and behind where it is placed, metres (see crossings.ts). */
export const CAR_BODY = { front: 2.3, back: 2.3 } as const;
export const BUS_BODY = { front: 6, back: 6 } as const;
/** Metres of kerb past each end of a bus or tram at a stop kept clear of parking too: its build-out's taper. */
export const STOP_BAY_MARGIN = 3;
/** A walker at a crossing's kerb stops this long to look before stepping out, if it's clear. */
export const KERB_LOOK = 1 / MOVEMENT_SPEED;
/** Seconds a walker's route counts for crossing a street on a zebra: about 7 m of road. */
export const ZEBRA_TIME = 7 / WALK_SPEED;
/**
 * Seconds it counts for crossing where there is no zebra: walkers only
 * cross on one, unless the way round to one is longer than this (a street
 * cut off from every zebra).
 */
export const NO_ZEBRA_TIME = 600;
/**
 * Seconds of walking from a destination's front pavement over which
 * walkers head for that pavement, rather than for the destination's zone.
 */
export const NEAR_WALK = 500 / WALK_SPEED;
/**
 * A car held at the end of a segment because the next one is full squeezes
 * on after this long anyway (MATSim's "stuck time"). Without it, rings of
 * full segments round a block lock each other for good.
 */
export const STUCK_PUSH = 6;
/** A driver counts as waiting (towards GIVE_UP_WAIT) while slower than this, m/s. */
export const CREEP_SPEED = 1.5;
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
export const PARKING_FREE_BELOW = 0.4;
/** ...rising to this when the zone's kerbs are full or it has none. */
export const PARKING_FULL_PENALTY = 600;
/**
 * Once a zone's kerbs are full, each driver circling for a space bound
 * there adds this many seconds to its parking penalty per 10 spaces the
 * zone has: the more already looking, the longer the search.
 */
export const PARKING_SEARCH_PENALTY = 120;
/** Most the search adds on top of PARKING_FULL_PENALTY, seconds. */
export const PARKING_SEARCH_MAX = 600;
/**
 * Paid parking: a zone whose lots average this density or more charges
 * for a space (see Zones.density), rising to PARKING_FEE credits at
 * density 1. Turned into seconds with SECONDS_PER_CREDIT, like fares.
 */
export const PAID_PARKING_FROM = 0.5;
export const PARKING_FEE = 8;
/** Fuel and wear for a car, credits per km driven (straight line × DRIVE_DETOUR). */
export const FUEL_PER_KM = 1;
/** Driven distance over straight-line distance between zones. */
export const DRIVE_DETOUR = 1.3;

// --- Who can drive ---

/**
 * Share of people who can drive, by their home lot's density: CAN_DRIVE_SPARSE
 * at CAN_DRIVE_SPARSE_BELOW or less, CAN_DRIVE_DENSE at CAN_DRIVE_DENSE_ABOVE
 * or more, straight between. The rest walk or take transit.
 */
export const CAN_DRIVE_SPARSE = 0.78;
export const CAN_DRIVE_SPARSE_BELOW = 0.35;
export const CAN_DRIVE_DENSE = 0.35;
export const CAN_DRIVE_DENSE_ABOVE = 0.9;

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
/**
 * Ticks before a refresh that its table is started, from the streets then,
 * and built a slice at a time, so no one frame builds it all.
 */
export const ROUTE_SPREAD_TICKS = 100;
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

// --- Buses ---

/** Passengers a standard bus carries, seated and standing. */
export const BUS_CAPACITY = 60;
/** Top speed of a bus on any street, m/s: buses don't do arterial speeds. */
export const BUS_TOP_SPEED = 11.1 * MOVEMENT_SPEED;
/** A bus loses this share of its speed per 1% of climb, down to BUS_MIN_CLIMB_SHARE. */
export const BUS_CLIMB_SLOWDOWN = 4;
export const BUS_MIN_CLIMB_SHARE = 0.4;
/** Road space a bus takes, in cars. */
export const BUS_CAR_EQUIVALENT = 2;
/** Seconds a bus stands at a stop to open and close its doors... */
export const DWELL_BASE = 4 / MOVEMENT_SPEED;
/** ...plus this per passenger getting on or off through each door: they use all of them at once. */
export const DWELL_PER_PASSENGER = 1.2 / MOVEMENT_SPEED;
/** Doors a bus has; a tram has one per car (TRAM_CARS). */
export const BUS_DOORS = 2;
/** Seconds after a bus or tram pulls up before the first passenger steps off (within DWELL_BASE). */
export const DOOR_OPEN = 1;
/**
 * Buses left alone bunch up: the one behind a late bus finds fewer people
 * and catches it. A bus closer than this share of an even spacing behind
 * the one ahead holds at the stop to drop back...
 */
export const BUS_HOLD_SHARE = 0.8;
/** ...for up to this many seconds a stop. */
export const BUS_HOLD_MAX = 40 / MOVEMENT_SPEED;
/** A stop snaps to the nearest street within this many metres; further away the click is refused. */
export const STOP_SNAP = 60;
/** Lines take their colour from this list in turn. */
export const LINE_COLOURS = [
  0xff2bd6, 0x00e5ff, 0xffd400, 0x7cff4f, 0xff7a1a, 0x9d6bff, 0xff4f6d, 0x3dffc5,
] as const;

// --- Depots and service ---

/**
 * Headway a new line starts with, real seconds; and the range allowed. In game
 * time that's 90 minutes, and 10 minutes to 16 hours. Ten minutes is the
 * floor so a bus has time to pull out of the depot before the next one.
 */
export const DEFAULT_HEADWAY = gameMinutes(90);
export const MIN_HEADWAY = gameMinutes(10);
export const MAX_HEADWAY = 1800;
/**
 * Service periods by game hour: [from, to, period] with ServicePeriod's
 * numbering (0 peak, 1 day, 2 evening, 3 night), from RHYTHM: the commutes
 * are the peaks, the night out and the last bus home the evening.
 */
export const SERVICE_HOURS: readonly (readonly [number, number, 0 | 1 | 2 | 3])[] = [
  [0, 1, 2],
  [1, 5, 3],
  [5, 6, 1],
  [6, 10, 0],
  [10, 16, 1],
  [16, 19, 0],
  [19, 24, 2],
];
/** The service profile a game starts with: base headway × this per period (0 would be no service). */
export const DEFAULT_PROFILE = [1, 1.5, 2, 3] as const;
/**
 * A short line sends its next bus after headway × (has / needs), but at
 * least this share of the headway: a new line fills in well under a round
 * trip, and holding at stops spreads the buses out.
 */
export const MIN_DISPATCH_SHARE = 0.25;
/** Speed, m/s, a bus or tram creeps into its shed over the end of the access road, and out of it from rest. */
export const SHED_SPEED = 3;
/**
 * Combined street frontage, metres, a depot takes: whole lots along one street, nearest the cursor
 * first, until they add up to at least this. A depot is never part of a lot.
 */
export const DEPOT_TARGET_WIDTH = 40;
/** Width, metres, of a bus lane in a depot's shed: how many buses stand side by side. */
export const DEPOT_BUS_LANE_WIDTH = 4;
/** Width, metres, of a tram track in a depot's shed. */
export const DEPOT_TRAM_TRACK_WIDTH = 5;
/** Fewest buses a bus depot's shed must hold, or the lots are too small for one. */
export const DEPOT_MIN_BUSES = 4;
/** Fewest trams a tram depot's shed must hold. */
export const DEPOT_MIN_TRAMS = 2;
/** Metres kept between a depot's shed and the edge of its lots. */
export const DEPOT_SHED_MARGIN = 1.5;
/** A depot lot's price: this plus DEPOT_ACCESS_COST × the lot's accessibility (0 to 1). A depot pays for each lot it takes. */
export const DEPOT_BASE_COST = 8_000;
export const DEPOT_ACCESS_COST = 16_000;
/** Smallest lot a depot fits on, m². */
export const DEPOT_MIN_AREA = 500;
/** A depot click picks the eligible lot with its centre nearest, within this many metres. */
export const DEPOT_SNAP = 80;
/**
 * Condition a bus loses per km on the flat, empty. Climbs (over the speed
 * they cost) and load add to it. Tuned so a bus that runs from the morning
 * peak without a break is due by mid-afternoon.
 */
export const WEAR_PER_KM = 0.04;
/** A full bus wears this much faster than an empty one. */
export const WEAR_FULL_LOAD = 0.5;
/** A worn-out bus (condition 0) keeps this share of its speed; condition 1 keeps all of it. */
export const WORN_SPEED_SHARE = 0.7;
/** Riding a worn-out bus feels this much longer than a fresh one (the route table's comfort cost). */
export const WORN_RIDE_PENALTY = 0.3;
/** Below this a bus is due: it goes in when it passes near its depot and can be spared. */
export const DUE_CONDITION = 0.6;
/** Below this it's urgent: it goes in from the next stop, spare or not. */
export const URGENT_CONDITION = 0.25;
/** A due bus counts as passing near its depot when the drive in from its line's nearest stop is under this, seconds. */
export const DUE_DETOUR = 180;
/** Condition a bus regains per game hour standing in the depot. */
export const SERVICE_PER_HOUR = 0.5;
/** A bus standing in a depot costs this share of BUS_HOURLY_COST. */
export const PARKED_COST_SHARE = 0.25;

// --- Taking the bus ---

/** A second waiting at a stop feels this long. */
export const WAIT_WEIGHT = 1.5;
/**
 * Fixed cost of every boarding in seconds: the hassle, and what makes
 * changes cost. With the wait and a default fare it keeps a bus trip's
 * fixed cost under a car's (CAR_FIXED_COST), so a good line wins trips.
 */
export const BOARD_PENALTY = 30;
/** Seconds of time one credit is worth to a citizen, so a fare can be weighed against a walk. */
export const SECONDS_PER_CREDIT = 20;
/** Nobody walks to or from a stop further than this many seconds. */
export const MAX_STOP_WALK = 300;
/** Metres in a straight line between 2 stops close enough to get off at one and walk to the other to change. */
export const MAX_CHANGE_DISTANCE = 300;
/** Someone who has waited this long at a stop gives up and walks (G4 makes this patience). */
export const MAX_STOP_WAIT = 240;

// --- Money ---

/** Credits at the start of a game. */
export const START_MONEY = 40_000;
export const STOP_COST = 300;
export const BUS_COST = 6_000;
/** Share of the price back when a bus is sold. */
export const BUS_RESALE = 0.5;
/**
 * Running cost of a bus on the road, credits per game hour. A game hour is
 * only 112.5 seconds of movement, so a bus going round a 4 km line in about
 * 9 game hours costs ~90 and needs ~45 boardings a round to pay its way.
 */
export const BUS_HOURLY_COST = 10;
// --- Trams ---

/** Passengers a 4-car articulated tram carries, seated and standing. */
export const TRAM_CAPACITY = 200;
/** Cars in a tram, articulated: each this long, the joints this far apart. */
export const TRAM_CARS = 4;
export const TRAM_CAR_LENGTH = 8;
export const TRAM_CAR_SPACING = 8.6;
/** A tram is placed by its nose (see crossings.ts). */
export const TRAM_BODY = { front: 0, back: TRAM_CARS * TRAM_CAR_SPACING } as const;
/** Top speed of a tram, m/s: faster than a bus, and on a boulevard's own track it ignores traffic. */
export const TRAM_TOP_SPEED = 13.9 * MOVEMENT_SPEED;
/** Road space a tram takes in a shared lane, in cars. On a boulevard it has its own track. */
export const TRAM_CAR_EQUIVALENT = 4;
export const TRAM_COST = 20_000;
export const TRAM_HOURLY_COST = 24;
/** Laying track, credits per metre of lane; a link through a junction costs its own length. */
export const TRACK_COST_PER_METRE = 6;
/** Share of the price back when track is taken up. */
export const TRACK_RESALE = 0.25;

/** Fare a new line starts with, and the most a line may charge. */
export const DEFAULT_FARE = 2;
export const MAX_FARE = 10;

/** Metres from a junction's node kept free of kerb parking, so parked cars and those pulling in and out don't block it. */
export const PARKING_JUNCTION_CLEAR = 20;
/** Furthest someone walks to a parked car, metres in a straight line; past that one appears for them in a space by the door. */
export const CAR_WALK = 150;
/** On the way: a driver takes a free space this near the destination, metres in a straight line; on the last street, any within CAR_WALK. */
export const PARK_NEAR = 60;
/** Seconds to turn off the street into a driveway (the last resort: see CitizenFlag.anyKerb). */
export const PULL_SECONDS = 2.5;
/** Metres a car rolls on pulling out from the kerb into the lane: it moves over only as it goes. */
export const PULL_OUT_LENGTH = 9;
/** Metres past its space a car parking stops to back in from: a little past the car in front, room to swing in. */
export const PARK_PAST = 8;
/** Seconds to back into a space. */
export const REVERSE_SECONDS = 7;
/** Seconds a driver sits in the car, lights on, after getting in and before getting out. */
export const SIT_SECONDS = 2;
/** Seconds a car stopped by its space waits for the lane behind to clear to back in, before trying further on. */
export const PARK_WAIT = 8;
/** Metres from the destination a driver looks for a free space anywhere when none is left by it. */
export const PARK_SEARCH = 600;
/** Metres of a car's walk counted against a parked car that faces away from the way it's going. */
export const FACING_AWAY = 40;
