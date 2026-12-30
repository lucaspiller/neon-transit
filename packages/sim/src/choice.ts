import type { RouteTable } from './router.ts';
import {
  BOARD_PENALTY,
  CAR_FIXED_COST,
  CHOICE_SPREAD,
  DOOR_DETOUR,
  PARKING_FREE_BELOW,
  PARKING_FULL_PENALTY,
  SECONDS_PER_CREDIT,
  WAIT_WEIGHT,
  WALK_SPEED,
  WALK_WEIGHT,
} from './tuning.ts';
import { boardCost } from './transit.ts';
import type { Zones } from './zones.ts';
import { exp } from './exp.ts';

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
 * Within one zone the only shape is a walk straight there.
 */
export function journeyCosts(
  table: RouteTable,
  zones: Zones,
  originLot: number,
  destLot: number,
  walkCost = 1,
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
    driving === Infinity
      ? Infinity
      : WALK_WEIGHT * access + driving + CAR_FIXED_COST + (table.parkingPenalty[dz] ?? 0);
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
  /** Fares, turned into seconds. */
  readonly fare: number;
  /** Finding a kerb space at the end. */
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
): JourneyBreakdown {
  const costs = journeyCosts(table, zones, originLot, destLot, walkCost);
  const shares = modeShares(costs);
  const oz = zones.lotZone[originLot] ?? 0;
  const dz = zones.lotZone[destLot] ?? 0;
  const walk = costs.walk === Infinity ? NO_WAY : parts({ walking: costs.walk });
  if (oz === dz) {
    return { walk, drive: NO_WAY, bus: NO_WAY, shares, rides: [], walksOn: false, direct: true };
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
          parking: table.parkingPenalty[dz] ?? 0,
        });

  const T = table.transit;
  const first = T.boardStop[pair] ?? -1;
  if (costs.bus === Infinity || first < 0) {
    return { walk, drive, bus: NO_WAY, shares, rides: [], walksOn: false, direct: false };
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

/** Seconds lost finding a space, from the share of a zone's kerb spaces taken. */
export function parkingPenalty(parked: number, spaces: number): number {
  if (spaces <= 0) {
    return PARKING_FULL_PENALTY;
  }
  const occupancy = Math.min(parked / spaces, 1);
  if (occupancy <= PARKING_FREE_BELOW) {
    return 0;
  }
  const t = (occupancy - PARKING_FREE_BELOW) / (1 - PARKING_FREE_BELOW);
  return PARKING_FULL_PENALTY * t * t;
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
