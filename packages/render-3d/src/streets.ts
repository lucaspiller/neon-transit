import type { City } from '@neon-transit/core';
import { streetWidth } from '@neon-transit/core';

/**
 * Street heights and widths for things placed on the streets (agents, stops,
 * overlays), read from the city's Road Lab roads (see roads.ts), which the
 * road meshes are built from.
 */

/** Top of the asphalt above the road's height line, as Road Lab draws it. */
export const STREET_LIFT = 0.06;

/** Half the street's full width: centre line to the outer edge of the pavement. */
export function halfWidth(city: City, edge: number): number {
  return streetWidth(city.edges.kind[edge] ?? 0, city.edges.flags[edge] ?? 0) / 2;
}

export { surfaceAt } from '@neon-transit/core';
