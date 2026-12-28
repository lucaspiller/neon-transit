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

/** Generalised cost of each journey shape in seconds; Infinity when the shape isn't possible. */
export interface JourneyCosts {
  readonly walk: number;
  readonly drive: number;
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
): JourneyCosts {
  const oz = zones.lotZone[originLot] ?? 0;
  const dz = zones.lotZone[destLot] ?? 0;
  if (oz === dz) {
    return { walk: WALK_WEIGHT * directWalkSeconds(zones, originLot, destLot), drive: Infinity };
  }
  const access = (zones.lotDoor[originLot] ?? 0) + (zones.lotDoor[destLot] ?? 0);
  const pair = oz * table.zones + dz;
  const walk = WALK_WEIGHT * ((table.walk[pair] ?? Infinity) + access);
  const driving = table.drive[pair] ?? Infinity;
  const drive =
    driving === Infinity
      ? Infinity
      : WALK_WEIGHT * access + driving + CAR_FIXED_COST + (table.parkingPenalty[dz] ?? 0);
  return { walk, drive };
}

/** Chance of driving given the costs: a logit, so close calls split and clear ones don't. */
export function driveProbability(costs: JourneyCosts): number {
  if (costs.drive === Infinity) {
    return 0;
  }
  if (costs.walk === Infinity) {
    return 1;
  }
  return 1 / (1 + Math.exp((costs.drive - costs.walk) / CHOICE_SPREAD));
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
