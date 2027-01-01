import type { City, Polygons } from '@neon-transit/core';
import {
  MAX_DETOUR,
  NEIGHBOUR_RANGE,
  adjacency,
  isMajor,
  majorComponents,
  nearestNode,
  shortestPaths,
} from './network.ts';
import {
  BLOCK_KIND_NAMES,
  LAND_USES,
  StreetFlag,
  cityRoadProblems,
  isWater,
  polygonCount,
  polygonRange,
} from '@neon-transit/core';

import { crossingPoint, fmt, inRange, nodeAt, segmentDistance } from './validate-geometry.ts';
import { EdgeGrid } from './validate-grid.ts';
import {
  checkCoverage,
  checkDistricts,
  checkLotOverlap,
  checkLotShape,
  checkLotsTouchStreets,
  checkScale,
  checkZones,
} from './validate-lots.ts';

/**
 * Checks a generated city against the data contract and the plan's rules
 * ("the street graph is connected, every lot touches a street, no lots
 * overlap, no sliver edges, every bridge lands at both ends"). How wide roads
 * are, how they meet and whether they overlap is Road Lab's to judge: the
 * `roadlab` check reports the rules its layout finds broken, and lots are
 * measured against its road surfaces. Pure: runs in Node, a worker or a test.
 * Used by `yarn citycheck` over many seeds.
 */

export const CITY_CHECKS = [
  'references',
  'roadlab',
  'connected',
  'planar',
  'bridge-ends',
  'sliver-edge',
  'lot-touches-street',
  'lot-overlap',
  'lot-shape',
  'districts',
  'scale',
  'zones',
  'network',
  'coverage',
] as const;
export type CityCheck = (typeof CITY_CHECKS)[number];

/** A street node or edge (Road Lab road) a problem concerns, and where it is in the city. */
export interface CityPlace {
  readonly kind: 'node' | 'road';
  readonly id: number;
  readonly x: number;
  readonly y: number;
}

export interface CityProblem {
  readonly check: CityCheck;
  readonly message: string;
  /** Where on the map, when the problem has a place. */
  readonly x?: number;
  readonly y?: number;
  /** The nodes and roads a Road Lab problem names, nodes first. */
  readonly places?: readonly CityPlace[];
}

export interface ValidateOptions {
  /** Only run these checks. `references` always runs: the others index by it. */
  readonly checks?: readonly CityCheck[];
  /** Problems kept per check, but for `roadlab`; the rest are counted in one closing problem. */
  readonly limit?: number;
}

/** Lots must reach within this of their front street's pavement. */
export const FRONT_SLACK = 1.5;
/** A lot may come this far onto a road's pavement before it intrudes. */
export const KERB_SLACK = 0.5;
export const MIN_LOT_AREA = 40;
export const MIN_LOT_WIDTH = 3;
export const MIN_DISTRICTS = 6;
export const MAX_DISTRICTS = 10;
export const MIN_LOTS = 4000;
export const MAX_LOTS = 6000;
/** Distance between water samples along a street. */
const WATER_STEP = 5;
/** Nodes a bridge end must reach, within as many hops, without the bridge. */
const BRIDGE_REACH = 6;
/** Shared lot boundaries may overlap by this much. */
export const OVERLAP_TOLERANCE = 0.05;
/** Two streets closer than this without a shared node count as touching. */
const TOUCH_TOLERANCE = 0.01;
export const GRID_CELL = 50;

export function validateCity(city: City, options: ValidateOptions = {}): CityProblem[] {
  const report = new Report(options.limit ?? 50);
  checkReferences(city, report);
  if (report.count('references') > 0) {
    return report.problems();
  }
  const run = (check: CityCheck): boolean =>
    options.checks === undefined || options.checks.includes(check);
  const streets = run('planar') ? new EdgeGrid(city) : undefined;
  if (run('roadlab')) {
    checkRoadLab(city, report);
  }
  if (run('connected')) {
    checkConnected(city, report);
  }
  if (run('planar') && streets !== undefined) {
    checkPlanar(city, streets, report);
  }
  if (run('bridge-ends')) {
    checkBridgeEnds(city, report);
  }
  if (run('sliver-edge')) {
    checkSlivers(city, report);
  }
  if (run('lot-touches-street')) {
    checkLotsTouchStreets(city, report);
  }
  if (run('lot-overlap')) {
    checkLotOverlap(city, report);
  }
  if (run('lot-shape')) {
    checkLotShape(city, report);
  }
  if (run('districts')) {
    checkDistricts(city, report);
  }
  if (run('scale')) {
    checkScale(city, report);
  }
  if (run('zones')) {
    checkZones(city, report);
  }
  if (run('network')) {
    checkNetwork(city, report);
  }
  if (run('coverage')) {
    checkCoverage(city, report);
  }
  return report.problems();
}

