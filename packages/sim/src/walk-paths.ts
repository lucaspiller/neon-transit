import type { City } from '@neon-transit/core';
import {
  nearestOnPath,
  nearestOnPavement,
  pathBetween,
  pathPoint,
  sharedWalking,
} from './sim-shared.ts';
import type { DrawPath, Walking } from './sim-shared.ts';
import { pavementCentreOf, PortableMath, StreetFlag } from '@neon-transit/core';
import { CitizenFlag, Mode, Phase } from './citizens.ts';
import type { RouteTable } from './router.ts';
import { NEAR_WALK, WALK_SPEED } from './tuning.ts';
import type { NearTree } from './walk-routes.ts';
import { WalkTrees, nearDist, nearNext, walkState } from './walk-routes.ts';
import { Walkways } from './walkways.ts';
import type { Simulation } from './simulation.ts';
import type { RoadNetwork } from './network.ts';
import type { Zones } from './zones.ts';

/**
 * Pavements, crossings and walking trees by the city's streets: a city with only its lots
 * changed (see removeLots) keeps its streets, and RoadNetwork gives it the same network, so it
 * walks the same. That lets the trees for an edit be built before it lands (see prepareEdit).
 */
const sharedWays = new WeakMap<
  City['edges'],
  { readonly nodes: City['nodes']; readonly ways: Walkways; readonly trees: WalkTrees }
>();

/** The walking of `city`, whose network is `network`: shared by every simulation of it. */
export function walkingFor(city: City, network: RoadNetwork): Walking {
  let walking = sharedWalking.get(city);
  if (walking === undefined) {
    let paths = sharedWays.get(city.edges);
    if (paths?.nodes !== city.nodes) {
      const ways = new Walkways(city, network.lanes);
      paths = { nodes: city.nodes, ways, trees: new WalkTrees(network, ways) };
      sharedWays.set(city.edges, paths);
    }
    walking = { ways: paths.ways, trees: paths.trees, nearLots: new Map() };
    sharedWalking.set(city, walking);
  }
  return walking;
}

/**
 * The walking tree to lot's front pavement in a city whose network, zones and walking are
 * those given, over what is near it; none where it has none. Kept in `walking`.
 */
export function nearLotTree(
  net: RoadNetwork,
  zones: Zones,
  walking: Walking,
  lot: number,
): NearTree | undefined {
  const front = zones.frontState[lot] ?? -1;
  if (front < 0) {
    return undefined;
  }
  let tree = walking.nearLots.get(lot);
  if (tree === undefined) {
    // Along either way of the pavement, to the lot.
    const d = front >> 1;
    const walk = net.walkTime[d] ?? 0;
    const share = (zones.frontAlong[lot] ?? 0) / Math.max(net.lengthOf(d), 1e-9);
    const ends = [front, front ^ 3];
    const costs = [walk * share, walk * (1 - share)];
    // Far enough to take in every pavement into its zone's nodes, where walkers would otherwise stop.
    const zone = zones.lotZone[lot] ?? 0;
    const into: number[] = [];
    for (const v of zones.zoneNodes[zone] ?? []) {
      into.push(v);
      for (let i = net.inStart[v] ?? 0; i < (net.inStart[v + 1] ?? 0); i++) {
        const p = net.inEdges[i] ?? 0;
        if ((net.walkTime[p] ?? Infinity) !== Infinity) {
          into.push(net.nodeCount + 2 * p, net.nodeCount + 2 * p + 1);
        }
      }
    }
    tree = walking.trees.near(ends, costs, NEAR_WALK, into, 1e5);
    walking.nearLots.set(lot, tree);
  }
  return tree;
}

/** Where walkers are drawn on the pavements, and where they step on and off the kerb and the buses: the path geometry movement and drawing share. */
export class WalkPaths {
  private readonly w: Simulation;

  constructor(w: Simulation) {
    this.w = w;
  }

