import type { City, LandUse } from '@neon-transit/core';
import { frontSetback, LAND_USES, polygonRange } from '@neon-transit/core';
import type { RoadNetwork } from './network.ts';
import { DOOR_DETOUR, NEAREST_SHOPS, WALK_SPEED, ZONE_SIZE } from './tuning.ts';
import { walkState } from './walk-routes.ts';

const sharedZones = new WeakMap<City, Zones>();

/** The zones of `city`, whose network is `network`: built once and shared (they're never changed). */
export function zonesOf(city: City, network: RoadNetwork): Zones {
  let zones = sharedZones.get(city);
  if (zones === undefined) {
    zones = new Zones(city, network);
    sharedZones.set(city, zones);
  }
  return zones;
}

/**
 * Route zones: a grid of ZONE_SIZE cells, kept where there are lots. Each
 * zone has one node on the drivable network where its journeys join the
 * street graph; the walk between a door and that node is a timed leg.
 */
export class Zones {
  /** Cells per side of the grid. */
  readonly cols: number;
  readonly count: number;
  /** Per zone: its grid cell (row-major from the south-west) and its street node. */
  readonly cell: Int32Array;
  readonly node: Int32Array;
  /** Per grid cell: its zone, or -1. */
  readonly zoneOfCell: Int32Array;
  /** Per lot: centre and zone. */
  readonly lotX: Float64Array;
  readonly lotY: Float64Array;
  /**
   * Per lot: its door, where people come out and go in: just inside the
   * middle of the lot's side facing its street, where the building's front
   * is (see render-3d's fitLot), so nobody appears in a back yard.
   */
  readonly doorX: Float64Array;
  readonly doorY: Float64Array;
  readonly lotZone: Int32Array;
  /**
   * Per lot: the drivable street node its trips start from (the nearer end
   * of the street it fronts), and seconds to walk between it and the door.
   */
  readonly lotNode: Int32Array;
  readonly lotDoor: Float64Array;
  /**
   * Per lot, for walkers: the pavement in front of it, on its side of the
   * street it fronts, as the state (see walk-routes.ts) toward `lotNode`,
   * or -1 where it fronts no walkable street; metres along that state's
   * edge to the lot.
   */
  readonly frontState: Int32Array;
  readonly frontAlong: Float64Array;
  /** Per street node: the zone whose cell it's in, or -1. Trips end at the first node in their zone. */
  readonly nodeZone: Int32Array;
  /** Per zone: its street nodes (those with it as nodeZone), in order. */
  readonly zoneNodes: readonly Int32Array[];
  /** Per zone: street edges with kerb spaces in the zone's cell, nearest the node first. */
  readonly kerbEdges: readonly Int32Array[];
  /** Per zone: lots of each use with their capacity, for picking destinations. */
  readonly uses: Readonly<Record<LandUse, ZoneUse>>;
  /** Per zone: its lots' mean density, 0 (village) to 1 (old core); sets paid parking. */
  readonly density: Float32Array;
  /** Per zone: the nearest shops for daily goods. */
  readonly nearestShops: readonly Int32Array[];

