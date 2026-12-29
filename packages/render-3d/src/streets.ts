import type { City, StreetKind } from '@neon-transit/core';
import { ROAD_TYPE } from '@neon-transit/core';
import { types, verge } from '@neon-transit/roadlab/network.ts';

/**
 * Street heights and widths for things placed on the streets (agents, stops,
 * overlays), read from the city's Road Lab roads (see roads.ts), which the
 * road meshes are built from.
 */

/** Top of the asphalt above the road's height line, as Road Lab draws it. */
export const STREET_LIFT = 0.06;

/** Half the street's full width: centre line to the outer edge of the pavement. */
export function halfWidth(city: City, edge: number): number {
  const type = ROAD_TYPE[(city.edges.kind[edge] ?? 0) as StreetKind];
  return types[type].half + verge(type);
}

export { surfaceAt } from '@neon-transit/core';
