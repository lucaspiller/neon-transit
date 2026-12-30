import type { RouteTable } from './router.ts';
import {
  CAR_FIXED_COST,
  CHOICE_SPREAD,
  DOOR_DETOUR,
  PARKING_FREE_BELOW,
  PARKING_FULL_PENALTY,
  WALK_SPEED,
  WALK_WEIGHT,
} from './tuning.ts';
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
