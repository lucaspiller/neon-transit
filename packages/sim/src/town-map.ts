import type { City, LandUse, StreetKind } from '@neon-transit/core';
import { gameMinutes, StreetKind as Kind, STREET_WIDTH } from '@neon-transit/core';
import type { Command } from './commands.ts';
import type { TinyEdge, TinyLot, TinyNode } from './test-city.ts';
import { tinyCity } from './test-city.ts';

/** Cross streets of the town, west to east, and its streets east to west, south to north (y grows north). */
const COLS = [100, 250, 400, 550, 700, 850, 1000, 1150];
const ROWS = [100, 250, 400, 550, 700, 850];
/** The avenue east to west and the boulevard north to south; they cross downtown. */
const AVENUE_Y = 400;
const AVENUE_X = 400;
const BOULEVARD_X = 700;
const SIZE = 1300;

type Point = readonly [number, number];

/**
 * The town's streets: a grid of 150 m blocks, 7 by 5, with the avenue across the middle, a
 * second avenue down the west side and the boulevard down the middle. It isn't a perfect
 * lattice: a lane splits the south-west block, a diagonal street cuts the north-west one, and
 * the cross street at x = 1000 stops short so the two north-east industrial blocks are one.
 */
function townStreets(): { nodes: TinyNode[]; edges: TinyEdge[] } {
  const nodes: TinyNode[] = [];
  const ids = new Map<string, number>();
  const node = ([x, y]: Point): number => {
    const key = `${String(x)},${String(y)}`;
    const id = ids.get(key) ?? nodes.push([x, y]) - 1;
    ids.set(key, id);
    return id;
  };
  const edges: TinyEdge[] = [];
  const street = (points: readonly Point[], kind: StreetKind): void => {
    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i];
      const b = points[i + 1];
      if (a !== undefined && b !== undefined) {
        edges.push({ from: node(a), to: node(b), kind });
      }
    }
  };
  // East to west, with a node where the lane meets the two southern streets.
  for (const y of ROWS) {
    const xs = y <= 250 ? [...COLS.slice(0, 1), 175, ...COLS.slice(1)] : COLS;
    street(
      xs.map((x): Point => [x, y]),
      y === AVENUE_Y ? Kind.avenue : Kind.street,
    );
  }
  // South to north, leaving out x = 1000 between the industrial blocks.
  for (const x of COLS) {
    const kind = x === BOULEVARD_X ? Kind.boulevard : x === AVENUE_X ? Kind.avenue : Kind.street;
    for (let r = 0; r + 1 < ROWS.length; r++) {
      const y0 = ROWS[r] ?? 0;
      const y1 = ROWS[r + 1] ?? 0;
      if (!(x === 1000 && y0 === 550)) {
        street(
          [
            [x, y0],
            [x, y1],
          ],
          kind,
        );
      }
    }
  }
  street(
    [
      [175, 100],
      [175, 250],
    ],
    Kind.lane,
  );
  street(
    [
      [100, 700],
      [250, 850],
    ],
    Kind.street,
  );
  return { nodes, edges };
}

/** What a lot at a point is, or undefined in the park. */
interface Zone {
  readonly uses: Partial<Record<LandUse, number>>;
  readonly density: number;
  /** Metres along the street. */
  readonly width: number;
  /** Metres back from it, deepest first: the next is tried where the deepest doesn't fit. */
  readonly depths: readonly number[];
}

function zoneAt(x: number, y: number, n: number): Zone | undefined {
  if (x > 250 && x < 400 && y > 550 && y < 700) {
    return undefined;
  }
  // North-east of downtown: yards deep enough for a tram depot.
  if (x > BOULEVARD_X && y > 610) {
    return { uses: { industry: 6 }, density: 0.4, width: 25, depths: [60, 45, 30] };
  }
  // Downtown: the four blocks round the avenue and the boulevard.
  if (x > 540 && x < 860 && y > 240 && y < 560) {
    return { uses: { office: 20, retail: 8 }, density: 0.85, width: 24, depths: [45, 30] };
  }
  // Houses to the west and north, a corner shop on every fourth lot.
  if (x < 460 || y > 700) {
    const uses = n % 4 === 0 ? { homes: 10, retail: 4 } : { homes: 16 };
    return { uses, density: 0.3, width: 20, depths: [40, 28] };
  }
  return {
    uses: { homes: 10, retail: 4, office: 4 },
    density: 0.55,
    width: 22,
    depths: [42, 30],
  };
}

