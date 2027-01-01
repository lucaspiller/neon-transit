import type { City, LandUse, StreetKind } from '@neon-transit/core';
import { StreetKind as Kind, STREET_WIDTH } from '@neon-transit/core';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';
import type { Command } from './commands.ts';
import type { SimOptions } from './simulation.ts';
import { Simulation } from './simulation.ts';
import { tinyCity } from './test-city.ts';
import { town, townLines } from './town-map.ts';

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
    // Two depot yards: each a pair of lots side by side, as deep as the block allows. North of the
    // avenue's west block (a bus depot: lots 12 and 14), and west of the boulevard (a tram depot:
    // lots 65 and 67, 60 m deep).
    const yard = (lot: number, x: number, y: number, side: number, sideY: number): void => {
      const old = lots[lot];
      if (old !== undefined) {
        lots[lot] = { ...old, x, y, side, sideY };
      }
    };
    yard(12, 160, 195, 30, 70);
    yard(14, 190, 195, 30, 70);
    yard(65, 495, 311, 70, 30);
    yard(67, 495, 341, 70, 30);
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
    // Lots each side of every street, set back 20 m from it. On the streets east to west, two
    // per block, 35 m along and 40 m deep, touching: room for a depot of about 30 buses across
    // them. On the cross streets, two per block, 15 m along and 20 m deep, in the gap between.
    const lots: TinyLot[] = [];
    const taken = new Set<string>();
    for (const f of fronts) {
      const len = Math.hypot(f.x1 - f.x0, f.y1 - f.y0);
      const ux = (f.x1 - f.x0) / len;
      const uy = (f.y1 - f.y0) / len;
      const along = Math.abs(ux) > 0.5;
      for (const t of along ? [0.5 - 17.5 / 150, 0.5 + 17.5 / 150] : [0.45, 0.55]) {
        for (const side of [-1, 1]) {
          const back = along ? 40 : 30;
          const x = f.x0 + (f.x1 - f.x0) * t - uy * side * back;
          const y = f.y0 + (f.y1 - f.y0) * t + ux * side * back;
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
          lots.push({
            x,
            y,
            front: f.edge,
            uses,
            side: along ? 35 : 20,
            sideY: along ? 40 : 15,
            density,
          });
        }
      }
    }
    return tinyCity(nodes, edges, lots, 2700);
  },
  /**
   * One busy junction at night, for judging the neon look (docs/local/neon-night-rendering.md):
   * a boulevard east to west along y = 400 crossed by an avenue at x = 400, the junction at
   * (400, 400), and streets round two blocks each side. Shops and offices face the junction,
   * quiet housing on the boulevard's west end. Lots stay clear of NIGHT_AVENUE_VIADUCT, the
   * elevated line the renderer stages over it, with its station on the north-east corner.
   */
  nightAvenue: (): City => {
    const cols = [100, 250, 400, 550, 700];
    const rows = [250, 400, 550];
    const nodes: TinyNode[] = [];
    for (const y of rows) {
      for (const x of cols) {
        nodes.push([x, y]);
      }
    }
    const at = (r: number, c: number): number => r * cols.length + c;
    const edges: TinyEdge[] = [];
    const add = (from: number, to: number, kind: StreetKind): void => {
      edges.push({ from, to, kind });
    };
    // The boulevard the whole width; the north and south streets round the middle blocks.
    for (let c = 0; c + 1 < cols.length; c++) {
      add(at(1, c), at(1, c + 1), Kind.boulevard);
    }
    for (const r of [0, 2]) {
      for (let c = 1; c + 2 < cols.length; c++) {
        add(at(r, c), at(r, c + 1), Kind.street);
      }
    }
    for (const c of [1, 2, 3]) {
      for (let r = 0; r + 1 < rows.length; r++) {
        add(at(r, c), at(r + 1, c), c === 2 ? Kind.avenue : Kind.street);
      }
    }
    const half = (kind: StreetKind): number => STREET_WIDTH[kind] / 2;
    const clearOfViaduct = (x: number, y: number, side: number): boolean =>
      distanceToPolyline(NIGHT_AVENUE_VIADUCT, x, y) > side / 2 + 10;
    const lots: TinyLot[] = [];
    const placed: { x: number; y: number; side: number }[] = [];
    const free = (x: number, y: number, side: number): boolean =>
      placed.every(
        (p) => Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) >= (p.side + side) / 2 + 1,
      ) &&
      edges.every((e, i) => {
        const [ax, ay] = nodes[e.from] ?? [0, 0];
        const [bx, by] = nodes[e.to] ?? [0, 0];
        return (
          distanceToPolyline(
            [
              [ax, ay],
              [bx, by],
            ],
            x,
            y,
          ) >
          half(edges[i]?.kind ?? Kind.street) + side / 2 + 1
        );
      });
    // The corner the avenue poses look at hardest: a narrow corner shop on the south-east
    // corner (a tenement, so it stays low and leaves the station in sight), fronting the
    // avenue toward the camera with open ground south and east of it, so its shopfront and
    // posters on its blank side walls face the camera.
    const avenueSouth = edges.findIndex((e) => e.from === at(0, 2) && e.to === at(1, 2));
    placed.push({ x: 419, y: 377, side: 16 });
    lots.push({
      x: 419,
      y: 377,
      front: avenueSouth,
      uses: { retail: 10, homes: 4 },
      side: 16,
      density: 0.5,
    });
    const inPlaza = (x: number, y: number): boolean =>
      NIGHT_AVENUE_PLAZAS.some(
        ([x0, y0, x1, y1]) => x > x0 - 8 && x < x1 + 8 && y > y0 - 8 && y < y1 + 8,
      );
    // The boulevard first, so its frontage is unbroken, then the avenue, then the streets.
    const order = edges.map((e, i) => ({ e, i })).sort((p, q) => (q.e.kind ?? 1) - (p.e.kind ?? 1));
    for (const { e, i } of order) {
      const [ax, ay] = nodes[e.from] ?? [0, 0];
      const [bx, by] = nodes[e.to] ?? [0, 0];
      const len = Math.hypot(bx - ax, by - ay);
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      const kind = e.kind ?? Kind.street;
      for (let s = 12; s <= len - 12; s += 22) {
        for (const sideOf of [-1, 1]) {
          const mx = ax + ux * s;
          const my = ay + uy * s;
          const nearJunction = Math.hypot(mx - 400, my - 400) < 90;
          const side = nearJunction ? 20 : 18;
          // A row on the street, then back rows filling the block behind it (lower, homes).
          for (let row = 0; row < 3; row++) {
            const out = half(kind) + 1.5 + side / 2 + row * (side + 2);
            const x = mx - uy * sideOf * out;
            const y = my + ux * sideOf * out;
            if (x < 0 || y < 0 || x > 800 || y > 800) {
              break;
            }
            if (inPlaza(x, y) || !clearOfViaduct(x, y, side) || !free(x, y, side)) {
              continue;
            }
            // Quiet homes on the boulevard's west end; shops round the junction; offices above.
            const quiet = x < 240;
            const uses: Partial<Record<LandUse, number>> =
              quiet || row > 0
                ? { homes: 12 }
                : nearJunction
                  ? { retail: 8, office: 6 }
                  : { homes: 10, retail: 3, office: 4 };
            const density = quiet ? 0.25 : row > 0 ? 0.45 : nearJunction ? 0.8 : 0.55;
            placed.push({ x, y, side });
            lots.push({ x, y, front: i, uses, side, density });
          }
        }
      }
    }
    return tinyCity(nodes, edges, lots, 800);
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
    // Yards inside the square for the depots: 50 m wide and 60 deep, 25 m back from their streets
    // (room for a tram shed, and wide enough to be a depot on their own).
    lots.push({ x: 300, y: 155, front: 0, uses: { industry: 5 }, side: 50, sideY: 60 });
    lots.push({ x: 300, y: 445, front: 3, uses: { industry: 5 }, side: 50, sideY: 60 });
    // A spare yard off the west street, two lots side by side, for tests that place another depot.
    lots.push({ x: 150, y: 336, front: 4, uses: { industry: 5 }, side: 50, sideY: 22 });
    lots.push({ x: 150, y: 358, front: 4, uses: { industry: 5 }, side: 50, sideY: 22 });
    // Ground rising 12 m across the map, about 7 m across the square.
    const terrain = { samples: 2, heights: Float32Array.of(10, 10, 22, 22) };
    return { ...tinyCity(nodes, edges, lots, 650), terrain };
  },

  /**
   * A small town, 1.3 km square, for building lines, placing depots and quick screenshots:
   * 7 by 5 blocks filled with lots: houses, a park, downtown and industrial yards, with room for a bus
   * depot on almost every street and for tram depots in the yards (see town-map.ts). Starts
   * empty; `townLines` is the same town with a bus line and a tram loop running.
   */
  town,
  /** The town with TOWN_LINES built: a bus line along the avenue and a tram loop down the boulevard. */
  townLines: town,
} as const satisfies Record<string, () => City>;

