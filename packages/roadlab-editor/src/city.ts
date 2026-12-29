import { generateCity } from '@neon-transit/citygen';
import { cityNetwork, toRoadLab } from '@neon-transit/core';
import type { Network, Road } from '@neon-transit/roadlab/network.ts';
import type { Terrain } from '@neon-transit/roadlab/terrain.ts';

/** A seeded city to open, read from the page address: `?seed=1&x=..&y=..&r=..`. */
export interface CityRequest {
  seed: number;
  /** The window's centre in city metres (y north); the city's old core when left out. */
  x?: number;
  y?: number;
  /** The window's radius in metres; 0 opens the whole city. */
  r: number;
}

/** Without `r`, a seeded city opens this far round its centre. */
export const defaultRadius = 600;

export function cityRequest(search: string): CityRequest | undefined {
  const params = new URLSearchParams(search);
  const number = (key: string): number | undefined => {
    const value = params.get(key);
    if (value === null || value.trim() === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const seed = number('seed');
  if (seed === undefined) return undefined;
  const x = number('x');
  const y = number('y');
  return {
    seed,
    ...(x !== undefined && { x }),
    ...(y !== undefined && { y }),
    r: Math.max(0, number('r') ?? defaultRadius),
  };
}

export interface CityLoad {
  graph: Network;
  /** The window's centre, in Road Lab coordinates. */
  centre: { x: number; y: number };
  /** What was opened, for the header. */
  title: string;
  /** Milliseconds generating the city. */
  generated: number;
}

/** Generates the city and turns its streets, or those inside the window, into a network. */
export function loadCity(request: CityRequest): CityLoad {
  const start = performance.now();
  const city = generateCity(request.seed);
  const generated = performance.now() - start;
  const full = cityNetwork(city);
  const cx = request.x ?? city.centres.x[0] ?? city.size / 2;
  const cy = request.y ?? city.centres.y[0] ?? city.size / 2;
  const centre = toRoadLab(cx, cy);
  const title = `Seed ${String(request.seed)}`;
  if (request.r === 0) {
    return { graph: full, centre, title, generated };
  }
  return {
    graph: cropNetwork(full, centre, request.r),
    centre,
    title: `${title} · ${String(Math.round(request.r))} m round (${String(Math.round(cx))}, ${String(Math.round(cy))})`,
    generated,
  };
}

/** The roads with both ends within `r` of `centre`, renumbered, on the ground round them. */
export function cropNetwork(graph: Network, centre: { x: number; y: number }, r: number): Network {
  const within = graph.nodes.map((p) => Math.hypot(p.x - centre.x, p.y - centre.y) <= r);
  const ids = new Map<number, number>();
  const nodes: Network['nodes'] = [];
  const id = (old: number): number => {
    let found = ids.get(old);
    if (found === undefined) {
      found = nodes.length;
      ids.set(old, found);
      nodes.push(graph.nodes[old] ?? { x: 0, y: 0 });
    }
    return found;
  };
  const roads: Road[] = [];
  for (const road of graph.roads) {
    if (within[road.a] === true && within[road.b] === true) {
      roads.push({ ...road, a: id(road.a), b: id(road.b) });
    }
  }
  const terrain = graph.terrain && cropTerrain(graph.terrain, centre, r + 60);
  return { nodes, roads, tramLanes: [], tramLinks: [], ...(terrain && { terrain }) };
}

/** The samples of a terrain within the square of half side `r` round `centre`. */
function cropTerrain(terrain: Terrain, centre: { x: number; y: number }, r: number): Terrain {
  const { x0, y0, spacing, cols, rows, heights } = terrain;
  const clamp = (v: number, n: number): number => Math.max(0, Math.min(n - 1, v));
  const i0 = clamp(Math.floor((centre.x - r - x0) / spacing), cols);
  const i1 = clamp(Math.ceil((centre.x + r - x0) / spacing), cols);
  const j0 = clamp(Math.floor((centre.y - r - y0) / spacing), rows);
  const j1 = clamp(Math.ceil((centre.y + r - y0) / spacing), rows);
  const out: number[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) out.push(heights[j * cols + i] ?? 0);
  }
  return {
    x0: x0 + i0 * spacing,
    y0: y0 + j0 * spacing,
    spacing,
    cols: i1 - i0 + 1,
    rows: j1 - j0 + 1,
    heights: out,
  };
}