/** Collects problems, keeping the first `limit` per check. */
export class Report {
  private readonly kept: CityProblem[] = [];
  private readonly counts = new Map<CityCheck, number>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  add(check: CityCheck, message: string, x?: number, y?: number): void {
    this.push(x === undefined || y === undefined ? { check, message } : { check, message, x, y });
  }

  /** Road Lab problems are never cut: each is a place the generator has to fix. */
  push(problem: CityProblem): void {
    if (problem.check === 'roadlab') {
      this.kept.push(problem);
      return;
    }
    const count = (this.counts.get(problem.check) ?? 0) + 1;
    this.counts.set(problem.check, count);
    if (count <= this.limit) {
      this.kept.push(problem);
    }
  }

  count(check: CityCheck): number {
    return this.counts.get(check) ?? 0;
  }

  problems(): CityProblem[] {
    const out = [...this.kept];
    for (const [check, count] of this.counts) {
      if (count > this.limit) {
        out.push({ check, message: `and ${String(count - this.limit)} more` });
      }
    }
    return out;
  }
}

// references

function checkReferences(city: City, report: Report): void {
  const bad = (message: string, x?: number, y?: number): void => {
    report.add('references', message, x, y);
  };
  const { terrain, nodes, edges, blocks, lots, districts, centres } = city;
  if (!(city.size > 0)) {
    bad(`size ${String(city.size)} is not positive`);
  }
  if (terrain.samples < 2 || terrain.heights.length !== terrain.samples ** 2) {
    bad(`terrain has ${String(terrain.heights.length)} heights for ${String(terrain.samples)}²`);
  }
  sameLength(bad, 'nodes', [nodes.x, nodes.y, nodes.z]);
  sameLength(bad, 'edges', [edges.from, edges.to, edges.kind, edges.flags]);
  sameLength(bad, 'centres', [centres.x, centres.y, centres.age, centres.style]);
  const nodeCount = nodes.x.length;
  for (let n = 0; n < nodeCount; n++) {
    const x = nodes.x[n] ?? NaN;
    const y = nodes.y[n] ?? NaN;
    if (!(x >= 0 && x <= city.size && y >= 0 && y <= city.size) || !Number.isFinite(nodes.z[n])) {
      bad(`node ${String(n)} at (${fmt(x)}, ${fmt(y)}) is outside the city`, x, y);
    }
  }
  const knownFlags =
    StreetFlag.bridge |
    StreetFlag.path |
    StreetFlag.narrow |
    StreetFlag.depot |
    StreetFlag.oldPavement;
  for (let e = 0; e < edges.from.length; e++) {
    const a = edges.from[e] ?? -1;
    const b = edges.to[e] ?? -1;
    if (!inRange(a, nodeCount) || !inRange(b, nodeCount)) {
      bad(
        `edge ${String(e)} joins nodes ${String(a)}-${String(b)}, only ${String(nodeCount)} exist`,
      );
    }
    if ((edges.kind[e] ?? 0) > 4) {
      bad(`edge ${String(e)} has unknown kind ${String(edges.kind[e])}`);
    }
    if (((edges.flags[e] ?? 0) & ~knownFlags) !== 0) {
      bad(`edge ${String(e)} has unknown flags ${String(edges.flags[e])}`);
    }
  }
  const districtCount = districts.name.length;
  if (districts.labelX.length !== districtCount || districts.labelY.length !== districtCount) {
    bad(`districts: ${String(districtCount)} names but labels of other lengths`);
  }

  const blockCount = checkPolygons(bad, 'block', blocks.polygons);
  sameLength(bad, 'blocks', [blocks.kind, blocks.district], blockCount);
  for (let i = 0; i < blocks.kind.length; i++) {
    if ((blocks.kind[i] ?? 0) >= BLOCK_KIND_NAMES.length) {
      bad(`block ${String(i)} has unknown kind ${String(blocks.kind[i])}`);
    }
    if (!inRange(blocks.district[i] ?? -1, districtCount)) {
      bad(`block ${String(i)} is in district ${String(blocks.district[i])}`);
    }
  }

  const lotCount = checkPolygons(bad, 'lot', lots.polygons);
  sameLength(
    bad,
    'lots',
    [
      lots.block,
      lots.frontEdge,
      lots.district,
      lots.density,
      lots.accessibility,
      ...LAND_USES.map((use) => lots.uses[use]),
    ],
    lotCount,
  );
  for (let i = 0; i < lots.block.length; i++) {
    if (!inRange(lots.block[i] ?? -1, blockCount)) {
      bad(`lot ${String(i)} is in block ${String(lots.block[i])}`);
    }
  }
  for (let i = 0; i < lots.frontEdge.length; i++) {
    const front = lots.frontEdge[i] ?? -1;
    if (!inRange(front, edges.from.length)) {
      bad(`lot ${String(i)} fronts edge ${String(front)}`);
    } else if (((edges.flags[front] ?? 0) & StreetFlag.depot) !== 0) {
      bad(`lot ${String(i)} fronts edge ${String(front)}, a depot's road`);
    }
  }
  for (let i = 0; i < lots.district.length; i++) {
    if (!inRange(lots.district[i] ?? -1, districtCount)) {
      bad(`lot ${String(i)} is in district ${String(lots.district[i])}`);
    }
  }
  for (const [name, values] of [
    ['density', lots.density],
    ['accessibility', lots.accessibility],
  ] as const) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i] ?? NaN;
      if (!(v >= 0 && v <= 1)) {
        bad(`lot ${String(i)} has ${name} ${String(v)}, expected 0 to 1`);
      }
    }
  }
  for (const use of LAND_USES) {
    const values = lots.uses[use];
    for (let i = 0; i < values.length; i++) {
      const v = values[i] ?? NaN;
      if (!(v >= 0) || !Number.isFinite(v)) {
        bad(`lot ${String(i)} has ${use} ${String(v)}`);
      }
    }
  }
}