/** Lots down each side of every street, touching, as deep as the block allows. */
function townLots(nodes: readonly TinyNode[], edges: readonly TinyEdge[]): TinyLot[] {
  const half = (e: TinyEdge): number => STREET_WIDTH[e.kind ?? Kind.street] / 2;
  const segment = (e: TinyEdge): [Point, Point] => [
    [nodes[e.from]?.[0] ?? 0, nodes[e.from]?.[1] ?? 0],
    [nodes[e.to]?.[0] ?? 0, nodes[e.to]?.[1] ?? 0],
  ];
  const placed: Rect[] = [];
  const free = (r: Rect): boolean =>
    r.x0 > 20 &&
    r.y0 > 20 &&
    r.x1 < SIZE - 20 &&
    r.y1 < SIZE - 20 &&
    placed.every(
      (p) =>
        r.x0 >= p.x1 - 0.01 || p.x0 >= r.x1 - 0.01 || r.y0 >= p.y1 - 0.01 || p.y0 >= r.y1 - 0.01,
    ) &&
    edges.every((e) => rectDistance(r, ...segment(e)) > half(e) + 1);
  const lots: TinyLot[] = [];
  // The boulevard first, then the avenues, so the big streets' frontage is unbroken.
  const order = edges
    .map((e, i) => ({ e, i }))
    .sort((p, q) => (q.e.kind ?? Kind.street) - (p.e.kind ?? Kind.street));
  for (const { e, i } of order) {
    const [[ax, ay], [bx, by]] = segment(e);
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const straight = Math.abs(ux) < 1e-9 || Math.abs(uy) < 1e-9;
    for (const side of [-1, 1]) {
      const nx = -uy * side;
      const ny = ux * side;
      let s = 0;
      while (s < len) {
        const zone = zoneAt(
          ax + ux * (s + 10) + nx * (half(e) + 20),
          ay + uy * (s + 10) + ny * (half(e) + 20),
          lots.length,
        );
        // Lots square to a diagonal street would be askew: small square ones instead.
        const width = straight ? (zone?.width ?? 10) : 16;
        const depths = straight ? (zone?.depths ?? []) : [16];
        let done = false;
        for (const depth of zone === undefined ? [] : depths) {
          const out = half(e) + 1.5 + depth / 2;
          const x = ax + ux * (s + width / 2) + nx * out;
          const y = ay + uy * (s + width / 2) + ny * out;
          const w = Math.abs(ux) > 0.5 || !straight ? width : depth;
          const h = Math.abs(ux) > 0.5 ? (straight ? depth : width) : width;
          const rect = { x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 };
          if (zone !== undefined && free(rect)) {
            placed.push(rect);
            lots.push({
              x,
              y,
              front: i,
              uses: zone.uses,
              density: zone.density,
              side: w,
              sideY: h,
            });
            done = true;
            break;
          }
        }
        // Touching the next lot, so a depot's road can go in between two; or a little on to find room.
        s += done ? width : 4;
      }
    }
  }
  return lots;
}

interface Rect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Metres from an axis-aligned rectangle to a segment; 0 where they touch. */
function rectDistance(r: Rect, a: Point, b: Point): number {
  const inside = ([x, y]: Point): boolean => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  if (inside(a) || inside(b)) {
    return 0;
  }
  const corners: Point[] = [
    [r.x0, r.y0],
    [r.x1, r.y0],
    [r.x1, r.y1],
    [r.x0, r.y1],
  ];
  let best = Infinity;
  for (let k = 0; k < 4; k++) {
    const p = corners[k] ?? [0, 0];
    const q = corners[(k + 1) % 4] ?? [0, 0];
    if (crosses(a, b, p, q)) {
      return 0;
    }
    best = Math.min(best, pointSegment(p, a, b));
  }
  const toRect = ([x, y]: Point): number =>
    Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1));
  return Math.min(best, toRect(a), toRect(b));
}