  walkingCache: Walking | undefined;

  /** Walkers' drawn paths by (segment, side, next segment, next side); bounded by the street graph. */
  readonly pathCache = new Map<number, DrawPath>();

  /**
   * Per walker: the street path drawPath last gave them, with the segment,
   * side and destination it was for, good while the route table it came
   * from stands. Saves finding the next segment again every frame.
   */
  pathMemo: {
    routes: RouteTable | undefined;
    edge: Int32Array;
    side: Int8Array;
    dest: Int32Array;
    path: (DrawPath | undefined)[];
  } = {
    routes: undefined,
    edge: new Int32Array(0),
    side: new Int8Array(0),
    dest: new Int32Array(0),
    path: [],
  };

  /** What walking needs that depends on the city alone, shared by every simulation of it. */
  walking(): Walking {
    let walking = this.walkingCache;
    if (walking === undefined) {
      walking = walkingFor(this.w.city, this.w.network);
      this.walkingCache = walking;
    }
    return walking;
  }

  /**
   * The path walker c is drawn on while on directed segment e: its pavement,
   * then round the head node to the next segment of its route. Stateless:
   * the next segment comes from the route table, so two outputs agree
   * wherever they are taken.
   */
  drawPath(c: number, e: number, side = this.w.citizens.side[c] ?? 1): DrawPath {
    const net = this.w.network;
    const toStop = ((this.w.citizens.flags[c] ?? 0) & CitizenFlag.toStop) !== 0;
    const dest = this.w.citizens.dest[c] ?? 0;
    let memo = this.pathMemo;
    if (memo.routes !== this.w.routes || c >= memo.edge.length) {
      const size = Math.max(this.w.citizens.count, c + 1);
      memo = {
        routes: this.w.routes,
        edge: new Int32Array(size).fill(-1),
        side: new Int8Array(size),
        dest: new Int32Array(size),
        path: [],
      };
      this.pathMemo = memo;
    }
    // Walking to a stop, the way on depends on the buses too: not kept.
    if (!toStop && memo.edge[c] === e && memo.side[c] === side && memo.dest[c] === dest) {
      const kept = memo.path[c];
      if (kept !== undefined) {
        return kept;
      }
    }
    const b = net.head[e] ?? 0;
    const state = walkState(e, side);
    const ahead = toStop ? this.w.transit.peekTowardStop(c, b, state) : -1;
    const then = ahead >= 0 ? ahead : this.nextWalkFrom(c, b, state);
    const next = then < 0 ? -1 : then >> 1;
    const nextSide = then < 0 ? 0 : (then & 1) === 1 ? -1 : 1;
    const key = state * (4 * net.edgeCount + 1) + then + 1;
    let path = this.pathCache.get(key);
    if (path === undefined) {
      const walk = this.w.walkways().path(e, side, next, nextSide);
      if (next < 0 && this.doorAlong(c, e, side) === Infinity) {
        // Off the street towards the door leg's corner.
        const corner = this.cornerToward(b, this.w.citizens.dest[c] ?? 0);
        walk.x.push(corner.x);
        walk.y.push(corner.y);
        walk.z.push(Number.NaN);
        walk.cross.push(-1);
      }
      const at = new Float64Array(walk.x.length);
      for (let k = 1; k < walk.x.length; k++) {
        at[k] =
          (at[k - 1] ?? 0) +
          Math.hypot(
            (walk.x[k] ?? 0) - (walk.x[k - 1] ?? 0),
            (walk.y[k] ?? 0) - (walk.y[k - 1] ?? 0),
          );
      }
      const x = Float64Array.from(walk.x);
      const y = Float64Array.from(walk.y);
      const cross = Int32Array.from(walk.cross);
      const heading = new Float64Array(x.length);
      let firstCross = cross.length;
      let lastCross = -1;
      for (let k = 1; k < x.length; k++) {
        heading[k] = PortableMath.atan2(
          (y[k] ?? 0) - (y[k - 1] ?? 0),
          (x[k] ?? 0) - (x[k - 1] ?? 0),
        );
        if ((cross[k] ?? -1) >= 0) {
          firstCross = Math.min(firstCross, k);
          lastCross = k;
        }
      }
      path = {
        x,
        y,
        z: bridgeHeights(Float64Array.from(walk.z), at),
        at,
        cross,
        firstCross,
        lastCross,
        heading,
        // Side +1 is the pavement right of the segment, so the road is on its left.
        roadFirst: side,
        roadLast: nextSide,
      };
      // Door-leg paths depend on the lot too: keep only the street ones.
      if (next >= 0) {
        this.pathCache.set(key, path);
      }
    }
    if (next >= 0 && !toStop) {
      memo.edge[c] = e;
      memo.side[c] = side;
      memo.dest[c] = dest;
      memo.path[c] = path;
    }
    return path;
  }