  constructor(city: City, network: RoadNetwork) {
    const cols = Math.ceil(city.size / ZONE_SIZE);
    this.cols = cols;
    const lotCount = city.lots.block.length;
    this.lotX = new Float64Array(lotCount);
    this.lotY = new Float64Array(lotCount);
    const { polygons } = city.lots;
    for (let l = 0; l < lotCount; l++) {
      const [begin, end] = polygonRange(polygons, l);
      let sx = 0;
      let sy = 0;
      for (let v = begin; v < end; v++) {
        sx += polygons.x[v] ?? 0;
        sy += polygons.y[v] ?? 0;
      }
      const count = Math.max(end - begin, 1);
      this.lotX[l] = sx / count;
      this.lotY[l] = sy / count;
    }

    // Zones in cell order, so numbering is stable.
    const cellOf = (x: number, y: number): number => {
      const i = Math.min(Math.max(Math.floor(x / ZONE_SIZE), 0), cols - 1);
      const j = Math.min(Math.max(Math.floor(y / ZONE_SIZE), 0), cols - 1);
      return j * cols + i;
    };
    const lotCell = new Int32Array(lotCount);
    const hasLots = new Uint8Array(cols * cols);
    for (let l = 0; l < lotCount; l++) {
      const c = cellOf(this.lotX[l] ?? 0, this.lotY[l] ?? 0);
      lotCell[l] = c;
      hasLots[c] = 1;
    }
    this.zoneOfCell = new Int32Array(cols * cols).fill(-1);
    const cells: number[] = [];
    for (let c = 0; c < cols * cols; c++) {
      if (hasLots[c] === 1) {
        this.zoneOfCell[c] = cells.length;
        cells.push(c);
      }
    }
    this.count = cells.length;
    this.cell = Int32Array.from(cells);
    this.lotZone = Int32Array.from(lotCell, (c) => this.zoneOfCell[c] ?? 0);

    // Each zone's node: the drivable node nearest the middle of its lots.
    const zones = this.count;
    const meanX = new Float64Array(zones);
    const meanY = new Float64Array(zones);
    const lotsIn = new Int32Array(zones);
    for (let l = 0; l < lotCount; l++) {
      const z = this.lotZone[l] ?? 0;
      meanX[z] = (meanX[z] ?? 0) + (this.lotX[l] ?? 0);
      meanY[z] = (meanY[z] ?? 0) + (this.lotY[l] ?? 0);
      lotsIn[z] = (lotsIn[z] ?? 0) + 1;
    }
    this.density = new Float32Array(zones);
    for (let l = 0; l < lotCount; l++) {
      const z = this.lotZone[l] ?? 0;
      this.density[z] =
        (this.density[z] ?? 0) + (city.lots.density[l] ?? 0) / Math.max(lotsIn[z] ?? 0, 1);
    }
    const finder = new NodeFinder(network, cols, cellOf);
    this.node = new Int32Array(zones);
    for (let z = 0; z < zones; z++) {
      const n = Math.max(lotsIn[z] ?? 0, 1);
      meanX[z] = (meanX[z] ?? 0) / n;
      meanY[z] = (meanY[z] ?? 0) / n;
      this.node[z] = finder.nearest(meanX[z] ?? 0, meanY[z] ?? 0);
    }
    this.lotNode = new Int32Array(lotCount);
    this.lotDoor = new Float64Array(lotCount);
    const front = city.lots.frontEdge;
    for (let l = 0; l < lotCount; l++) {
      const lx = this.lotX[l] ?? 0;
      const ly = this.lotY[l] ?? 0;
      const e = front[l] ?? -1;
      let node = this.node[this.lotZone[l] ?? 0] ?? 0;
      let best = Math.hypot(lx - network.x(node), ly - network.y(node));
      if (e >= 0 && e < network.edgeCount) {
        for (const end of [network.tail[2 * e] ?? 0, network.head[2 * e] ?? 0]) {
          const d = Math.hypot(lx - network.x(end), ly - network.y(end));
          if (network.drivable[end] === 1 && d < best + 1e-9) {
            best = d;
            node = end;
          }
        }
      }
      this.lotNode[l] = node;
      this.lotDoor[l] = (best * DOOR_DETOUR) / WALK_SPEED;
    }
    this.doorX = Float64Array.from(this.lotX);
    this.doorY = Float64Array.from(this.lotY);
    for (let l = 0; l < lotCount; l++) {
      const e = front[l] ?? -1;
      if (e >= 0 && e < network.edgeCount) {
        const door = frontDoorOf(city, l, network, e, this.lotX[l] ?? 0, this.lotY[l] ?? 0);
        this.doorX[l] = door.x;
        this.doorY[l] = door.y;
      }
    }
    this.frontState = new Int32Array(lotCount).fill(-1);
    this.frontAlong = new Float64Array(lotCount);
    for (let l = 0; l < lotCount; l++) {
      const e = front[l] ?? -1;
      if (e < 0 || e >= network.edgeCount || (network.walkTime[2 * e] ?? Infinity) === Infinity) {
        continue;
      }
      const a = network.tail[2 * e] ?? 0;
      const b = network.head[2 * e] ?? 0;
      const dx = network.x(b) - network.x(a);
      const dy = network.y(b) - network.y(a);
      const span = Math.hypot(dx, dy);
      if (span === 0) {
        continue;
      }
      const px = (this.doorX[l] ?? 0) - network.x(a);
      const py = (this.doorY[l] ?? 0) - network.y(a);
      const t = Math.min(Math.max((px * dx + py * dy) / (span * span), 0), 1);
      const cross = dx * py - dy * px;
      // (-dy, dx) is left of a → b.
      const side = cross > 0 ? -1 : 1;
      const length = network.lengthOf(2 * e);
      const toHead = this.lotNode[l] === b || (this.lotNode[l] !== a && t > 0.5);
      this.frontState[l] = toHead ? walkState(2 * e, side) : walkState(2 * e + 1, -side);
      this.frontAlong[l] = (toHead ? t : 1 - t) * length;
    }
    this.nodeZone = Int32Array.from({ length: network.nodeCount }, (_, v) =>
      network.drivable[v] === 1 ? (this.zoneOfCell[cellOf(network.x(v), network.y(v))] ?? -1) : -1,
    );

    const inZone: number[][] = Array.from({ length: zones }, () => []);
    this.nodeZone.forEach((z, v) => {
      if (z >= 0) {
        inZone[z]?.push(v);
      }
    });
    this.zoneNodes = inZone.map((list) => Int32Array.from(list));

    // Kerbs by zone, nearest the zone's node first.
    const kerbs: { edge: number; d: number }[][] = Array.from({ length: zones }, () => []);
    for (let e = 0; e < network.edgeCount; e++) {
      if ((network.kerbSpaces[e] ?? 0) === 0) {
        continue;
      }
      const a = network.tail[2 * e] ?? 0;
      const b = network.head[2 * e] ?? 0;
      const mx = (network.x(a) + network.x(b)) / 2;
      const my = (network.y(a) + network.y(b)) / 2;
      const z = this.zoneOfCell[cellOf(mx, my)] ?? -1;
      if (z < 0) {
        continue;
      }
      const node = this.node[z] ?? 0;
      kerbs[z]?.push({ edge: e, d: Math.hypot(mx - network.x(node), my - network.y(node)) });
    }
    this.kerbEdges = kerbs.map((list) =>
      Int32Array.from(list.sort((p, q) => p.d - q.d || p.edge - q.edge).map((k) => k.edge)),
    );

    const uses = {} as Record<LandUse, ZoneUse>;
    for (const use of LAND_USES) {
      uses[use] = buildZoneUse(city.lots.uses[use], this.lotZone, zones);
    }
    this.uses = uses;

    // Daily goods: the few nearest shops to the middle of each zone, searched ring by ring of cells.
    const retail = city.lots.uses.retail;
    const shopsIn: number[][] = Array.from({ length: cols * cols }, () => []);
    for (let l = 0; l < lotCount; l++) {
      if ((retail[l] ?? 0) > 0) {
        shopsIn[lotCell[l] ?? 0]?.push(l);
      }
    }
    this.nearestShops = Array.from({ length: zones }, (_, z) => {
      const [x, y] = [meanX[z] ?? 0, meanY[z] ?? 0];
      const home = cellOf(x, y);
      const found: { lot: number; d: number }[] = [];
      for (let ring = 0; ring < cols; ring++) {
        forRing(home, ring, cols, (cell) => {
          for (const lot of shopsIn[cell] ?? []) {
            found.push({
              lot,
              d: ((this.lotX[lot] ?? 0) - x) ** 2 + ((this.lotY[lot] ?? 0) - y) ** 2,
            });
          }
        });
        found.sort((p, q) => p.d - q.d || p.lot - q.lot);
        // A shop in a further ring is more than `ring` cells away.
        if (
          found.length >= NEAREST_SHOPS &&
          Math.sqrt(found[NEAREST_SHOPS - 1]?.d ?? Infinity) <= ring * ZONE_SIZE
        ) {
          break;
        }
      }
      return Int32Array.from(found.slice(0, NEAREST_SHOPS).map((b) => b.lot));
    });
  }