function pointSegment([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(ax + dx * t - x, ay + dy * t - y);
}

function crosses(a: Point, b: Point, p: Point, q: Point): boolean {
  const turn = (o: Point, u: Point, v: Point): number =>
    (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  return turn(a, b, p) * turn(a, b, q) < 0 && turn(p, q, a) * turn(p, q, b) < 0;
}

/**
 * A small town, 1.3 km square, for trying things the full city is too slow for: building
 * lines and placing depots, and screenshots. 7 by 5 blocks of 150 m filled with touching lots,
 * houses in the west and north, a park, a mixed ring, downtown round the avenue and the
 * boulevard, and industrial yards north-east of it, on ground rising to the north-east, with a
 * hill in the south-west corner. Almost every street has room for a bus depot; the yards (north
 * of the north street east of the boulevard, and the industrial blocks) take tram depots. Starts empty: TOWN_LINES is a starter network.
 */
export function town(): City {
  const { nodes, edges } = townStreets();
  const city = tinyCity(nodes, edges, townLots(nodes, edges), SIZE);
  // Rising gently to the north and east, and a hill in the south-west corner, about 26 m over
  // 650 m: slopes for depots, stops and junctions on a grade.
  const heights = Float32Array.of(40, 12, 14, 14, 16, 18, 18, 20, 22);
  return { ...city, terrain: { samples: 3, heights } };
}

/**
 * Commands linking tram track along `path`, a closed loop of the town's street corners (the
 * last back to the first), in the lanes trams take: on the boulevard the middle two, on a street
 * the one lane each way.
 */
export function townTrack(path: readonly (readonly [number, number])[]): Command[] {
  const { nodes, edges } = townStreets();
  const node = (x: number, y: number): number => {
    const n = nodes.findIndex(([nx, ny]) => nx === x && ny === y);
    if (n < 0) {
      throw new Error(`no node at ${String(x)}, ${String(y)}`);
    }
    return n;
  };
  // Road Lab's lanes from the right-hand kerb: forward ones in the right half.
  const legs = path.slice(1).map((b, k) => {
    const a = path[k] ?? b;
    const from = node(...a);
    const to = node(...b);
    const road = edges.findIndex(
      (e) => (e.from === from && e.to === to) || (e.from === to && e.to === from),
    );
    const forward = edges[road]?.from === from;
    const boulevard = edges[road]?.kind === Kind.boulevard;
    return { road, forward, lane: boulevard ? (forward ? 3 : 2) : forward ? 1 : 0 };
  });
  return legs.map((a, k): Command => {
    const b = legs[(k + 1) % legs.length] ?? a;
    return {
      type: 'linkTrack',
      from: { road: a.road, lane: a.lane, t: a.forward ? 1 : 0 },
      to: { road: b.road, lane: b.lane, t: b.forward ? 0 : 1 },
    };
  });
}

/**
 * A starter network for the town: a bus line both ways along the avenue from the houses in the
 * west to downtown, its depot among the houses, and a tram loop down the boulevard and back, on
 * the middle lanes, turning round a block at each end, its depot in the yards by the north end.
 * Applied to `townLines` (TEST_MAP_SETUP); `town` is the same map with nothing built.
 */
export function townLines(): Command[] {
  const b = BOULEVARD_X;
  // North up the boulevard from y = 250, round the block east of its north end, south down it
  // to the bottom, round the block west of its south end, back to the start.
  const loop: Point[] = [
    [b, 250],
    [b, 400],
    [b, 550],
    [b, 700],
    [b, 850],
    [850, 850],
    [850, 700],
    [b, 700],
    [b, 550],
    [b, 400],
    [b, 250],
    [b, 100],
    [550, 100],
    [550, 250],
    [b, 250],
  ];
  const northbound = [325, 475, 625];
  const southbound = [625, 475, 325, 175];
  const busWest = [175, 325, 475, 625];
  return [
    ...townTrack(loop),
    // Stops 0-6: the tram's, up the boulevard and back down it.
    ...northbound.map((y): Command => ({ type: 'placeStop', x: b, y, side: 1 })),
    ...southbound.map((y): Command => ({ type: 'placeStop', x: b, y, side: -1 })),
    // Stops 7-14: the bus's, east along the avenue to downtown, then back west on the other kerb.
    ...busWest.map((x): Command => ({ type: 'placeStop', x, y: AVENUE_Y, side: 1 })),
    ...[...busWest]
      .reverse()
      .map((x): Command => ({ type: 'placeStop', x, y: AVENUE_Y, side: -1 })),
    { type: 'placeDepot', x: 775, y: 890, mode: 'tram' },
    { type: 'createLine', stops: [0, 1, 2, 3, 4, 5, 6], mode: 'tram' },
    { type: 'buyBuses', depot: 0, count: 4 },
    { type: 'setLineHeadway', line: 0, headway: gameMinutes(6) },
    { type: 'placeDepot', x: 175, y: 440 },
    { type: 'createLine', stops: [7, 8, 9, 10, 11, 12, 13, 14] },
    { type: 'buyBuses', depot: 1, count: 5 },
    { type: 'setLineHeadway', line: 1, headway: gameMinutes(5) },
  ];
}
