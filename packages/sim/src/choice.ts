import type { RouteTable } from './router.ts';
import {
  BOARD_PENALTY,
  CAR_FIXED_COST,
  CHOICE_SPREAD,
  DOOR_DETOUR,
  DRIVE_DETOUR,
  FUEL_PER_KM,
  PAID_PARKING_FROM,
  PARKING_FEE,
  PARKING_FREE_BELOW,
  PARKING_FULL_PENALTY,
  PARKING_SEARCH_MAX,
  PARKING_SEARCH_PENALTY,
  SECONDS_PER_CREDIT,
  WAIT_WEIGHT,
  WALK_SPEED,
  WALK_WEIGHT,
} from './tuning.ts';
import { boardCost } from './transit.ts';
import type { Zones } from './zones.ts';
import { exp } from './exp.ts';
import type { Parking } from './parking.ts';
import type { Citizens } from './citizens.ts';
import { Phase } from './citizens.ts';

/** Generalised cost of each journey shape in seconds; Infinity when the shape isn't possible. */
export interface JourneyCosts {
  readonly walk: number;
  readonly drive: number;
  /** Walk to a stop, ride (changing if it pays), walk on. */
  readonly bus: number;
}

/**
 * Door to door: the walk out to the origin zone's node, the zone-to-zone
 * leg from the route table, the walk in from the destination zone's node.
 * Within one zone the only shape is a walk straight there. Someone who
 * can't drive (`canDrive` false) has no car shape.
 */
export function journeyCosts(
  table: RouteTable,
  zones: Zones,
  originLot: number,
  destLot: number,
  walkCost = 1,
  canDrive = true,
): JourneyCosts {
  const oz = zones.lotZone[originLot] ?? 0;
  const dz = zones.lotZone[destLot] ?? 0;
  if (oz === dz) {
    return {
      walk: WALK_WEIGHT * directWalkSeconds(zones, originLot, destLot),
      drive: Infinity,
      bus: Infinity,
    };
  }
  const access = (zones.lotDoor[originLot] ?? 0) + (zones.lotDoor[destLot] ?? 0);
  const pair = oz * table.zones + dz;
  const walk = WALK_WEIGHT * walkCost * ((table.walk[pair] ?? Infinity) + access);
  const driving = table.drive[pair] ?? Infinity;
  const drive =
    driving === Infinity || !canDrive
      ? Infinity
      : WALK_WEIGHT * access +
        driving +
        CAR_FIXED_COST +
        parkingCost(table, zones, dz) +
        fuelCredits(zones, oz, dz) * SECONDS_PER_CREDIT;
  const riding = table.transit.bus[pair] ?? Infinity;
  const bus = riding === Infinity ? Infinity : WALK_WEIGHT * access + riding;
  return { walk, drive, bus };
}

/**
 * What one journey shape costs, split into its parts: generalised seconds,
 * weighted as the choice weighs them. `total` is what journeyCosts gives;
 * Infinity (and the parts 0) when the shape isn't possible.
 */
export interface CostParts {
  /** On foot: door legs, walks to and from stops, or the whole way. */
  readonly walking: number;
  /** At stops, half the headway of each line boarded. */
  readonly waiting: number;
  /** In the car or on board. */
  readonly moving: number;
  /** The car's flat cost, or the hassle of each boarding. */
  readonly fixed: number;
  /** Fares, or the car's fuel, turned into seconds. */
  readonly fare: number;
  /** Finding a kerb space at the end, and paying for it (turned into seconds). */
  readonly parking: number;
  readonly total: number;
}

/** One ride in a transit plan: board `line` at stop id `from`, get off at stop id `to`. */
export interface PlanRide {
  readonly line: number;
  readonly from: number;
  readonly to: number;
}

/** A journey's costs by shape, their parts, the chance of each, and the transit plan. */
export interface JourneyBreakdown {
  readonly walk: CostParts;
  readonly drive: CostParts;
  readonly bus: CostParts;
  /** Chances of walking, driving and transit (modeShares). */
  readonly shares: readonly [walk: number, drive: number, bus: number];
  /**
   * The transit plan: walk to the first ride's `from`, ride each in turn
   * (walking between stops where one's `to` isn't the next's `from`), then
   * walk on from the last `to`. Empty with no transit way.
   */
  readonly rides: readonly PlanRide[];
  /**
   * True when, at the first stop, walking on is cheaper than riding: the
   * logit can still pick transit here, but whoever does walks on from the stop.
   */
  readonly walksOn: boolean;
  /** Within one zone: the only way is a walk straight there. */
  readonly direct: boolean;
  /** Whether they can drive at all; when not, `drive` is no way. */
  readonly canDrive: boolean;
}

const NO_WAY: CostParts = {
  walking: 0,
  waiting: 0,
  moving: 0,
  fixed: 0,
  fare: 0,
  parking: 0,
  total: Infinity,
};

