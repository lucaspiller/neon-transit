import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Layout, Problem } from '@neon-transit/roadlab/geometry.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Network, Road } from '@neon-transit/roadlab/network.ts';
import type { Terrain as RoadTerrain } from '@neon-transit/roadlab/terrain.ts';
import type { City, StreetKind } from './city.ts';
import { ROAD_TYPE, SEA_LEVEL, StreetFlag } from './city.ts';

/**
 * The city's streets as a Road Lab network: one road per street edge, numbered the same, and one
 * node per street node. Road Lab draws y down the screen (south) where the city counts y north,
 * so a city point (x, y) is (x, -y) in Road Lab. That mirror keeps traffic on the right.
 */

/** Ground under water, pushed down this far so Road Lab bridges it instead of dipping in. */
const RIVER_BED = 12;

export const toRoadLab = (x: number, y: number): Point => ({ x, y: -y });
export const fromRoadLab = (p: Point): { x: number; y: number } => ({ x: p.x, y: -p.y });

/** The city's terrain in Road Lab's form, rows flipped to run south from the north edge. */
export function roadTerrain(terrain: City['terrain'], size: number): RoadTerrain {
  const { samples, heights } = terrain;
  const spacing = size / (samples - 1);
  const out = new Array<number>(samples * samples);
  for (let j = 0; j < samples; j++) {
    const row = samples - 1 - j;
    for (let i = 0; i < samples; i++) {
      const h = heights[row * samples + i] ?? 0;
      out[j * samples + i] = h < SEA_LEVEL ? h - RIVER_BED : h;
    }
  }
  return { x0: 0, y0: -size, spacing, cols: samples, rows: samples, heights: out };
}

/** Street nodes and edges, in whatever arrays hold them, as a Road Lab network. */
export function streetNetwork(
  nodes: { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> },
  edges: {
    readonly from: ArrayLike<number>;
    readonly to: ArrayLike<number>;
    readonly kind: ArrayLike<number>;
    readonly flags?: ArrayLike<number>;
  },
  terrain: RoadTerrain | undefined,
): Network {
  const points = Array.from(nodes.x, (x, i) => toRoadLab(x, nodes.y[i] ?? 0));
  const roads = Array.from(edges.from, (a, e): Road => {
    const b = edges.to[e] ?? 0;
    const p = points[a] ?? { x: 0, y: 0 };
    const q = points[b] ?? { x: 0, y: 0 };
    const third = { x: (q.x - p.x) / 3, y: (q.y - p.y) / 3 };
    return {
      a,
      b,
      type: ROAD_TYPE[(edges.kind[e] ?? 0) as StreetKind],
      curve: [p, { x: p.x + third.x, y: p.y + third.y }, { x: q.x - third.x, y: q.y - third.y }, q],
      ...(((edges.flags?.[e] ?? 0) & StreetFlag.bridge) !== 0 && { bridge: true }),
    };
  });
  return { nodes: points, roads, tramLanes: [], tramLinks: [], ...(terrain && { terrain }) };
}

export function cityNetwork(city: City): Network {
  return streetNetwork(city.nodes, city.edges, roadTerrain(city.terrain, city.size));
}

export interface CityRoads {
  readonly network: Network;
  readonly layout: Layout;
  /** Road Lab rules the city breaks; empty for a well-made city. */
  readonly problems: readonly Problem[];
}

const cache = new WeakMap<City, CityRoads>();

/** The city's road network and its Road Lab layout, worked out once per city. */
export function cityRoads(city: City): CityRoads {
  let roads = cache.get(city);
  if (roads === undefined) {
    const network = cityNetwork(city);
    const problems: Problem[] = [];
    roads = { network, layout: layout(network, { problems }), problems };
    cache.set(city, roads);
  }
  return roads;
}

/**
 * Height of an edge's road line at `t` from its start (0 to 1, node to
 * node), as Road Lab raises it over the terrain and across rivers: what the
 * road meshes are built from. The road is level across, but a junction on a
 * hill tilts, so inside one the point (`x`, `y`) gives its height there.
 */
export function surfaceAt(city: City, edge: number, t: number, x?: number, y?: number): number {
  const { network, layout: roadLayout } = cityRoads(city);
  const at = x === undefined || y === undefined ? undefined : toRoadLab(x, y);
  return roadField(network, roadLayout, edge).road(edge, Math.min(1, Math.max(0, t)), at);
}
