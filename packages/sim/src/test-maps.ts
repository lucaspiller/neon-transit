import type { City, LandUse, StreetKind } from '@neon-transit/core';
import { StreetKind as Kind } from '@neon-transit/core';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';
import type { Command } from './commands.ts';
import type { SimOptions } from './simulation.ts';
import { Simulation } from './simulation.ts';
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
  /**
   * A commuter corridor, 2.4 km by 600 m: four streets east to west, 150 m
   * apart (a street, the avenue, a street, then a boulevard on the south
   * edge), joined every 150 m by cross streets. Homes in the west, offices
   * and shops in the east, homes and shops mixed between, so the morning
   * runs the length of it, and corner shops keep some trips short. Some
   * cross streets are missing: the north street and the avenue aren't
   * joined from x = 550 to 1150, nor the south street and the boulevard
   * from x = 1450 to 1900, so stops 150 m apart there are a long walk.
   * Lots get denser to the east: suburbs, a mixed middle, a dense centre.
   */
  corridor: (): City => {
    const cols = Array.from({ length: 17 }, (_, i) => 100 + 150 * i);
    const rows = [100, 250, 400, 550];
    const rowKind = [Kind.street, Kind.avenue, Kind.street, Kind.boulevard];
    const nodes: TinyNode[] = [];
    for (const y of rows) {
      for (const x of cols) {
        nodes.push([x, y]);
      }
    }
    const at = (r: number, c: number): number => r * cols.length + c;
    // Cross streets left out, by the row they leave going south: [row, first column, last column].
    const missing: [number, number, number][] = [
      [0, 3, 7],
      [2, 9, 12],
    ];
    const joined = (r: number, c: number): boolean =>
      !missing.some(([mr, c0, c1]) => mr === r && c >= c0 && c <= c1);
    const edges: TinyEdge[] = [];
    const fronts: { edge: number; x0: number; y0: number; x1: number; y1: number }[] = [];
    const add = (from: number, to: number, kind: StreetKind): void => {
      edges.push({ from, to, kind });
      const [x0, y0] = nodes[from] ?? [0, 0];
      const [x1, y1] = nodes[to] ?? [0, 0];
      fronts.push({ edge: edges.length - 1, x0, y0, x1, y1 });
    };
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c + 1 < cols.length; c++) {
        add(at(r, c), at(r, c + 1), rowKind[r] ?? Kind.street);
      }
    }
    for (let c = 0; c < cols.length; c++) {
      for (let r = 0; r + 1 < rows.length; r++) {
        if (joined(r, c)) {
          add(at(r, c), at(r + 1, c), Kind.street);
        }
      }
    }
    // Two lots each side of every street, set back from it; none in the middle of a block twice.
    const lots: TinyLot[] = [];
    const taken = new Set<string>();
    for (const f of fronts) {
      const len = Math.hypot(f.x1 - f.x0, f.y1 - f.y0);
      const ux = (f.x1 - f.x0) / len;
      const uy = (f.y1 - f.y0) / len;
      for (const t of [0.38, 0.62]) {
        for (const side of [-1, 1]) {
          const x = f.x0 + (f.x1 - f.x0) * t - uy * side * 32;
          const y = f.y0 + (f.y1 - f.y0) * t + ux * side * 32;
          const key = `${String(Math.round(x))},${String(Math.round(y))}`;
          if (taken.has(key)) {
            continue;
          }
          taken.add(key);
          // A corner shop on every fourth lot in the homes, so errands can be short.
          const shop = lots.length % 4 === 0;
          const uses: Partial<Record<LandUse, number>> =
            x < 900
              ? shop
                ? { homes: 10, retail: 4 }
                : { homes: 20 }
              : x < 1700
                ? { homes: 10, retail: 3, office: 3 }
                : { office: 15, retail: 5 };
          // Suburbs in the west, denser to the offices in the east (who can drive, paid parking).
          const density = x < 900 ? 0.3 : x < 1700 ? 0.55 : 0.8;
          lots.push({ x, y, front: f.edge, uses, side: 24, density });
        }
      }
    }
    return tinyCity(nodes, edges, lots, 2700);
  },

  /**
   * Stops and their build-outs: a 400 m square of streets with parking,
   * on a slope, tram track round it in the kerb lane
   * (see TEST_MAP_SETUP), and a boulevard across the middle. Homes in the
   * west, work in the east.
   */
  stops: (): City => {
    const nodes: TinyNode[] = [
      [100, 100],
      [500, 100],
      [500, 500],
      [100, 500],
      [100, 300],
      [500, 300],
    ];
    const edges: TinyEdge[] = [
      { from: 0, to: 1, kind: Kind.street },
      { from: 1, to: 5, kind: Kind.street },
      { from: 5, to: 2, kind: Kind.street },
      { from: 2, to: 3, kind: Kind.street },
      { from: 3, to: 4, kind: Kind.street },
      { from: 4, to: 0, kind: Kind.street },
      { from: 4, to: 5, kind: Kind.boulevard },
    ];
    const lots: TinyLot[] = [];
    for (const x of [160, 240, 360, 440]) {
      const uses: Partial<Record<LandUse, number>> =
        x < 300 ? { homes: 40 } : { office: 30, retail: 10 };
      lots.push({ x, y: 60, front: 0, uses, side: 24 });
      lots.push({ x, y: 540, front: 3, uses, side: 24 });
      lots.push({ x, y: 200, front: 0, uses, side: 24 });
      lots.push({ x, y: 400, front: 3, uses, side: 24 });
    }
    // Yards inside the square for the depots.
    lots.push({ x: 300, y: 140, front: 0, uses: { industry: 5 }, side: 30 });
    lots.push({ x: 300, y: 460, front: 3, uses: { industry: 5 }, side: 30 });
    // Ground rising 12 m across the map, about 7 m across the square.
    const terrain = { samples: 2, heights: Float32Array.of(10, 10, 22, 22) };
    return { ...tinyCity(nodes, edges, lots, 650), terrain };
  },
} as const satisfies Record<string, () => City>;