  /** Seconds to walk between a street node and a lot's door. */
  doorSeconds(node: number, lot: number, network: RoadNetwork): number {
    const metres = Math.hypot(
      (this.lotX[lot] ?? 0) - network.x(node),
      (this.lotY[lot] ?? 0) - network.y(node),
    );
    return (metres * DOOR_DETOUR) / WALK_SPEED;
  }

  /** Zone centre in metres (the middle of its grid cell). */
  centre(zone: number): { x: number; y: number } {
    const c = this.cell[zone] ?? 0;
    return {
      x: ((c % this.cols) + 0.5) * ZONE_SIZE,
      y: (Math.floor(c / this.cols) + 0.5) * ZONE_SIZE,
    };
  }
}

/** Metres in from the building's front a door is (see frontSetback): just inside its wall. */
const DOOR_INSET = 1.5;

/**
 * The door of lot `l`, centred at (cx, cy), fronting street edge e: the
 * middle of the lot's side nearest that street, DOOR_INSET toward the centre.
 */
function frontDoorOf(
  city: City,
  l: number,
  network: RoadNetwork,
  e: number,
  cx: number,
  cy: number,
): { x: number; y: number } {
  const [begin, end] = polygonRange(city.lots.polygons, l);
  const { x, y } = city.lots.polygons;
  const ax = network.x(network.tail[2 * e] ?? 0);
  const ay = network.y(network.tail[2 * e] ?? 0);
  const bx = network.x(network.head[2 * e] ?? 0);
  const by = network.y(network.head[2 * e] ?? 0);
  const n = end - begin;
  const px = (i: number): number => x[begin + (((i % n) + n) % n)] ?? 0;
  const py = (i: number): number => y[begin + (((i % n) + n) % n)] ?? 0;
  let best = Infinity;
  let side = 0;
  for (let i = 0; i < n; i++) {
    const d = segmentDistance((px(i) + px(i + 1)) / 2, (py(i) + py(i + 1)) / 2, ax, ay, bx, by);
    if (d < best) {
      best = d;
      side = i;
    }
  }
  // The whole side, over vertices that barely bend it (fitLot simplifies them away).
  const straight = (i: number): boolean => {
    const ux = px(i) - px(i - 1);
    const uy = py(i) - py(i - 1);
    const vx = px(i + 1) - px(i);
    const vy = py(i + 1) - py(i);
    return Math.abs(ux * vy - uy * vx) < 0.1 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  };
  let from = side;
  let to = side + 1;
  for (let k = 0; k < n - 2 && straight(from); k++) from--;
  for (let k = 0; k < n - 2 && straight(to) && to - from < n; k++) to++;
  // The building stands back from the side: its door is in from there.
  const sx = px(to) - px(from);
  const sy = py(to) - py(from);
  const span = Math.hypot(sx, sy) || 1;
  let nx = -sy / span;
  let ny = sx / span;
  if ((cx - px(from)) * nx + (cy - py(from)) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  let depth = 0;
  for (let i = 0; i < n; i++) {
    depth = Math.max(depth, (px(i) - px(from)) * nx + (py(i) - py(from)) * ny);
  }
  const back = frontSetback(city.lots, l, city.seed, depth);
  const mx = (px(from) + px(to)) / 2 + nx * back;
  const my = (py(from) + py(to)) / 2 + ny * back;
  const dx = cx - mx;
  const dy = cy - my;
  const d = Math.hypot(dx, dy);
  const k = d > 0 ? Math.min(DOOR_INSET, d / 2) / d : 0;
  return { x: mx + dx * k, y: my + dy * k };
}

function segmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/** One use's lots grouped by zone, with running totals for weighted picks. */
export interface ZoneUse {
  /** Per zone: total capacity. */
  readonly total: Float64Array;
  /** Lots with this use, grouped by zone: zone z owns start[z] to start[z + 1]. */
  readonly start: Int32Array;
  readonly lots: Int32Array;
  /** Running capacity within each zone's group, for weighted picks. */
  readonly cumulative: Float64Array;
}

function buildZoneUse(capacity: Float32Array, lotZone: Int32Array, zones: number): ZoneUse {
  const total = new Float64Array(zones);
  const start = new Int32Array(zones + 1);
  for (let l = 0; l < capacity.length; l++) {
    if ((capacity[l] ?? 0) > 0) {
      const z = lotZone[l] ?? 0;
      start[z + 1] = (start[z + 1] ?? 0) + 1;
      total[z] = (total[z] ?? 0) + (capacity[l] ?? 0);
    }
  }
  for (let z = 0; z < zones; z++) {
    start[z + 1] = (start[z + 1] ?? 0) + (start[z] ?? 0);
  }
  const lots = new Int32Array(start[zones] ?? 0);
  const cumulative = new Float64Array(lots.length);
  const fill = start.slice(0, zones);
  const running = new Float64Array(zones);
  for (let l = 0; l < capacity.length; l++) {
    const c = capacity[l] ?? 0;
    if (c > 0) {
      const z = lotZone[l] ?? 0;
      const at = fill[z] ?? 0;
      lots[at] = l;
      running[z] = (running[z] ?? 0) + c;
      cumulative[at] = running[z] ?? 0;
      fill[z] = at + 1;
    }
  }
  return { total, start, lots, cumulative };
}

/** A lot in the zone, picked by capacity given a uniform draw u in [0, 1); -1 if the zone has none. */
export function pickLot(use: ZoneUse, zone: number, u: number): number {
  const begin = use.start[zone] ?? 0;
  const end = use.start[zone + 1] ?? 0;
  if (end <= begin) {
    return -1;
  }
  const target = u * (use.cumulative[end - 1] ?? 0);
  let lo = begin;
  let hi = end - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((use.cumulative[mid] ?? 0) > target) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return use.lots[lo] ?? -1;
}

/** Nearest drivable node, searched ring by ring over a bucket grid. */
class NodeFinder {
  private readonly buckets: number[][];
  private readonly network: RoadNetwork;
  private readonly cols: number;
  private readonly cellOf: (x: number, y: number) => number;

  constructor(network: RoadNetwork, cols: number, cellOf: (x: number, y: number) => number) {
    this.network = network;
    this.cols = cols;
    this.cellOf = cellOf;
    this.buckets = Array.from({ length: cols * cols }, () => []);
    for (let v = 0; v < network.nodeCount; v++) {
      if (network.drivable[v] === 1) {
        this.buckets[cellOf(network.x(v), network.y(v))]?.push(v);
      }
    }
  }

  nearest(x: number, y: number): number {
    const home = this.cellOf(x, y);
    const ci = home % this.cols;
    const cj = Math.floor(home / this.cols);
    let best = -1;
    let bestD = Infinity;
    for (let ring = 0; ring < this.cols; ring++) {
      for (let j = cj - ring; j <= cj + ring; j++) {
        for (let i = ci - ring; i <= ci + ring; i++) {
          const onRing = Math.max(Math.abs(i - ci), Math.abs(j - cj)) === ring;
          if (!onRing || i < 0 || j < 0 || i >= this.cols || j >= this.cols) {
            continue;
          }
          for (const v of this.buckets[j * this.cols + i] ?? []) {
            const d = (this.network.x(v) - x) ** 2 + (this.network.y(v) - y) ** 2;
            if (d < bestD || (d === bestD && v < best)) {
              bestD = d;
              best = v;
            }
          }
        }
      }
      // Anything in a further ring is at least `ring` cells away.
      if (best >= 0 && Math.sqrt(bestD) <= ring * ZONE_SIZE) {
        break;
      }
    }
    if (best < 0) {
      throw new Error('The city has no drivable streets');
    }
    return best;
  }
}

/** Calls `visit` with each cell on the square ring `ring` cells out from `home`, in a `cols` by `cols` grid. */
function forRing(home: number, ring: number, cols: number, visit: (cell: number) => void): void {
  const ci = home % cols;
  const cj = Math.floor(home / cols);
  const inside = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < cols && j < cols;
  for (let j = cj - ring; j <= cj + ring; j++) {
    const across = j === cj - ring || j === cj + ring;
    for (let i = ci - ring; i <= ci + ring; i += across || ring === 0 ? 1 : 2 * ring) {
      if (inside(i, j)) {
        visit(j * cols + i);
      }
    }
  }
}