  /**
   * Where walkers on street `road`, or on one meeting it at either end, are drawn: along their
   * pavement and round the node at its head to the next. The cut street's pieces, and the ways
   * round its ends, are drawn along different paths (a shorter pavement, the new junction's
   * corners and crossings), so the same share of the way along isn't the same place.
   */
  walkersOn(road: number): { c: number; x: number; y: number }[] {
    const ctz = this.w.citizens;
    const { from, to } = this.w.city.edges;
    const ends = [from[road], to[road]];
    const found: { c: number; x: number; y: number }[] = [];
    for (let c = 0; c < ctz.count; c++) {
      const e = ctz.edge[c] ?? -1;
      const onFoot = ctz.phase[c] === Phase.walk && ((ctz.flags[c] ?? 0) & CitizenFlag.byCar) === 0;
      if (e < 0 || !onFoot || (e >> 1 !== road && !ends.includes(this.w.network.head[e]))) {
        continue;
      }
      const share = Math.min((ctz.along[c] ?? 0) / Math.max(this.w.network.lengthOf(e), 1e-9), 1);
      found.push({ c, ...pathPoint(this.drawPath(c, e), share) });
    }
    return found;
  }

  /** Walkers back where walkersOn found them drawn, as near as their path now goes. */
  putBack(walkers: readonly { c: number; x: number; y: number }[]): void {
    const ctz = this.w.citizens;
    for (const { c, x, y } of walkers) {
      const e = ctz.edge[c] ?? -1;
      if (e >= 0 && ctz.phase[c] === Phase.walk) {
        const share = nearestOnPath(this.drawPath(c, e), x, y);
        ctz.along[c] = share * this.w.network.lengthOf(e);
      }
    }
  }

  /**
   * The pavement state (see walk-routes.ts) walker c goes on to at node b
   * toward their destination, coming off `state` (-1 from the node itself);
   * -1 when their door is there.
   */
  nextWalkFrom(c: number, b: number, state: number): number {
    const dest = this.w.citizens.dest[c] ?? 0;
    const index = state < 0 ? b : this.w.network.nodeCount + state;
    // Near the lot, to the pavement in front of it.
    const tree = this.nearLot(dest);
    if (tree !== undefined) {
      const near = nearNext(tree, index);
      const front = this.w.zones.frontState[dest] ?? -1;
      if (near === -1 && (state === front || state === (front ^ 3))) {
        // Past the door on its pavement: back the other way along it.
        return state ^ 3;
      }
      if (near !== -2) {
        return near;
      }
    }
    const dz = this.w.zones.lotZone[dest] ?? 0;
    if (this.w.zones.nodeZone[b] === dz) {
      return -1;
    }
    return this.w.routes.nextWalk[dz]?.[index] ?? -1;
  }

  /** The walking tree to lot's front pavement, over what is near it; none where it has none. */
  nearLot(lot: number): NearTree | undefined {
    return nearLotTree(this.w.network, this.w.zones, this.walking(), lot);
  }

