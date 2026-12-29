import type { City, StreetKind } from '@neon-transit/core';
import { cityRoads, ROAD_TYPE, toRoadLab } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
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

/**
 * Height of an edge's road line at `t` from its start (0 to 1, node to
 * node), as Road Lab raises it over the terrain and across rivers. The road
 * is level across, but a junction on a hill tilts, so inside one the point
 * (`x`, `y`) gives its height there.
 */
export function surfaceAt(city: City, edge: number, t: number, x?: number, y?: number): number {
  const { network, layout } = cityRoads(city);
  const at = x === undefined || y === undefined ? undefined : toRoadLab(x, y);
  return roadField(network, layout, edge).road(edge, Math.min(1, Math.max(0, t)), at);
}