/**
 * Open ground nightAvenue keeps free of buildings, [x0, y0, x1, y1] in city metres, for the
 * renderer's staging to pave and plant: the square under the viaduct on the junction's
 * south-west corner, the station forecourt between the boulevard and the platform (so the
 * avenue pose sees the station over it), a pocket square south of the south-east corner, and
 * a gap west of the north-west corner lot, so its west wall faces the camera over open ground.
 */
export const NIGHT_AVENUE_PLAZAS: readonly (readonly [number, number, number, number])[] = [
  [312, 282, 390, 386],
  [430, 414, 600, 444],
  [411, 312, 450, 362],
  [342, 414, 358, 436],
];

/**
 * Paved approaches on nightAvenue, city space metres: the area [x0, y0, x1, y1] to pave and
 * furnish, and the door it leads to, kept clear. One runs from the avenue kerb east along the
 * lot fronts north of the viaduct to the midrise entrance behind the train in avenue-close.
 */
export const NIGHT_AVENUE_APPROACHES: readonly {
  readonly area: readonly [number, number, number, number];
  readonly door: readonly [number, number];
}[] = [{ area: [410, 436, 492, 458], door: [434, 458] }];

/**
 * The elevated line staged over nightAvenue, city space metres: from the south-west, over the
 * boulevard just west of the junction, then straight east along y ≈ 452 through its station
 * (platform middle near (520, 450)). A visual fixture only: the sim knows nothing of it.
 */