/** The square's streets round the stops map, in order, and its kerb lane (Road Lab lane 1 of 2) going round. */
const STOPS_LOOP = [0, 1, 2, 3, 4, 5];

/**
 * What a test map starts with beyond its streets, applied at tick 0 (the
 * game does so when it opens one).
 */
export const TEST_MAP_SETUP: Partial<Record<TestMapName, readonly Command[]>> = {
  stops: [
    // Tram track round the square, in the kerb lane, with a stop on the north and the south street.
    ...STOPS_LOOP.map((e, k): Command => ({
      type: 'linkTrack',
      from: { road: e, lane: 1, t: 1 },
      to: { road: STOPS_LOOP[(k + 1) % STOPS_LOOP.length] ?? 0, lane: 1, t: 0 },
    })),
    { type: 'placeStop', x: 300, y: 104, side: 1 },
    { type: 'placeStop', x: 300, y: 496, side: 1 },
    { type: 'placeDepot', x: 300, y: 140, mode: 'tram' },
    { type: 'createLine', stops: [0, 1], mode: 'tram' },
    { type: 'buyBuses', depot: 0, count: 2 },
    // Buses the other way round, on the far kerbs: the east street (on the slope) and the west.
    { type: 'placeStop', x: 500, y: 400, side: -1 },
    { type: 'placeStop', x: 100, y: 200, side: -1 },
    { type: 'placeDepot', x: 300, y: 460 },
    { type: 'createLine', stops: [2, 3] },
    { type: 'buyBuses', depot: 1, count: 3 },
    // A second tram line, cutting across the square along the boulevard's middle one way only:
    // its stop there gets an island in the free half.
    { type: 'linkTrack', from: { road: 4, lane: 1, t: 1 }, to: { road: 6, lane: 3, t: 0 } },
    { type: 'linkTrack', from: { road: 6, lane: 3, t: 1 }, to: { road: 2, lane: 1, t: 0 } },
    { type: 'placeStop', x: 300, y: 300, side: 1 },
    { type: 'createLine', stops: [4, 1], mode: 'tram' },
    { type: 'buyBuses', depot: 0, count: 1 },
  ],
};

/** A test map's simulation as the game opens it: its people (`population`, or its default) and its setup. */
export function testMapSimulation(name: TestMapName, population?: number): Simulation {
  return setUpTestMap(
    new Simulation(TEST_MAPS[name](), undefined, testMapOptions(population, name)),
    name,
  );
}

/** Applies a test map's TEST_MAP_SETUP to a new simulation of it, now. */
export function setUpTestMap(sim: Simulation, name: TestMapName): Simulation {
  for (const command of TEST_MAP_SETUP[name] ?? []) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.applyDue();
  return sim;
}

export type TestMapName = keyof typeof TEST_MAPS;

export function isTestMap(name: string): name is TestMapName {
  return Object.hasOwn(TEST_MAPS, name);
}

/** People on a test map unless the URL says otherwise: enough for queues at rush hour. */
export const TEST_MAP_POPULATION = 3000;

/** How much more walking costs on a test map: short enough to walk anywhere, so most would, and it's for watching traffic. */
export const TEST_MAP_WALK_COST = 2.75;