/** Checks a CSR polygon list and returns its polygon count. */
function checkPolygons(
  bad: (message: string, x?: number, y?: number) => void,
  what: string,
  polygons: Polygons,
): number {
  const { start, x, y } = polygons;
  if (start.length === 0 || start[0] !== 0) {
    bad(`${what} polygons: start must begin with 0`);
    return 0;
  }
  const count = polygonCount(polygons);
  if (start[count] !== x.length || x.length !== y.length) {
    bad(
      `${what} polygons: start ends at ${String(start[count])} for ${String(x.length)} x and ${String(y.length)} y`,
    );
  }
  for (let i = 0; i < count; i++) {
    const [begin, end] = polygonRange(polygons, i);
    if (end - begin < 3) {
      bad(`${what} ${String(i)} has ${String(end - begin)} vertices`);
      continue;
    }
    for (let v = begin; v < end; v++) {
      if (!Number.isFinite(x[v]) || !Number.isFinite(y[v])) {
        bad(`${what} ${String(i)} has a vertex that isn't a number`);
        break;
      }
    }
  }
  return count;
}

function sameLength(
  bad: (message: string) => void,
  what: string,
  arrays: readonly ArrayLike<number>[],
  expected = arrays[0]?.length ?? 0,
): void {
  const lengths = arrays.map((a) => a.length);
  if (lengths.some((length) => length !== expected)) {
    bad(`${what}: arrays have lengths ${lengths.join(', ')}, expected ${String(expected)}`);
  }
}

// roadlab

/**
 * The rules Road Lab's layout finds broken: roads too close or overlapping,
 * approaches under 15° apart, bends too tight for the width, grades and so on.
 * Each keeps Road Lab's message, so the same rule groups across a city.
 */