  /**
   * Metres along directed edge e where walker c, on its `side` pavement,
   * is at their destination's door leg: Infinity where that isn't the
   * pavement in front of it (or they are walking to a stop).
   */
  /** Metres of directed segment e to a metre of the path walker c is drawn on along it. */
  drawnScale(c: number, e: number, side: number): number {
    // Kept until they're on another pavement or the routes change (a stop's way, or the lot
    // a door leg goes to, doesn't change along one).
    const toStop = ((this.w.citizens.flags[c] ?? 0) & CitizenFlag.toStop) !== 0 ? 1 : 0;
    const key = 2 * walkState(e, side) + toStop;
    const dest = this.w.citizens.dest[c] ?? 0;
    if (
      this.w.scaleKey[c] === key &&
      this.w.scaleDest[c] === dest &&
      this.w.scaleRoutes[c] === this.w.routesBuilt
    ) {
      return this.w.scaleOf[c] ?? 1;
    }
    const path = this.drawPath(c, e, side);
    const drawn = path.at[path.at.length - 1] ?? 0;
    const scale = drawn > 0 ? this.w.network.lengthOf(e) / drawn : 1;
    this.w.scaleKey[c] = key;
    this.w.scaleDest[c] = dest;
    this.w.scaleRoutes[c] = this.w.routesBuilt;
    this.w.scaleOf[c] = scale;
    return scale;
  }

  doorAlong(c: number, e: number, side: number): number {
    const ctz = this.w.citizens;
    const lot = ctz.dest[c] ?? 0;
    const front = this.w.zones.frontState[lot] ?? -1;
    if (front < 0 || ((ctz.flags[c] ?? 0) & (CitizenFlag.toStop | CitizenFlag.toCar)) !== 0) {
      return Infinity;
    }
    const state = walkState(e, side);
    const along = this.w.zones.frontAlong[lot] ?? 0;
    return state === front
      ? along
      : state === (front ^ 3)
        ? this.w.network.lengthOf(e) - along
        : Infinity;
  }

  /**
   * The way citizen c's door leg is drawn, as x, y pairs from the door of
   * the lot (the origin going out, the destination coming in): out to the
   * pavement in front, and along it to a car at the kerb there.
   */
  doorLeg(c: number): number[] {
    const ctz = this.w.citizens;
    const zones = this.w.zones;
    const out = ctz.phase[c] === Phase.doorOut;
    const lot = out ? (ctz.lot[c] ?? 0) : (ctz.dest[c] ?? 0);
    const leg = [zones.doorX[lot] ?? 0, zones.doorY[lot] ?? 0];
    const flags = ctz.flags[c] ?? 0;
    if ((flags & CitizenFlag.direct) !== 0) {
      // In from the origin's door, across the zone's own ground.
      const origin = ctz.lot[c] ?? 0;
      leg.push(zones.doorX[origin] ?? 0, zones.doorY[origin] ?? 0);
      return leg;
    }
    const front = zones.frontState[lot] ?? -1;
    if ((flags & CitizenFlag.frontDoor) !== 0 && front >= 0 && (out || (ctz.edge[c] ?? -1) >= 0)) {
      // Out to the pavement in front, then along their drawn path to where they set off (back
      // to a kerb, maybe); or in from where they stopped, the same way back.
      const start = out
        ? this.setOffFront(c)
        : { state: walkState(ctz.edge[c] ?? 0, ctz.side[c] ?? 1), along: ctz.along[c] ?? 0 };
      const e = start.state >> 1;
      const path = this.drawPath(c, e, (start.state & 1) === 1 ? -1 : 1);
      const f = this.frontPoint(lot);
      const share = start.along / Math.max(this.w.network.lengthOf(e), 1e-9);
      pathBetween(path, nearestOnPavement(path, f.x, f.y), share, leg);
      return leg;
    }
    if ((flags & (CitizenFlag.frontDoor | CitizenFlag.byCar)) !== 0 && front >= 0) {
      const f = this.frontPoint(lot);
      leg.push(f.x, f.y);
      const space = (ctz.space[c] ?? 0) - 1;
      if ((flags & CitizenFlag.byCar) !== 0 && space >= 0) {
        // Along the pavement to the car, then across to its door.
        const p = this.w.parking;
        const d = p.edge[space] ?? 0;
        const share = this.w.network.lanes.shareOf(d, p.along[space] ?? 0);
        const at = this.w.walkways().pavementAt(d, 1, share);
        leg.push(at.x, at.y, p.doorX[space] ?? 0, p.doorY[space] ?? 0);
      }
      return leg;
    }
    const corner = this.cornerToward(ctz.node[c] ?? 0, lot);
    leg.push(corner.x, corner.y);
    return leg;
  }