export const NIGHT_AVENUE_VIADUCT: readonly (readonly [number, number])[] = [
  [200, 290],
  [270, 330],
  [340, 368],
  [400, 405],
  [450, 436],
  [500, 448],
  [560, 452],
  [640, 452],
  [720, 452],
];

function distanceToPolyline(
  points: readonly (readonly [number, number])[],
  x: number,
  y: number,
): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i] ?? [0, 0];
    const [bx, by] = points[i + 1] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(ax + dx * t - x, ay + dy * t - y));
  }
  return best;
}

/** The square's streets round the stops map, in order, and its kerb lane (Road Lab lane 1 of 2) going round. */
const STOPS_LOOP = [0, 1, 2, 3, 4, 5];

/**
 * What a test map starts with beyond its streets, applied at tick 0 (the
 * game does so when it opens one).
 */
export const TEST_MAP_SETUP: Partial<Record<TestMapName, readonly Command[]>> = {
  townLines: townLines(),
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
 * `population`) who can all drive and mostly do. The corridor and the town
 * are for transit, so their people weigh walking as everyone does, can drive or not
 * by their home's density as in a generated city, and there are more of them.
 */
export function testMapOptions(population?: number, map?: TestMapName): SimOptions {
  if (map === 'corridor') {
    return { population: population ?? CORRIDOR_POPULATION };
  }
  if (map === 'town' || map === 'townLines') {
    return { population: population ?? TOWN_POPULATION };
  }
  return {
    population: population ?? TEST_MAP_POPULATION,
    walkCost: TEST_MAP_WALK_COST,
    driveShare: 1,
  };
}

/** People on the corridor map unless the URL says otherwise. */
export const CORRIDOR_POPULATION = 6000;

/** People in the town unless the URL says otherwise. */
export const TOWN_POPULATION = 8000;

/** A bus line along the avenue and the north street, its depot by the avenue. */
const BUS: Command[] = [
  { type: 'placeStop', x: 170, y: 250, side: 1 },
  { type: 'placeStop', x: 475, y: 100, side: -1 },
  { type: 'placeStop', x: 175, y: 100, side: -1 },
  { type: 'placeDepot', x: 160, y: 195 },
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
  { type: 'placeDepot', x: 495, y: 311, mode: 'tram' },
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
  // back along the south street, with a stop on each and a line round it all (road 18 is
  // what is left of road 3 beyond the bus depot's junction).
  ...(
    [
      [9, 0, 0, 8, 0, 1],
      [8, 0, 0, 7, 0, 1],
      [7, 0, 0, 6, 0, 1],
      [6, 0, 0, 11, 0, 1],
      [11, 0, 0, 3, 2, 0],
      [3, 2, 1, 18, 2, 0],
      [18, 2, 1, 4, 2, 0],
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