function checkRoadLab(city: City, report: Report): void {
  let problems;
  try {
    problems = cityRoadProblems(city);
  } catch (error) {
    report.add(
      'roadlab',
      `layout failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  const { from, to } = city.edges;
  for (const problem of problems) {
    const places: CityPlace[] = [
      ...problem.nodes.map((n): CityPlace => {
        const [x, y] = nodeAt(city, n);
        return { kind: 'node', id: n, x, y };
      }),
      ...problem.roads.map((e): CityPlace => {
        const [ax, ay] = nodeAt(city, from[e] ?? 0);
        const [bx, by] = nodeAt(city, to[e] ?? 0);
        return { kind: 'road', id: e, x: (ax + bx) / 2, y: (ay + by) / 2 };
      }),
    ];
    const first = places[0];
    report.push({
      check: 'roadlab',
      message: problem.message,
      ...(first !== undefined && { x: first.x, y: first.y }),
      places,
    });
  }
}

// connected

function checkConnected(city: City, report: Report): void {
  const nodeCount = city.nodes.x.length;
  const walking = components(city, true);
  for (let n = 0; n < nodeCount; n++) {
    if (walking.used[n] === 0) {
      report.add('connected', `node ${String(n)} has no street`, ...nodeAt(city, n));
    }
  }
  const mainSize = walking.parts[0]?.size ?? 0;
  for (const part of walking.parts.slice(1)) {
    report.add(
      'connected',
      `street graph: ${String(part.size)} nodes cut off from the main ${String(mainSize)}`,
      ...nodeAt(city, part.node),
    );
  }
  // Without stairs, only parts that walkers can reach are news: the rest is reported above.
  const mainRoot = walking.sets.find(walking.parts[0]?.node ?? 0);
  const driving = components(city, false);
  const drivingMain = driving.parts[0]?.size ?? 0;
  for (const part of driving.parts.slice(1)) {
    if (walking.sets.find(part.node) === mainRoot) {
      report.add(
        'connected',
        `graph without stairs: ${String(part.size)} nodes cut off from the main ${String(drivingMain)}`,
        ...nodeAt(city, part.node),
      );
    }
  }
}

/** Connected parts of the street graph, largest first, over nodes with a street. */
function components(
  city: City,
  stairs: boolean,
): { sets: UnionFind; used: Uint8Array; parts: { size: number; node: number }[] } {
  const { from, to, flags } = city.edges;
  const nodeCount = city.nodes.x.length;
  const sets = new UnionFind(nodeCount);
  const used = new Uint8Array(nodeCount);
  for (let e = 0; e < from.length; e++) {
    if (!stairs && ((flags[e] ?? 0) & StreetFlag.path) !== 0) {
      continue;
    }
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    used[a] = 1;
    used[b] = 1;
    sets.union(a, b);
  }
  const sizes = new Map<number, { size: number; node: number }>();
  for (let n = 0; n < nodeCount; n++) {
    if (used[n] === 0) {
      continue;
    }
    const root = sets.find(n);
    const entry = sizes.get(root);
    if (entry === undefined) {
      sizes.set(root, { size: 1, node: n });
    } else {
      entry.size++;
    }
  }
  const parts = [...sizes.values()].sort((a, b) => b.size - a.size || a.node - b.node);
  return { sets, used, parts };
}

class UnionFind {
  private readonly parent: Int32Array;

  constructor(count: number) {
    this.parent = Int32Array.from({ length: count }, (_, i) => i);
  }

  find(i: number): number {
    let root = i;
    while ((this.parent[root] ?? root) !== root) {
      root = this.parent[root] ?? root;
    }
    let node = i;
    while (node !== root) {
      const next = this.parent[node] ?? root;
      this.parent[node] = root;
      node = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    this.parent[this.find(a)] = this.find(b);
  }
}

// planar

function checkPlanar(city: City, streets: EdgeGrid, report: Report): void {
  const { from, to } = city.edges;
  for (let e = 0; e < from.length; e++) {
    const [ax, ay, bx, by] = streets.segment(e);
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    streets.grid.query(
      Math.min(ax, bx),
      Math.min(ay, by),
      Math.max(ax, bx),
      Math.max(ay, by),
      (f) => {
        if (f <= e) {
          return;
        }
        const c = from[f] ?? 0;
        const d = to[f] ?? 0;
        if (c === a || c === b || d === a || d === b) {
          return; // Meeting at a node; overlap along a shared node is the angle check's job.
        }
        const [cx, cy, dx, dy] = streets.segment(f);
        if (segmentDistance(ax, ay, bx, by, cx, cy, dx, dy) <= TOUCH_TOLERANCE) {
          const [x, y] = crossingPoint(ax, ay, bx, by, cx, cy, dx, dy);
          report.add('planar', `edges ${String(e)} and ${String(f)} cross without a node`, x, y);
        }
      },
    );
  }
}

// bridge-ends

function checkBridgeEnds(city: City, report: Report): void {
  const { from, to, flags } = city.edges;
  const { x, y } = city.nodes;
  const around: number[][] = Array.from({ length: x.length }, () => []);
  for (let e = 0; e < from.length; e++) {
    around[from[e] ?? 0]?.push(e);
    around[to[e] ?? 0]?.push(e);
  }
  for (let e = 0; e < from.length; e++) {
    if (((flags[e] ?? 0) & StreetFlag.bridge) !== 0) {
      for (const n of [from[e] ?? 0, to[e] ?? 0]) {
        if (!leadsOn(around, from, to, n, e)) {
          const [px, py] = nodeAt(city, n);
          report.add('bridge-ends', `bridge ${String(e)} leads nowhere`, px, py);
        }
      }
    }
    const ax = x[from[e] ?? 0] ?? 0;
    const ay = y[from[e] ?? 0] ?? 0;
    const bx = x[to[e] ?? 0] ?? 0;
    const by = y[to[e] ?? 0] ?? 0;
    if (((flags[e] ?? 0) & StreetFlag.bridge) !== 0) {
      for (const [px, py] of [
        [ax, ay],
        [bx, by],
      ] as const) {
        if (isWater(city, px, py)) {
          report.add('bridge-ends', `bridge ${String(e)} ends in water`, px, py);
        }
      }
      continue;
    }
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / WATER_STEP));
    for (let s = 0; s <= steps; s++) {
      const px = ax + ((bx - ax) * s) / steps;
      const py = ay + ((by - ay) * s) / steps;
      if (isWater(city, px, py)) {
        report.add(
          'bridge-ends',
          `edge ${String(e)} runs through water and isn't a bridge`,
          px,
          py,
        );
        break;
      }
    }
  }
}

