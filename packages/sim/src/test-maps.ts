import type { City, LandUse, StreetKind } from '@neon-transit/core';
import { StreetKind as Kind } from '@neon-transit/core';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';
import type { SimOptions } from './simulation.ts';
import { tinyCity } from './test-city.ts';

/**
 * Small hand-built maps for watching and testing traffic: open one in the
 * game with `?map=<name>` (and `&population=N`), or build it in a test.
 */
export const TEST_MAPS = {
  /**
   * Four streets by three, 150 m apart: an avenue across the middle (the
   * priority road), a boulevard down the east side, and a 4 m stub just
   * after the junction on the north street (like the short pieces citygen
   * leaves). Homes in the west, work and shops in the east, so the morning
   * crosses the middle.
   */
  grid: (): City => {
    const cols = [100, 250, 400, 550];
    const rows = [100, 250, 400];
    const nodes: TinyNode[] = [];
    for (const y of rows) {
      for (const x of cols) {
        nodes.push([x, y]);
      }
    }
    const at = (r: number, c: number): number => r * cols.length + c;
    const edges: TinyEdge[] = [];
    const add = (from: number, to: number, kind: StreetKind): number => {
      edges.push({ from, to, kind });
      return edges.length - 1;
    };
    // The stub: the north street from its second junction goes 4 m to a node, then on.
    const stub = nodes.push([254, 400]) - 1;
    const fronts: { edge: number; x0: number; y0: number; x1: number; y1: number }[] = [];
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c + 1 < cols.length; c++) {
        const kind = r === 1 ? Kind.avenue : Kind.street;
        const x0 = cols[c] ?? 0;
        const x1 = cols[c + 1] ?? 0;
        const y = rows[r] ?? 0;
        if (r === 2 && c === 1) {
          add(at(r, c), stub, kind);
          fronts.push({ edge: add(stub, at(r, c + 1), kind), x0, y0: y, x1, y1: y });
        } else {
          fronts.push({ edge: add(at(r, c), at(r, c + 1), kind), x0, y0: y, x1, y1: y });
        }
      }
    }
    for (let c = 0; c < cols.length; c++) {
      for (let r = 0; r + 1 < rows.length; r++) {
        const kind = c === cols.length - 1 ? Kind.boulevard : Kind.street;
        const x = cols[c] ?? 0;
        fronts.push({
          edge: add(at(r, c), at(r + 1, c), kind),
          x0: x,
          y0: rows[r] ?? 0,
          x1: x,
          y1: rows[r + 1] ?? 0,
        });
      }
    }
    // Two lots each side of every street, set back from it.
    const lots: TinyLot[] = [];
    for (const f of fronts) {
      const len = Math.hypot(f.x1 - f.x0, f.y1 - f.y0);
      const ux = (f.x1 - f.x0) / len;
      const uy = (f.y1 - f.y0) / len;
      for (const t of [0.38, 0.62]) {
        for (const side of [-1, 1]) {
          const x = f.x0 + (f.x1 - f.x0) * t - uy * side * 32;
          const y = f.y0 + (f.y1 - f.y0) * t + ux * side * 32;
          const uses: Partial<Record<LandUse, number>> =
            x < 325 ? { homes: 20 } : { office: 15, retail: 5 };
          lots.push({ x, y, front: f.edge, uses, side: 24 });
        }
      }
    }
    return tinyCity(nodes, edges, lots, 650);
  },
} as const satisfies Record<string, () => City>;

export type TestMapName = keyof typeof TEST_MAPS;

export function isTestMap(name: string): name is TestMapName {
  return Object.hasOwn(TEST_MAPS, name);
}

/** People on a test map unless the URL says otherwise: enough for queues at rush hour. */
export const TEST_MAP_POPULATION = 3000;

/** How much more walking costs on a test map: short enough to walk anywhere, so most would, and it's for watching traffic. */
export const TEST_MAP_WALK_COST = 2.75;

/** Simulation options for a test map: TEST_MAP_POPULATION people (or `population`) who mostly drive. */
export function testMapOptions(population?: number): SimOptions {
  return { population: population ?? TEST_MAP_POPULATION, walkCost: TEST_MAP_WALK_COST };
}