function parts(p: Partial<CostParts>): CostParts {
  const full = { ...NO_WAY, total: 0, ...p };
  return {
    ...full,
    total: full.walking + full.waiting + full.moving + full.fixed + full.fare + full.parking,
  };
}

/**
 * journeyCosts with each shape's cost split into its parts, and the transit
 * plan stop by stop, rebuilt from the route table the way a passenger
 * follows it: board the stop's best line, get off where it says, and ride
 * on from there while riding on beats walking.
 */
export function journeyBreakdown(
  table: RouteTable,
  zones: Zones,
  originLot: number,
  destLot: number,
  walkCost = 1,
  canDrive = true,
): JourneyBreakdown {
  const costs = journeyCosts(table, zones, originLot, destLot, walkCost, canDrive);
  const shares = modeShares(costs);
  const oz = zones.lotZone[originLot] ?? 0;
  const dz = zones.lotZone[destLot] ?? 0;
  const walk = costs.walk === Infinity ? NO_WAY : parts({ walking: costs.walk });
  if (oz === dz) {
    return {
      walk,
      drive: NO_WAY,
      bus: NO_WAY,
      shares,
      rides: [],
      walksOn: false,
      direct: true,
      canDrive,
    };
  }
  const access = WALK_WEIGHT * ((zones.lotDoor[originLot] ?? 0) + (zones.lotDoor[destLot] ?? 0));
  const pair = oz * table.zones + dz;
  const drive =
    costs.drive === Infinity
      ? NO_WAY
      : parts({
          walking: access,
          moving: table.drive[pair] ?? 0,
          fixed: CAR_FIXED_COST,
          fare: fuelCredits(zones, oz, dz) * SECONDS_PER_CREDIT,
          parking: parkingCost(table, zones, dz),
        });

  const T = table.transit;
  const first = T.boardStop[pair] ?? -1;
  if (costs.bus === Infinity || first < 0) {
    return {
      walk,
      drive,
      bus: NO_WAY,
      shares,
      rides: [],
      walksOn: false,
      direct: false,
      canDrive,
    };
  }
  const row = dz * T.stops;
  // Riding on from a stop, changing to a nearby one, or walking from it, whichever the table found cheaper.
  const onFrom = (s: number): number =>
    Math.min(
      T.walkCost[row + s] ?? Infinity,
      T.rideCost[row + s] ?? Infinity,
      T.changeCost[row + s] ?? Infinity,
    );
  const rides: PlanRide[] = [];
  let walking = access + Math.max(0, (T.bus[pair] ?? 0) - (T.rideCost[row + first] ?? 0));
  let waiting = 0;
  let moving = 0;
  let fixed = 0;
  let fare = 0;
  let s = first;
  // A cycle can't happen (each ride costs something), but cap it anyway.
  for (let guard = 0; guard <= T.stops; guard++) {
    const lineId = T.rideLine[row + s] ?? -1;
    const alight = T.rideAlight[row + s] ?? -1;
    const line = T.lines.find((l) => l.id === lineId);
    if (line === undefined || alight < 0) {
      break;
    }
    const board = boardCost(line);
    rides.push({ line: lineId, from: T.stopIds[s] ?? -1, to: T.stopIds[alight] ?? -1 });
    waiting += WAIT_WEIGHT * (line.headway / 2);
    fare += line.fare * SECONDS_PER_CREDIT;
    fixed += BOARD_PENALTY;
    moving += Math.max(0, (T.rideCost[row + s] ?? 0) - board - onFrom(alight));
    // Where the next ride starts: here, or a nearby stop walked to for a change (as BusNetwork.changeAt).
    s = alight;
    const to = T.changeStop[row + s] ?? -1;
    const change = T.changeCost[row + s] ?? Infinity;
    if (
      to >= 0 &&
      change < (T.rideCost[row + s] ?? Infinity) &&
      change < (T.walkCost[row + s] ?? Infinity)
    ) {
      walking += change - (T.rideCost[row + to] ?? 0);
      s = to;
      continue;
    }
    if ((T.rideCost[row + s] ?? Infinity) >= (T.walkCost[row + s] ?? Infinity)) {
      break;
    }
  }
  walking += T.walkCost[row + s] ?? 0;
  const walksOn = (T.rideCost[row + first] ?? Infinity) >= (T.walkCost[row + first] ?? Infinity);
  return {
    walk,
    drive,
    bus: parts({ walking, waiting, moving, fixed, fare }),
    shares,
    rides,
    walksOn,
    direct: false,
    canDrive,
  };
}

/**
 * Chances of walking, driving and taking the bus given the costs: a
 * multinomial logit, so close calls split and clear ones don't.
 */
