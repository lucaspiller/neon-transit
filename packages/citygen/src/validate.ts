import type { City, Polygons } from '@neon-transit/core';
import { createFields, MAX_BUILD_SLOPE } from './fields.ts';
import {
  adjacency,
  isMajor,
  majorComponents,
  MAX_DETOUR,
  nearestNode,
  NEIGHBOUR_RANGE,
  shortestPaths,
} from './network.ts';
import {
  BLOCK_KIND_NAMES,
  BlockKind,
  isWater,
  LAND_USES,
  polygonCount,
  polygonRange,
  STREET_WIDTH,
  StreetFlag,
} from '@neon-transit/core';

/**
 * Checks a generated city against the data contract and the plan's rules
 * ("the street graph is connected, every lot touches a street, no lots
 * overlap, no sliver edges, every bridge lands at both ends"). Pure: runs in
 * Node, a worker or a test. Used by `yarn citycheck` over many seeds.
 */

export const CITY_CHECKS = [
  'references',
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

export interface CityProblem {
  readonly check: CityCheck;
  readonly message: string;
  /** Where on the map, when the problem has a place. */
  readonly x?: number;
  readonly y?: number;
}

export interface ValidateOptions {
  /** Only run these checks. `references` always runs: the others index by it. */
  readonly checks?: readonly CityCheck[];
  /** Problems kept per check; the rest are counted in one closing problem. */
  readonly limit?: number;
}

export const MIN_EDGE_LENGTH = 6;
export const MIN_EDGE_ANGLE_DEGREES = 15;
/** Lots must reach within this of their front street's kerb. */
export const FRONT_SLACK = 1.5;
/** A lot may come this far into a street's half width before it intrudes. */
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
const OVERLAP_TOLERANCE = 0.05;
/** Two streets closer than this without a shared node count as touching. */
const TOUCH_TOLERANCE = 0.01;
const GRID_CELL = 50;

export function validateCity(city: City, options: ValidateOptions = {}): CityProblem[] {
  const report = new Report(options.limit ?? 50);
  checkReferences(city, report);
  if (report.count('references') > 0) {
    return report.problems();
  }
  const run = (check: CityCheck): boolean =>
    options.checks === undefined || options.checks.includes(check);
  const streets = run('planar') || run('lot-touches-street') ? new EdgeGrid(city) : undefined;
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
  if (run('lot-touches-street') && streets !== undefined) {
    checkLotsTouchStreets(city, streets, report);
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
class Report {
  private readonly kept: CityProblem[] = [];
  private readonly counts = new Map<CityCheck, number>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  add(check: CityCheck, message: string, x?: number, y?: number): void {
    const count = (this.counts.get(check) ?? 0) + 1;
    this.counts.set(check, count);
    if (count <= this.limit) {
      this.kept.push(
        x === undefined || y === undefined ? { check, message } : { check, message, x, y },
      );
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
  const knownFlags = StreetFlag.bridge | StreetFlag.stairs | StreetFlag.narrow;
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
    if (!inRange(lots.frontEdge[i] ?? -1, edges.from.length)) {
      bad(`lot ${String(i)} fronts edge ${String(lots.frontEdge[i])}`);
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
    if (!stairs && ((flags[e] ?? 0) & StreetFlag.stairs) !== 0) {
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

function checkSlivers(city: City, report: Report): void {
  const { from, to } = city.edges;
  const { x, y } = city.nodes;
  const seen = new Map<string, number>();
  const around: number[][] = Array.from({ length: x.length }, () => []);
  for (let e = 0; e < from.length; e++) {
    const a = from[e] ?? 0;
    const b = to[e] ?? 0;
    const ax = x[a] ?? 0;
    const ay = y[a] ?? 0;
    const bx = x[b] ?? 0;
    const by = y[b] ?? 0;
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
    const length = Math.hypot(bx - ax, by - ay);
    if (length < MIN_EDGE_LENGTH) {
      report.add(
        'sliver-edge',
        `edge ${String(e)} is ${length.toFixed(1)} m long`,
        (ax + bx) / 2,
        (ay + by) / 2,
      );
    }
    around[a]?.push(Math.atan2(by - ay, bx - ax));
    around[b]?.push(Math.atan2(ay - by, ax - bx));
  }
  const minAngle = (MIN_EDGE_ANGLE_DEGREES * Math.PI) / 180;
  for (let n = 0; n < around.length; n++) {
    const angles = (around[n] ?? []).sort((p, q) => p - q);
    if (angles.length < 2) {
      continue;
    }
    let smallest = Infinity;
    for (let i = 0; i < angles.length; i++) {
      const next = i + 1 < angles.length ? (angles[i + 1] ?? 0) : (angles[0] ?? 0) + 2 * Math.PI;
      smallest = Math.min(smallest, next - (angles[i] ?? 0));
    }
    if (smallest < minAngle) {
      report.add(
        'sliver-edge',
        `node ${String(n)} has streets ${((smallest * 180) / Math.PI).toFixed(1)}° apart`,
        ...nodeAt(city, n),
      );
    }
  }
}

// lot-touches-street

function checkLotsTouchStreets(city: City, streets: EdgeGrid, report: Report): void {
  const { lots, edges } = city;
  const reach = Math.max(...Object.values(STREET_WIDTH)) / 2;
  for (let lot = 0; lot < polygonCount(lots.polygons); lot++) {
    const ring = ringOf(lots.polygons, lot);
    const front = lots.frontEdge[lot] ?? 0;
    const [fx0, fy0, fx1, fy1] = streets.segment(front);
    const half = halfWidth(edges.kind[front] ?? 0);
    const gap = polygonSegmentDistance(ring, fx0, fy0, fx1, fy1);
    const [cx, cy] = ringCentre(ring);
    if (gap > half + FRONT_SLACK) {
      report.add(
        'lot-touches-street',
        `lot ${String(lot)} is ${(gap - half).toFixed(1)} m from the kerb of its front edge ${String(front)}`,
        cx,
        cy,
      );
    }
    const [minX, minY, maxX, maxY] = ringBounds(ring);
    let intruded = false;
    streets.grid.query(minX - reach, minY - reach, maxX + reach, maxY + reach, (e) => {
      if (intruded) {
        return;
      }
      const [ax, ay, bx, by] = streets.segment(e);
      const limit = halfWidth(edges.kind[e] ?? 0) - KERB_SLACK;
      // Boxes further apart than the limit: the shapes are too.
      if (
        Math.min(ax, bx) >= maxX + limit ||
        Math.max(ax, bx) <= minX - limit ||
        Math.min(ay, by) >= maxY + limit ||
        Math.max(ay, by) <= minY - limit
      ) {
        return;
      }
      const d = polygonSegmentDistance(ring, ax, ay, bx, by);
      if (d < limit) {
        intruded = true;
        report.add(
          'lot-touches-street',
          `lot ${String(lot)} reaches ${(limit + KERB_SLACK - d).toFixed(1)} m into edge ${String(e)}`,
          cx,
          cy,
        );
      }
    });
  }
}

// lot-overlap

function checkLotOverlap(city: City, report: Report): void {
  const { polygons } = city.lots;
  const count = polygonCount(polygons);
  const grid = new Grid(city.size, count);
  const rings: number[][] = [];
  for (let lot = 0; lot < count; lot++) {
    const ring = ringOf(polygons, lot);
    rings.push(ring);
    grid.insert(lot, ...ringBounds(ring));
  }
  for (let lot = 0; lot < count; lot++) {
    const ring = rings[lot] ?? [];
    grid.query(...ringBounds(ring), (other) => {
      if (other > lot && convexOverlap(ring, rings[other] ?? [], OVERLAP_TOLERANCE)) {
        report.add(
          'lot-overlap',
          `lots ${String(lot)} and ${String(other)} overlap`,
          ...ringCentre(ring),
        );
      }
    });
  }
}

// lot-shape

function checkLotShape(city: City, report: Report): void {
  const { polygons } = city.lots;
  for (let lot = 0; lot < polygonCount(polygons); lot++) {
    const ring = ringOf(polygons, lot);
    const [cx, cy] = ringCentre(ring);
    const bad = (message: string): void => {
      report.add('lot-shape', `lot ${String(lot)} ${message}`, cx, cy);
    };
    const area = signedArea(ring);
    if (area <= 0) {
      bad('is clockwise or empty');
      continue;
    }
    if (!isConvex(ring)) {
      bad('is not convex');
    }
    if (area < MIN_LOT_AREA) {
      bad(`has ${area.toFixed(0)} m², under ${String(MIN_LOT_AREA)}`);
    }
    const width = area / longestSide(ring);
    if (width < MIN_LOT_WIDTH) {
      bad(`is ${width.toFixed(1)} m wide, under ${String(MIN_LOT_WIDTH)}`);
    }
    let wet = isWater(city, cx, cy);
    for (let i = 0; i < ring.length && !wet; i += 2) {
      wet = isWater(city, ring[i] ?? 0, ring[i + 1] ?? 0);
    }
    if (wet) {
      bad('is on water');
    }
  }
}

// districts

function checkDistricts(city: City, report: Report): void {
  const { name } = city.districts;
  if (name.length < MIN_DISTRICTS || name.length > MAX_DISTRICTS) {
    report.add(
      'districts',
      `${String(name.length)} districts, expected ${String(MIN_DISTRICTS)} to ${String(MAX_DISTRICTS)}`,
    );
  }
  const blocks = new Int32Array(name.length);
  for (const d of city.blocks.district) {
    blocks[d] = (blocks[d] ?? 0) + 1;
  }
  const names = new Set<string>();
  for (let d = 0; d < name.length; d++) {
    const label = name[d] ?? '';
    const at = [city.districts.labelX[d] ?? 0, city.districts.labelY[d] ?? 0] as const;
    if (blocks[d] === 0) {
      report.add('districts', `district ${String(d)} "${label}" has no blocks`, ...at);
    }
    if (label.trim() === '') {
      report.add('districts', `district ${String(d)} has no name`, ...at);
    } else if (names.has(label)) {
      report.add('districts', `district name "${label}" is used twice`, ...at);
    }
    names.add(label);
  }
}

// coverage

/** Grid cell for the coverage check, metres. */
const COVER_CELL = 10;
/** Land further than this from every street, by grid steps, is left out. */
const COVER_REACH = 150;
/** Share of buildable land that may be left out. The worst of 200 seeds is 0.04. */
const MAX_LEFT_OUT = 0.08;

/**
 * Buildable land (dry, not too steep, not the airport) is near a street:
 * growth that stalls leaves holes in the city nobody could live in or serve.
 */
function checkCoverage(city: City, report: Report): void {
  const n = Math.ceil(city.size / COVER_CELL);
  const dist = new Float32Array(n * n).fill(Infinity);
  const queue: number[] = [];
  const { from, to } = city.edges;
  for (let e = 0; e < from.length; e++) {
    const [ax, ay] = nodeAt(city, from[e] ?? 0);
    const [bx, by] = nodeAt(city, to[e] ?? 0);
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (COVER_CELL / 2)));
    for (let s = 0; s <= steps; s++) {
      const i = Math.floor((ax + ((bx - ax) * s) / steps) / COVER_CELL);
      const j = Math.floor((ay + ((by - ay) * s) / steps) / COVER_CELL);
      if (i >= 0 && j >= 0 && i < n && j < n && dist[j * n + i] !== 0) {
        dist[j * n + i] = 0;
        queue.push(j * n + i);
      }
    }
  }
  // Breadth first: every cell gets its grid distance to the nearest street.
  // for-of sees the cells pushed while it runs.
  for (const c of queue) {
    const i = c % n;
    const j = Math.floor(c / n);
    const d = (dist[c] ?? 0) + COVER_CELL;
    for (const [a, b] of [
      [i + 1, j],
      [i - 1, j],
      [i, j + 1],
      [i, j - 1],
    ] as const) {
      if (a >= 0 && b >= 0 && a < n && b < n && (dist[b * n + a] ?? 0) > d) {
        dist[b * n + a] = d;
        queue.push(b * n + a);
      }
    }
  }
  const fields = createFields(city.terrain.heights, city.terrain.samples, city.size);
  const airports: { ring: number[]; box: [number, number, number, number] }[] = [];
  city.blocks.kind.forEach((k, b) => {
    if (k === BlockKind.airport) {
      const ring = ringOf(city.blocks.polygons, b);
      airports.push({ ring, box: ringBounds(ring) });
    }
  });
  let land = 0;
  let out = 0;
  let worst: [number, number] | undefined;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * COVER_CELL;
      const y = (j + 0.5) * COVER_CELL;
      if (
        fields.water(x, y) ||
        fields.slope(x, y) > MAX_BUILD_SLOPE ||
        airports.some(
          ({ ring, box: [x0, y0, x1, y1] }) =>
            x >= x0 && x <= x1 && y >= y0 && y <= y1 && pointInRing(ring, x, y),
        )
      ) {
        continue;
      }
      land++;
      if ((dist[j * n + i] ?? 0) > COVER_REACH) {
        out++;
        worst ??= [x, y];
      }
    }
  }
  if (land > 0 && out / land > MAX_LEFT_OUT) {
    report.add(
      'coverage',
      `${((out / land) * 100).toFixed(1)}% of buildable land is over ${String(COVER_REACH)} m from a street`,
      worst?.[0],
      worst?.[1],
    );
  }
}

// scale

function checkScale(city: City, report: Report): void {
  const lots = polygonCount(city.lots.polygons);
  if (lots < MIN_LOTS || lots > MAX_LOTS) {
    report.add(
      'scale',
      `${String(lots)} lots, expected ${String(MIN_LOTS)} to ${String(MAX_LOTS)}`,
    );
  }
}

// zones

/**
 * One airport with a terminal (travellers as retail) and hangars (industry),
 * parks open to visitors (leisure), and industrial jobs somewhere.
 */
function checkZones(city: City, report: Report): void {
  const { kind } = city.blocks;
  const airports: number[] = [];
  kind.forEach((k, b) => {
    if (k === BlockKind.airport) {
      airports.push(b);
    }
  });
  if (airports.length !== 1) {
    report.add('zones', `${String(airports.length)} airports, expected 1`);
  }
  const sum = (use: (typeof LAND_USES)[number], on: (k: number) => boolean): number => {
    let total = 0;
    city.lots.block.forEach((b, i) => {
      if (on(kind[b] ?? 0)) {
        total += city.lots.uses[use][i] ?? 0;
      }
    });
    return total;
  };
  const airport = (k: number): boolean => k === BlockKind.airport;
  if (airports.length === 1 && (sum('retail', airport) <= 0 || sum('industry', airport) <= 0)) {
    report.add('zones', 'the airport needs a terminal (retail) and hangars (industry)');
  }
  if (sum('leisure', (k) => k === BlockKind.park) <= 0) {
    report.add('zones', 'no park lot has leisure capacity');
  }
  if (sum('industry', (k) => k === BlockKind.built) <= 0) {
    report.add('zones', 'no industrial jobs outside the airport');
  }
}

// spatial index

/** Uniform grid over the city square; items outside are clamped to the border cells. */
class Grid {
  private readonly side: number;
  private readonly cell: number;
  private readonly cells: number[][];
  private readonly stamp: Int32Array;
  private queryId = 0;

  constructor(size: number, items: number) {
    this.side = Math.max(1, Math.ceil(size / GRID_CELL));
    this.cell = size / this.side;
    this.cells = Array.from({ length: this.side * this.side }, () => []);
    this.stamp = new Int32Array(items);
  }

  insert(id: number, minX: number, minY: number, maxX: number, maxY: number): void {
    this.forCells(minX, minY, maxX, maxY, (cell) => cell.push(id));
  }

  /** Visits each item whose cells meet the box once. */
  query(minX: number, minY: number, maxX: number, maxY: number, visit: (id: number) => void): void {
    const id = ++this.queryId;
    this.forCells(minX, minY, maxX, maxY, (cell) => {
      for (const item of cell) {
        if (this.stamp[item] !== id) {
          this.stamp[item] = id;
          visit(item);
        }
      }
    });
  }

  private forCells(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    use: (cell: number[]) => void,
  ): void {
    const clamp = (v: number): number =>
      Math.min(this.side - 1, Math.max(0, Math.floor(v / this.cell)));
    for (let j = clamp(minY); j <= clamp(maxY); j++) {
      for (let i = clamp(minX); i <= clamp(maxX); i++) {
        const cell = this.cells[j * this.side + i];
        if (cell !== undefined) {
          use(cell);
        }
      }
    }
  }
}

/** Street edges as segments in a grid. */
class EdgeGrid {
  readonly grid: Grid;
  private readonly coords: Float64Array;

  constructor(city: City) {
    const { from, to } = city.edges;
    const { x, y } = city.nodes;
    this.grid = new Grid(city.size, from.length);
    this.coords = new Float64Array(from.length * 4);
    for (let e = 0; e < from.length; e++) {
      const ax = x[from[e] ?? 0] ?? 0;
      const ay = y[from[e] ?? 0] ?? 0;
      const bx = x[to[e] ?? 0] ?? 0;
      const by = y[to[e] ?? 0] ?? 0;
      this.coords.set([ax, ay, bx, by], e * 4);
      this.grid.insert(e, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
    }
  }

  segment(e: number): [number, number, number, number] {
    const c = this.coords;
    return [c[e * 4] ?? 0, c[e * 4 + 1] ?? 0, c[e * 4 + 2] ?? 0, c[e * 4 + 3] ?? 0];
  }
}

// geometry; rings are flat [x0, y0, x1, y1, ...]

function ringOf(polygons: Polygons, i: number): number[] {
  const [begin, end] = polygonRange(polygons, i);
  const ring: number[] = [];
  for (let v = begin; v < end; v++) {
    ring.push(polygons.x[v] ?? 0, polygons.y[v] ?? 0);
  }
  return ring;
}

function signedArea(ring: readonly number[]): number {
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum +=
      (ring[i * 2] ?? 0) * (ring[j * 2 + 1] ?? 0) - (ring[j * 2] ?? 0) * (ring[i * 2 + 1] ?? 0);
  }
  return sum / 2;
}

/** Vertex average: inside a convex ring and good enough to point at. */
function ringCentre(ring: readonly number[]): [number, number] {
  let sx = 0;
  let sy = 0;
  const n = Math.max(1, ring.length / 2);
  for (let i = 0; i < ring.length; i += 2) {
    sx += ring[i] ?? 0;
    sy += ring[i + 1] ?? 0;
  }
  return [sx / n, sy / n];
}

function ringBounds(ring: readonly number[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i] ?? 0;
    const y = ring[i + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

function longestSide(ring: readonly number[]): number {
  const n = ring.length / 2;
  let longest = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    longest = Math.max(
      longest,
      Math.hypot(
        (ring[j * 2] ?? 0) - (ring[i * 2] ?? 0),
        (ring[j * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0),
      ),
    );
  }
  return longest;
}

/** CCW and convex; straight-through vertices are allowed. */
function isConvex(ring: readonly number[]): boolean {
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const k = (i + 2) % n;
    const cross = orient(
      ring[i * 2] ?? 0,
      ring[i * 2 + 1] ?? 0,
      ring[j * 2] ?? 0,
      ring[j * 2 + 1] ?? 0,
      ring[k * 2] ?? 0,
      ring[k * 2 + 1] ?? 0,
    );
    if (cross < -1e-6) {
      return false;
    }
  }
  return true;
}

/** Separating axis test: true when the convex rings overlap by more than tolerance. */
function convexOverlap(a: readonly number[], b: readonly number[], tolerance: number): boolean {
  for (const ring of [a, b]) {
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ex = (ring[j * 2] ?? 0) - (ring[i * 2] ?? 0);
      const ey = (ring[j * 2 + 1] ?? 0) - (ring[i * 2 + 1] ?? 0);
      const length = Math.hypot(ex, ey);
      if (length === 0) {
        continue;
      }
      const nx = -ey / length;
      const ny = ex / length;
      const [aMin, aMax] = project(a, nx, ny);
      const [bMin, bMax] = project(b, nx, ny);
      if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= tolerance) {
        return false;
      }
    }
  }
  return true;
}

function project(ring: readonly number[], nx: number, ny: number): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const d = (ring[i] ?? 0) * nx + (ring[i + 1] ?? 0) * ny;
    min = Math.min(min, d);
    max = Math.max(max, d);
  }
  return [min, max];
}

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function segmentDistance(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  if (segmentsCross(ax, ay, bx, by, cx, cy, dx, dy)) {
    return 0;
  }
  return Math.min(
    pointSegmentDistance(ax, ay, cx, cy, dx, dy),
    pointSegmentDistance(bx, by, cx, cy, dx, dy),
    pointSegmentDistance(cx, cy, ax, ay, bx, by),
    pointSegmentDistance(dx, dy, ax, ay, bx, by),
  );
}

/** Where two touching segments meet, for pointing at; the nearest endpoint if they only touch. */
function crossingPoint(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): [number, number] {
  const denominator = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (denominator !== 0) {
    const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / denominator;
    if (t >= 0 && t <= 1) {
      return [ax + t * (bx - ax), ay + t * (by - ay)];
    }
  }
  return pointSegmentDistance(ax, ay, cx, cy, dx, dy) < pointSegmentDistance(bx, by, cx, cy, dx, dy)
    ? [ax, ay]
    : [bx, by];
}

/** 0 when the segment touches or enters the ring. */
function polygonSegmentDistance(
  ring: readonly number[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  if (pointInRing(ring, ax, ay) || pointInRing(ring, bx, by)) {
    return 0;
  }
  const n = ring.length / 2;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(
      best,
      segmentDistance(
        ring[i * 2] ?? 0,
        ring[i * 2 + 1] ?? 0,
        ring[j * 2] ?? 0,
        ring[j * 2 + 1] ?? 0,
        ax,
        ay,
        bx,
        by,
      ),
    );
  }
  return best;
}

function pointInRing(ring: readonly number[], x: number, y: number): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2] ?? 0;
    const yi = ring[i * 2 + 1] ?? 0;
    const xj = ring[j * 2] ?? 0;
    const yj = ring[j * 2 + 1] ?? 0;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function halfWidth(kind: number): number {
  return ((STREET_WIDTH[kind as keyof typeof STREET_WIDTH] as number | undefined) ?? 0) / 2;
}

function nodeAt(city: City, n: number): [number, number] {
  return [city.nodes.x[n] ?? 0, city.nodes.y[n] ?? 0];
}

function inRange(i: number, count: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < count;
}

function fmt(v: number): string {
  return Number.isFinite(v) ? v.toFixed(1) : String(v);
}