  /** Seconds to walk citizen c's door leg. */
  doorLegSeconds(c: number): number {
    const leg = this.doorLeg(c);
    let metres = 0;
    for (let k = 2; k < leg.length; k += 2) {
      metres += Math.hypot(
        (leg[k] ?? 0) - (leg[k - 2] ?? 0),
        (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0),
      );
    }
    return metres / WALK_SPEED;
  }

  /**
   * Puts walker c `along` metres into pavement state `state`: facing
   * whichever way along it is the shorter walk to their door (when the
   * door's walking tree reaches here; otherwise the way it runs, as for bus
   * riders), and back at the kerb of any crossing they would start out on.
   */
  setOffOnPavement(c: number, state: number, along: number): void {
    const start = this.startOnPavement(c, state, along, this.w.citizens.mode[c] !== Mode.bus);
    this.setWalking(c, start.state, start.along);
  }

  setWalking(c: number, state: number, along: number): void {
    const ctz = this.w.citizens;
    ctz.edge[c] = state >> 1;
    ctz.side[c] = (state & 1) === 1 ? -1 : 1;
    ctz.along[c] = along;
  }

  /** Where walker c sets off from the pavement in front of their lot (see setOffOnPavement). */
  setOffFront(c: number): { state: number; along: number } {
    const ctz = this.w.citizens;
    const lot = ctz.lot[c] ?? 0;
    const front = this.w.zones.frontState[lot] ?? 0;
    const along = this.w.zones.frontAlong[lot] ?? 0;
    // Drivers go the way it runs, to the car at its end; bus riders as their stop says.
    const choose = ctz.mode[c] === Mode.walk;
    return this.startOnPavement(c, front, along, choose);
  }

  /** As setOffOnPavement, without setting anything. */
  startOnPavement(
    c: number,
    state: number,
    along: number,
    choose: boolean,
  ): { state: number; along: number } {
    const ctz = this.w.citizens;
    const net = this.w.network;
    const length = net.lengthOf(state >> 1);
    const walk = net.walkTime[state >> 1] ?? 0;
    const dest = ctz.dest[c] ?? 0;
    const tree = choose ? this.nearLot(dest) : undefined;
    let pick = state;
    let at = along;
    if (tree !== undefined && length > 0) {
      const front = this.w.zones.frontState[dest] ?? -1;
      const door = this.w.zones.frontAlong[dest] ?? 0;
      // Seconds to the door from `a` metres into s: straight there when it is ahead on s, else
      // to s's end and the door's walking tree from that node.
      const cost = (s: number, a: number): number => {
        const ahead = s === front ? door : s === (front ^ 3) ? length - door : -1;
        if (a <= ahead) {
          return ((ahead - a) / length) * walk;
        }
        return ((length - a) / length) * walk + nearDist(tree, net.head[s >> 1] ?? 0);
      };
      if (cost(state ^ 3, length - along) < cost(state, along)) {
        pick = state ^ 3;
        at = length - along;
      }
    }
    return { state: pick, along: this.kerbClamp(c, pick, at) };
  }