export function modeShares(costs: JourneyCosts): [walk: number, drive: number, bus: number] {
  const all = [costs.walk, costs.drive, costs.bus];
  const least = Math.min(...all);
  if (least === Infinity) {
    return [1, 0, 0];
  }
  const weights = all.map((c) => (c === Infinity ? 0 : exp((least - c) / CHOICE_SPREAD)));
  const sum = weights.reduce((a, b) => a + b, 0);
  return [(weights[0] ?? 0) / sum, (weights[1] ?? 0) / sum, (weights[2] ?? 0) / sum];
}

/** Chance of driving given the costs. */
export function driveProbability(costs: JourneyCosts): number {
  return modeShares(costs)[1];
}

/** Chance of taking the bus given the costs. */
export function busProbability(costs: JourneyCosts): number {
  return modeShares(costs)[2];
}

/** Seconds to walk between two lots in the same zone. */
export function directWalkSeconds(zones: Zones, a: number, b: number): number {
  const metres = Math.hypot(
    (zones.lotX[a] ?? 0) - (zones.lotX[b] ?? 0),
    (zones.lotY[a] ?? 0) - (zones.lotY[b] ?? 0),
  );
  return (metres * DOOR_DETOUR) / WALK_SPEED;
}

/**
 * Seconds lost finding a space, from the share of a zone's kerb spaces
 * taken, and the drivers already circling it for one (`searching`): once
 * nothing's free, each adds PARKING_SEARCH_PENALTY over the zone's spaces.
 */
export function parkingPenalty(parked: number, spaces: number, searching = 0): number {
  const search = Math.min(
    (PARKING_SEARCH_PENALTY * searching) / Math.max(1, spaces / 10),
    PARKING_SEARCH_MAX,
  );
  if (spaces <= 0) {
    return PARKING_FULL_PENALTY + search;
  }
  const occupancy = Math.min(parked / spaces, 1);
  if (occupancy <= PARKING_FREE_BELOW) {
    return 0;
  }
  const t = (occupancy - PARKING_FREE_BELOW) / (1 - PARKING_FREE_BELOW);
  return PARKING_FULL_PENALTY * t * t + (occupancy >= 1 ? search : 0);
}

/** Credits to park in zone z: paid parking where its lots are dense (PAID_PARKING_FROM up). */
export function parkingFee(zones: Zones, z: number): number {
  const t = ((zones.density[z] ?? 0) - PAID_PARKING_FROM) / (1 - PAID_PARKING_FROM);
  return t <= 0 ? 0 : PARKING_FEE * Math.min(t, 1);
}

/** Seconds parking costs a driver in zone z: the search the route table expects, and the fee. */
export function parkingCost(table: RouteTable, zones: Zones, z: number): number {
  return (table.parkingPenalty[z] ?? 0) + parkingFee(zones, z) * SECONDS_PER_CREDIT;
}

/** Credits of fuel to drive from zone oz to dz. */
export function fuelCredits(zones: Zones, oz: number, dz: number): number {
  const a = zones.centre(oz);
  const b = zones.centre(dz);
  return (Math.hypot(b.x - a.x, b.y - a.y) * DRIVE_DETOUR * FUEL_PER_KM) / 1000;
}

/**
 * Seconds a citizen expects the trip to take door to door, by the quicker
 * of walking and driving: what they plan their departure around.
 */
export function expectedSeconds(
  table: RouteTable,
  zones: Zones,
  originLot: number,
  destLot: number,
): number {
  const oz = zones.lotZone[originLot] ?? 0;
  const dz = zones.lotZone[destLot] ?? 0;
  if (oz === dz) {
    return directWalkSeconds(zones, originLot, destLot);
  }
  const pair = oz * table.zones + dz;
  const access = (zones.lotDoor[originLot] ?? 0) + (zones.lotDoor[destLot] ?? 0);
  const leg = Math.min(table.walk[pair] ?? Infinity, table.drive[pair] ?? Infinity);
  return leg === Infinity ? 0 : leg + access;
}

/**
 * Per zone: seconds a driver bound there expects to lose to finding a kerb space, from its
 * kerbs' spaces and cars, and the drivers circling for one (none free by the door).
 */
export function zoneParkingPenalties(
  zones: Zones,
  ctz: Citizens,
  parking: Pick<Parking, 'spacesOn' | 'takenOn'>,
): Float32Array {
  const searching = new Int32Array(zones.count);
  for (let c = 0; c < ctz.count; c++) {
    if (ctz.phase[c] === Phase.drive && (ctz.aim[c] ?? 0) > 0) {
      const z = zones.lotZone[ctz.dest[c] ?? 0] ?? 0;
      searching[z] = (searching[z] ?? 0) + 1;
    }
  }
  const penalties = new Float32Array(zones.count);
  for (let z = 0; z < zones.count; z++) {
    let spaces = 0;
    let parked = 0;
    for (const e of zones.kerbEdges[z] ?? []) {
      spaces += parking.spacesOn[e] ?? 0;
      parked += parking.takenOn[e] ?? 0;
    }
    penalties[z] = parkingPenalty(parked, spaces, searching[z] ?? 0);
  }
  return penalties;
}