/**
 * Simulation options for a test map: TEST_MAP_POPULATION people (or
 * `population`) who can all drive and mostly do. The corridor is for
 * transit, so its people weigh walking as everyone does, can drive or not
 * by their home's density as in a generated city, and there are more of them.
 */
export function testMapOptions(population?: number, map?: TestMapName): SimOptions {
  if (map === 'corridor') {
    return { population: population ?? CORRIDOR_POPULATION };
  }
  return {
    population: population ?? TEST_MAP_POPULATION,
    walkCost: TEST_MAP_WALK_COST,
    driveShare: 1,
  };
}

/** People on the corridor map unless the URL says otherwise. */
export const CORRIDOR_POPULATION = 6000;

/** A bus line along the avenue and the north street, its depot by the avenue. */
const BUS: Command[] = [
  { type: 'placeStop', x: 170, y: 250, side: 1 },
  { type: 'placeStop', x: 475, y: 100, side: -1 },
  { type: 'placeStop', x: 175, y: 100, side: -1 },
  { type: 'placeDepot', x: 157, y: 218 },
  { type: 'createLine', stops: [0, 1, 2] },
  { type: 'buyBuses', depot: 0, count: 6 },
  // Often at the morning peak, seldom after: spare buses go back to the depot at 10:00, out again at 16:00.
  { type: 'setLineHeadway', line: 0, headway: 90, periods: [90, 400, 400, 400] },
];
/** A tram loop over the avenue, the boulevard and two streets, its depot by the boulevard. */
const TRAM: Command[] = [
  { type: 'linkTrack', from: { road: 5, lane: 2, t: 1 }, to: { road: 17, lane: 3, t: 0 } },
  { type: 'linkTrack', from: { road: 17, lane: 3, t: 1 }, to: { road: 9, lane: 0, t: 1 } },
  { type: 'linkTrack', from: { road: 9, lane: 0, t: 0 }, to: { road: 15, lane: 0, t: 1 } },
  { type: 'linkTrack', from: { road: 15, lane: 0, t: 0 }, to: { road: 5, lane: 2, t: 0 } },
  { type: 'placeStop', x: 475, y: 250, side: 1 },
  { type: 'placeStop', x: 475, y: 400, side: -1 },
  { type: 'placeDepot', x: 518, y: 307, mode: 'tram' },
  { type: 'createLine', stops: [3, 4], mode: 'tram' },
  { type: 'buyBuses', depot: 1, count: 3 },
  { type: 'setLineHeadway', line: 1, headway: 45, periods: [45, 400, 400, 400] },
];

/**
 * For the clips on foot, a bus line besides: across the grid from the homes
 * in the west to the offices in the east and back, so buses fill and empty
 * at the morning and evening peaks.
 */
const CROSS: Command[] = [
  ...[175, 250, 325, 400, 475].map((x, k): Command => ({
    type: 'placeStop',
    x,
    y: 100 + 75 * k,
    side: 1,
  })),
  ...[400, 325, 250].map((x): Command => ({ type: 'placeStop', x, y: x - 75, side: -1 })),
  { type: 'buyBuses', depot: 0, count: 4 },
  { type: 'createLine', stops: [5, 6, 7, 8, 9, 10, 11, 12] },
  { type: 'setLineHeadway', line: 2, headway: 150 },
  // And the tram loop stretched west past the homes: on along the avenue and
  // back along the south street, with a stop on each and a line round it all.
  ...(
    [
      [9, 0, 0, 8, 0, 1],
      [8, 0, 0, 7, 0, 1],
      [7, 0, 0, 6, 0, 1],
      [6, 0, 0, 11, 0, 1],
      [11, 0, 0, 3, 2, 0],
      [3, 2, 1, 4, 2, 0],
      [4, 2, 1, 5, 2, 0],
    ] as const
  ).map(([road, lane, t, toRoad, toLane, toT]): Command => ({
    type: 'linkTrack',
    from: { road, lane, t },
    to: { road: toRoad, lane: toLane, t: toT },
  })),
  { type: 'placeStop', x: 220, y: 250, side: 1 },
  { type: 'placeStop', x: 175, y: 400, side: -1 },
  { type: 'createLine', stops: [13, 3, 4, 14], mode: 'tram' },
  { type: 'buyBuses', depot: 1, count: 3 },
  { type: 'setLineHeadway', line: 3, headway: 90 },
];

/** The grid's bus line and tram loop, to enqueue on it (the movement viewer's clips are made with these). */
export const GRID_LINES: readonly Command[] = [...BUS, ...TRAM];
/** GRID_LINES, and a bus line across the grid with the tram loop stretched past the homes: more riders, for people on foot. */
export const GRID_FOOT_LINES: readonly Command[] = [...BUS, ...TRAM, ...CROSS];