  /**
   * `along` metres into pavement state `state`, or less: back to the kerb
   * of the crossing walker c's drawn path steps onto, when set down past it
   * (out of a door or a car near a junction), so they look and cross like
   * anyone else instead of starting out in the road.
   */
  kerbClamp(c: number, state: number, along: number): number {
    const e = state >> 1;
    const path = this.drawPath(c, e, (state & 1) === 1 ? -1 : 1);
    const total = path.at[path.at.length - 1] ?? 0;
    const length = this.w.network.lengthOf(e);
    for (let k = 1; k < path.at.length && total > 0; k++) {
      if ((path.cross[k] ?? -1) >= 0) {
        return Math.min(along, ((path.at[k - 1] ?? 0) / total) * length);
      }
    }
    return along;
  }

  /** The kerb (directed edge, parked on its right) along lot's front pavement; -1 for none. */
  frontKerb(lot: number): number {
    const front = this.w.zones.frontState[lot] ?? -1;
    return front < 0 ? -1 : (front & 1) === 0 ? front >> 1 : (front >> 1) ^ 1;
  }

  /** Where the door leg of a lot meets its front pavement. */
  frontPoint(lot: number): { x: number; y: number } {
    const front = this.w.zones.frontState[lot] ?? 0;
    const d = front >> 1;
    const share = (this.w.zones.frontAlong[lot] ?? 0) / Math.max(this.w.network.lengthOf(d), 1e-9);
    return this.w.walkways().pavementAt(d, (front & 1) === 1 ? -1 : 1, share);
  }

  /** Where door legs meet a node: on the pavement of its widest street, on the side of the lot. */
  cornerToward(node: number, lot: number): { x: number; y: number } {
    const net = this.w.network;
    const nx = net.x(node);
    const ny = net.y(node);
    const dx = (this.w.zones.lotX[lot] ?? 0) - nx;
    const dy = (this.w.zones.lotY[lot] ?? 0) - ny;
    const d = Math.hypot(dx, dy);
    const r = Math.min(this.junctionKerb()[node] ?? 0, d / 2);
    return d > 0 ? { x: nx + (dx / d) * r, y: ny + (dy / d) * r } : { x: nx, y: ny };
  }

  /** Per node: the middle of the pavement of the widest street meeting there. */
  junctionKerb(): Float64Array {
    if (this.w.kerb === undefined) {
      const { from, to, kind, flags } = this.w.city.edges;
      const kerb = new Float64Array(this.w.network.nodeCount);
      for (let e = 0; e < from.length; e++) {
        if (((flags[e] ?? 0) & StreetFlag.path) !== 0) {
          continue;
        }
        const pavement = pavementCentreOf(kind[e] ?? 0, flags[e] ?? 0);
        for (const node of [from[e] ?? 0, to[e] ?? 0]) {
          kerb[node] = Math.max(kerb[node] ?? 0, pavement);
        }
      }
      this.w.kerb = kerb;
    }
    return this.w.kerb;
  }
}

/**
 * Points round a corner have no height of their own (NaN): between two that
 * do, each gets its share of the climb by distance along the path, so a walker
 * on a slope rounds a corner going up rather than level and then a step up.
 * Points past the last known height are left for the caller.
 */
function bridgeHeights(z: Float64Array, at: Float64Array): Float64Array {
  let known = -1;
  for (let k = 0; k < z.length; k++) {
    if (Number.isNaN(z[k] ?? Number.NaN)) {
      continue;
    }
    if (known >= 0 && k > known + 1) {
      const z0 = z[known] ?? 0;
      const z1 = z[k] ?? 0;
      const a0 = at[known] ?? 0;
      const span = (at[k] ?? 0) - a0;
      for (let j = known + 1; j < k; j++) {
        z[j] = span > 0 ? z0 + ((z1 - z0) * ((at[j] ?? 0) - a0)) / span : z0;
      }
    }
    known = k;
  }
  return z;
}