// network

/**
 * Main roads (avenue and up) form one network, and neighbouring districts
 * are joined along it without an absurd detour: the player plans transit on
 * top of a road network that is already there.
 */
function checkNetwork(city: City, report: Report): void {
  const streets = { nodes: city.nodes, edges: city.edges };
  const around = adjacency(city.edges, city.nodes.x.length);
  const parts = majorComponents(streets, around).count;
  if (parts > 1) {
    report.add('network', `main roads fall into ${String(parts)} separate networks`);
  }
  const onMain = (n: number): boolean => (around[n] ?? []).some((e) => isMajor(streets, e));
  const length = (e: number): number => {
    const [ax, ay] = nodeAt(city, city.edges.from[e] ?? 0);
    const [bx, by] = nodeAt(city, city.edges.to[e] ?? 0);
    return isMajor(streets, e) ? Math.hypot(bx - ax, by - ay) : Infinity;
  };
  const { labelX, labelY, name } = city.districts;
  const anchors = name.map((_, d) => nearestNode(streets, labelX[d] ?? 0, labelY[d] ?? 0, onMain));
  anchors.forEach((a, i) => {
    if (a.node < 0) {
      return;
    }
    const dist = shortestPaths(streets, around, [a.node], length).dist;
    for (let j = i + 1; j < anchors.length; j++) {
      const b = anchors[j];
      const straight = Math.hypot(
        (labelX[i] ?? 0) - (labelX[j] ?? 0),
        (labelY[i] ?? 0) - (labelY[j] ?? 0),
      );
      if (b === undefined || b.node < 0 || straight > NEIGHBOUR_RANGE) {
        continue;
      }
      const road = a.d + (dist[b.node] ?? Infinity) + b.d;
      if (!Number.isFinite(road)) {
        report.add('network', `no main road joins ${name[i] ?? ''} and ${name[j] ?? ''}`);
      } else if (road > straight * MAX_DETOUR) {
        report.add(
          'network',
          `${name[i] ?? ''} to ${name[j] ?? ''} is ${(road / straight).toFixed(1)}x the straight line by main road`,
          labelX[i],
          labelY[i],
        );
      }
    }
  });
}

/**
 * True when the streets past a bridge end reach a few junctions without
 * crossing back: a bridge must carry on into the network, not stop at the bank.
 */
function leadsOn(
  around: readonly (readonly number[])[],
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  start: number,
  bridge: number,
): boolean {
  const seen = new Set([start]);
  let frontier = [start];
  for (let hop = 0; hop < BRIDGE_REACH && seen.size < BRIDGE_REACH; hop++) {
    const next: number[] = [];
    for (const n of frontier) {
      for (const e of around[n] ?? []) {
        const o = from[e] === n ? (to[e] ?? 0) : (from[e] ?? 0);
        if (e !== bridge && !seen.has(o)) {
          seen.add(o);
          next.push(o);
        }
      }
    }
    frontier = next;
  }
  return seen.size >= BRIDGE_REACH;
}

// sliver-edge

/** Loops and twin edges; short edges and tight angles are Road Lab's to judge. */
function checkSlivers(city: City, report: Report): void {
  const { from, to } = city.edges;
  const seen = new Map<string, number>();
  for (let e = 0; e < from.length; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    const [ax, ay] = nodeAt(city, a);
    if (a === b) {
      report.add('sliver-edge', `edge ${String(e)} is a loop on node ${String(a)}`, ax, ay);
      continue;
    }
    const key = a < b ? `${String(a)}-${String(b)}` : `${String(b)}-${String(a)}`;
    const twin = seen.get(key);
    if (twin !== undefined) {
      report.add(
        'sliver-edge',
        `edges ${String(twin)} and ${String(e)} join the same nodes`,
        ax,
        ay,
      );
    }
    seen.set(key, e);
  }
}

// lot-touches-street

// lot-overlap

// lot-shape

// districts

// coverage

// scale

// zones

// spatial index

// geometry; rings are flat [x0, y0, x1, y1, ...]
