import { Connectors } from './lane-connectors.ts';
export type { Connector, LanePlace } from './lane-shared.ts';
export { turnSpeed } from './lane-shared.ts';
import { NO_CONNECTOR, turnSpeed } from './lane-shared.ts';
import type { Connector, LanePlace } from './lane-shared.ts';
import type { City, CityRoads } from '@neon-transit/core';
import { PortableMath, cityRoads, laneAt } from '@neon-transit/core';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { priorities } from '@neon-transit/roadlab/priority.ts';
import { Signals } from './signals.ts';
import { isReservationLane, laneOffset, types } from '@neon-transit/roadlab/network.ts';
import { end as zebraEnd, zebraDepth, zebras } from '@neon-transit/roadlab/zebras.ts';
export { routeLine } from './lane-route.ts';
export type { RoutePoint } from './lane-route.ts';

import type { Asphalt } from './lane-curves.ts';
import { TURN_BUS, cubic, line, offRoad, sampled } from './lane-curves.ts';
import { nextTurnMemo, ringKey, turnKey } from './turn-memo.ts';
import { lerp, snap } from './lane-route.ts';

/**
 * Where vehicles drive, from the city's Road Lab layout: each street's lanes
 * along its trimmed rows, and through every node a connector from one
 * street's lane to the next street's, picked from Road Lab's lane links.
 *
 * A directed edge's lane runs between the lane-link ports at either end of
 * its street, `laneLength(d)` metres. `along` counts metres from the start
 * of that lane; a negative `along` is on the connector into it from the
 * edge before. The sim, the bus network and the 3D view all place vehicles
 * through this, so they agree.
 *
 * Road Lab draws y down the screen (see core's roads.ts): a city point
 * (x, y) is (x, -y) there. Offsets here are metres right of the way of
 * travel, and traffic keeps right.
 */

/** Which way a lane link turns, as indicators show it: 1 left, -1 right, 0 straight on. */
export const Turn = { left: 1, straight: 0, right: -1 } as const;
/** How a directed edge arrives at its junction (Road Lab's priorities): no rules, on the priority road, giving way to it, or by the right-hand rule. */
export const Standing = { none: 0, major: 1, minor: 2, equal: 3 } as const;

/** Lanes by rank, 0 the inside one: which a vehicle leaves an edge in, and which it enters the next in. */
export interface LaneTurn {
  readonly leave: number;
  readonly enter: number;
}

/** Lane links' ports sit this far in from a street's ends, or a quarter of it when short (as lanes.ts). */
const PORT_INSET = 2.4;
/** Where a pedestrian crossing spans the street, the lane stops this far short of it. */
export const ZEBRA_STOP_GAP = 1;
/** Metres past the kerb lane a car turning into a driveway goes before it's gone. */
const PULL_IN_DRIVEWAY = 2.5;
/** Where a street has no zebra at a node, walkers cross a strip this wide where it starts. */
const PLAIN_CROSSING = 2;
/** Metres between the points a connector is sampled at. */
export const CONNECTOR_STEP = 0.5;
/** Metres the arc of a turn is shortened by at a time, fitting it to the asphalt. */
const TURN_FIT_STEP = 0.25;
/** Most tangent lengths tried fitting a turn: past that, longer steps. */
const TURN_FIT_TRIES = 40;
/** Turns sharper than this (cosine; about 160 degrees) are not fitted: one cubic instead. */
const TURN_FIT_COS = -0.94;

/** By the city's roads: a city with only its lots changed has the same lanes. */
const cache = new WeakMap<CityRoads, StreetLanes>();

/** The city's lanes, worked out once per city. */
export function streetLanes(city: City): StreetLanes {
  const roads = cityRoads(city);
  let lanes = cache.get(roads);
  if (lanes === undefined) {
    lanes = new StreetLanes(city);
    cache.set(roads, lanes);
  }
  return lanes;
}

const NO_LINKS = new Int32Array(0);

export class StreetLanes {
  /** Paths through junctions, built on demand. */
  readonly joins: Connectors;
  readonly edgeCount: number;
  /** Per street edge: the Road Lab road's length, node to node, metres. */
  readonly roadLength: Float64Array;
  /** Per street edge: metres from its `from` node, along the road, where the lanes start and end. */
  readonly laneStart: Float64Array;
  readonly laneEnd: Float64Array;
  /** Per street edge: metres from its `from` node where the street proper starts and ends, junctions and bends trimmed. */
  readonly streetStart: Float64Array;
  readonly streetEnd: Float64Array;
  /**
   * Per directed edge, as an arm of its tail node (see crossings.ts): the
   * metres from that node, along the street, to the near and far side of
   * the strip walkers cross it on, and to where its lane starts.
   */
  readonly crossNear: Float64Array;
  readonly crossFar: Float64Array;
  readonly laneFromNode: Float64Array;
  /** Per street edge: metres right of travel (either way) to the middle of its kerb parking strip; 0 for no strip. */
  readonly parkingRight: Float64Array;
  /** Per street edge, CSR: the trimmed street's rows, in Road Lab space. */
  private readonly rowStart: Int32Array;
  private readonly rowS: Float64Array;
  private readonly rowX: Float64Array;
  private readonly rowY: Float64Array;
  private readonly rowDX: Float64Array;
  private readonly rowDY: Float64Array;
  /** Per directed edge, CSR: each lane's metres right of travel, inside lane first. */
  private readonly rankStart: Int32Array;
  private readonly rankRight: Float64Array;
  /** Per (directed edge in, directed edge out): the lane links between them, as leave, enter pairs. */
  private readonly turns = new Map<number, Int32Array>();
  /** Per (directed edge in, directed edge out): which way it turns (Turn). */
  private readonly turnKinds = new Map<number, number>();
  /** Turns by directed edge in and out (see turnIndex): links, kind and connectors by rank. */
  private readonly turnBase: Int32Array;
  private readonly outPos: Int32Array;
  readonly tailOf: Int32Array;
  private readonly turnLinks: Int32Array[];
  private readonly turnKindOf: Int8Array;
  /** Per turn slot: lanes.leaveMask's answer. */
  private readonly turnLeave: Int32Array;
  private readonly turnRank: Connector[][];
  /** Connectors by rank for turns with no lane link (back the way it came, a dead end). */
  private readonly looseConnectors = new Map<number, Connector>();
  /** Per directed edge: its Standing at the junction it arrives at. */
  readonly standing: Int8Array;
  /** The traffic lights, and which each directed edge arrives at. */
  readonly signals: Signals;
  /** Per directed edge: the unit direction it arrives at its junction in. */
  readonly inX: Float64Array;
  readonly inY: Float64Array;
  /** -1 or 1: see rightOf. */
  private readonly rightSign: number;
  /** Lanes over all directed edges: lane keys run from 0 to this (see key). */
  readonly laneCount: number;
  /** Per turn (turnKey), its connectors by `turn`'s pick, for turnConnector. */
  private readonly turnConnectors = new Map<number, Connector[]>();
  /** The directed edges into each node, by node: filled the first time it's wanted. */
  readonly arrivals = new Map<number, number[]>();
  /** Per node, how many connectors through it there are so far (Connector.slot). */
  readonly junctionSlots: number[] = [];
  /**
   * Per node, conflict's answers for pairs of connectors through it, at
   * a.slot * size + b.slot: conflict runs for every pair of vehicles in a
   * junction every tick, so this is a plain array, not a map.
   */
  readonly junctionConflicts: (
    { size: number; z: (Float64Array | null | undefined)[] } | undefined
  )[] = [];
  readonly partings: (Map<number, number> | undefined)[] = [];
  /** Road Lab's asphalt (streets, junctions, bends, transitions) in city space, for keeping turns on it. */
  private readonly asphalt: Asphalt[];
  /** Per asphalt ring, its part of a turn's key, worked out when first wanted. */
  private readonly ringKeys: (string | undefined)[] = [];
  /** Turns already fitted, here or in the city before an edit (see TurnMemo). */
  private readonly memo = nextTurnMemo();

  constructor(city: City) {
    this.joins = new Connectors(this);
    const { network, layout } = cityRoads(city);
    const { from, to } = city.edges;
    const m = from.length;
    this.edgeCount = m;
    this.roadLength = new Float64Array(m);
    this.laneStart = new Float64Array(m);
    this.laneEnd = new Float64Array(m);
    this.streetStart = new Float64Array(m);
    this.streetEnd = new Float64Array(m);
    this.rowStart = new Int32Array(m + 1);
    this.rankStart = new Int32Array(2 * m + 1);
    this.crossNear = new Float64Array(2 * m);
    this.crossFar = new Float64Array(2 * m);
    this.laneFromNode = new Float64Array(2 * m);
    this.parkingRight = new Float64Array(m);
    // Every street's rows, end to end (typed arrays filled as they come: from() with a map is slow).
    let total = 0;
    for (let e = 0; e < m; e++) {
      total += layout.streets[e]?.rows.length ?? 0;
    }
    this.rowS = new Float64Array(total);
    this.rowX = new Float64Array(total);
    this.rowY = new Float64Array(total);
    this.rowDX = new Float64Array(total);
    this.rowDY = new Float64Array(total);
    let rows = 0;
    const rights: number[] = [];
    // Vehicles wait behind a pedestrian crossing, not on it.
    const crossings = zebras(network, layout).byEnd;
    for (let e = 0; e < m; e++) {
      const street = layout.streets[e]?.rows ?? [];
      const roadLength = layout.samples[e]?.at(-1)?.s ?? 0;
      const start = street[0]?.s ?? 0;
      const end = street.at(-1)?.s ?? roadLength;
      const behind = (atStart: boolean): number => {
        const zebra = crossings.get(zebraEnd(e, atStart));
        if (zebra === undefined) {
          return PORT_INSET;
        }
        const far = atStart ? zebra.s + zebraDepth / 2 - start : end - (zebra.s - zebraDepth / 2);
        return Math.max(PORT_INSET, far + ZEBRA_STOP_GAP);
      };
      // A short street keeps half its length for lanes, unless that would put them on a crossing.
      const inset = (atStart: boolean): number =>
        crossings.has(zebraEnd(e, atStart))
          ? behind(atStart)
          : Math.min(behind(atStart), (end - start) / 4);
      const insetA = inset(true);
      const insetB = inset(false);
      this.roadLength[e] = snap(roadLength);
      this.streetStart[e] = snap(start);
      this.streetEnd[e] = snap(end);
      this.laneStart[e] = snap(start + insetA);
      this.laneEnd[e] = snap(Math.max(start + insetA, end - insetB));
      for (const atStart of [true, false]) {
        const arm = atStart ? 2 * e : 2 * e + 1;
        const zebra = crossings.get(zebraEnd(e, atStart));
        const mid = zebra === undefined ? (atStart ? start : roadLength - end) : 0;
        const centre = zebra === undefined ? mid : atStart ? zebra.s : roadLength - zebra.s;
        const half = zebra === undefined ? PLAIN_CROSSING / 2 : zebraDepth / 2;
        this.crossNear[arm] = snap(Math.max(0, centre - half));
        this.crossFar[arm] = snap(centre + half);
        this.laneFromNode[arm] = atStart
          ? (this.laneStart[e] ?? 0)
          : roadLength - (this.laneEnd[e] ?? 0);
      }
      for (const row of street) {
        this.rowS[rows] = row.s;
        this.rowX[rows] = row.p.x;
        this.rowY[rows] = row.p.y;
        this.rowDX[rows] = row.dir.x;
        this.rowDY[rows] = row.dir.y;
        rows++;
      }
      this.rowStart[e + 1] = rows;
      // The lanes each way, as Road Lab's lane links number them: inside first, tram slots left out.
      const type = network.roads[e]?.type ?? 'street';
      const spec = types[type];
      this.parkingRight[e] = spec.parking > 0 ? spec.half - spec.parking / 2 : 0;
      const each = spec.oneWay ? spec.lanes : spec.lanes / 2;
      for (const forward of [true, false]) {
        if (!forward && spec.oneWay) {
          continue;
        }
        for (let rank = 0; rank < each; rank++) {
          const lane = forward ? spec.lanes - each + rank : each - 1 - rank;
          if (!isReservationLane(type, lane)) {
            rights.push(forward ? laneOffset(type, lane) : -laneOffset(type, lane));
          }
        }
        this.rankStart[2 * e + (forward ? 1 : 2)] = rights.length;
      }
      this.rankStart[2 * e + 2] = rights.length;
    }
    this.rankRight = Float64Array.from(rights);

    // Lane links: an incoming port is a lane arriving at a node, its exits the lanes it may go on in.
    this.asphalt = [
      ...layout.streets,
      ...layout.junctions,
      ...layout.bends,
      ...layout.transitions,
    ].flatMap((surface) => {
      const ring = (surface as { asphalt?: readonly { x: number; y: number }[] }).asphalt ?? [];
      if (ring.length < 3) {
        return [];
      }
      // Road Lab's y runs down; the city's up.
      const xs = new Float64Array(ring.length);
      const ys = new Float64Array(ring.length);
      let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
      ring.forEach((q, i) => {
        xs[i] = q.x;
        ys[i] = -q.y;
        minX = Math.min(minX, q.x);
        maxX = Math.max(maxX, q.x);
        minY = Math.min(minY, -q.y);
        maxY = Math.max(maxY, -q.y);
      });
      return [{ xs, ys, minX, maxX, minY, maxY }];
    });
    const links = laneLinks(network, layout);
    const into = (road: number, node: number): number =>
      to[road] === node ? 2 * road : 2 * road + 1;
    const outOf = (road: number, node: number): number =>
      from[road] === node ? 2 * road : 2 * road + 1;
    const pairs = new Map<number, number[]>();
    for (const port of links.incoming) {
      const d = into(port.road, port.node);
      for (const move of links.exits.get(port.id) ?? []) {
        const key = this.turnKey(d, outOf(move.to.road, move.to.node));
        const list = pairs.get(key) ?? [];
        list.push(port.rank, move.to.rank);
        pairs.set(key, list);
        // The city has Road Lab's axes, so its left is the driver's left (checked against how cars turn: yarn probe).
        this.turnKinds.set(
          key,
          move.turn === 'straight' ? Turn.straight : move.turn === 'left' ? Turn.left : Turn.right,
        );
      }
    }
    this.laneCount = this.rankRight.length;
    // Who gives way: each arm's standing at its junction, and the way it arrives.
    this.standing = new Int8Array(2 * m);
    for (const junction of priorities(network, layout)) {
      for (const arm of junction.arms) {
        const d = into(arm.road, junction.node);
        this.standing[d] =
          junction.rule === 'equal' ? Standing.equal : arm.major ? Standing.major : Standing.minor;
      }
    }
    this.signals = new Signals(
      priorities(network, layout),
      into,
      m,
      (road) => network.roads[road]?.type ?? 'street',
    );
    this.inX = new Float64Array(2 * m);
    this.inY = new Float64Array(2 * m);
    for (let e = 0; e < m; e++) {
      const first = this.rowStart[e] ?? 0;
      const last = Math.max(first, (this.rowStart[e + 1] ?? 0) - 1);
      const fx = this.rowDX[last] ?? 1;
      const fy = this.rowDY[last] ?? 0;
      const bx = -(this.rowDX[first] ?? 1);
      const by = -(this.rowDY[first] ?? 0);
      const fl = Math.hypot(fx, fy) || 1;
      const bl = Math.hypot(bx, by) || 1;
      this.inX[2 * e] = fx / fl;
      this.inY[2 * e] = fy / fl;
      this.inX[2 * e + 1] = bx / bl;
      this.inY[2 * e + 1] = by / bl;
    }
    // Which way round the cross product of arriving and leaving directions turns right, from the turns Road Lab named.
    let vote = 0;
    for (const [key, kind] of this.turnKinds) {
      const d = Math.floor(key / (2 * m));
      const n = key % (2 * m);
      const c = this.cross(d, n ^ 1);
      vote += kind === Turn.right ? -c : kind === Turn.left ? c : 0;
    }
    this.rightSign = vote >= 0 ? 1 : -1;
    for (const [key, list] of pairs) {
      this.turns.set(key, Int32Array.from(list));
    }
    // The same turns without a map: per directed edge in, a slot for each
    // edge out of the node it reaches, at turnBase[d] + outPos[n].
    let nodes = 0;
    for (let r = 0; r < m; r++) {
      nodes = Math.max(nodes, (from[r] ?? 0) + 1, (to[r] ?? 0) + 1);
    }
    const outDegree = new Int32Array(nodes);
    this.outPos = new Int32Array(2 * m);
    this.tailOf = new Int32Array(2 * m);
    for (let r = 0; r < m; r++) {
      const a = from[r] ?? 0;
      const b = to[r] ?? 0;
      this.tailOf[2 * r] = a;
      this.tailOf[2 * r + 1] = b;
      this.outPos[2 * r] = outDegree[a] ?? 0;
      outDegree[a] = (outDegree[a] ?? 0) + 1;
      this.outPos[2 * r + 1] = outDegree[b] ?? 0;
      outDegree[b] = (outDegree[b] ?? 0) + 1;
    }
    this.turnBase = new Int32Array(2 * m);
    let slots = 0;
    for (let d = 0; d < 2 * m; d++) {
      this.turnBase[d] = slots;
      slots += outDegree[this.tailOf[d ^ 1] ?? 0] ?? 0;
    }
    this.turnLinks = new Array<Int32Array>(slots).fill(NO_LINKS);
    this.turnKindOf = new Int8Array(slots);
    this.turnLeave = new Int32Array(slots).fill(-1);
    this.turnRank = Array.from({ length: slots }, () => []);
    for (const [key, list] of this.turns) {
      const d = Math.floor(key / (2 * m));
      const t = this.turnIndex(d, key % (2 * m));
      this.turnLinks[t] = list;
      this.turnKindOf[t] = this.turnKinds.get(key) ?? Turn.straight;
      let mask = 0;
      for (let k = 0; k < list.length; k += 2) {
        mask |= 1 << (list[k] ?? 0);
      }
      this.turnLeave[t] = list.length === 0 ? -1 : mask;
    }
  }

  /** Bit mask of the ranks of d that lane links take onto n; -1 (every lane) when none do. */
  leaveMask(d: number, n: number): number {
    const t = this.turnIndex(d, n);
    return t < 0 ? -1 : (this.turnLeave[t] ?? -1);
  }

  /** The index of the turn from d onto n in the turn* arrays; -1 when n doesn't leave where d arrives. */
  private turnIndex(d: number, n: number): number {
    if (d < 0 || n < 0 || this.tailOf[n] !== this.tailOf[d ^ 1]) {
      return -1;
    }
    return (this.turnBase[d] ?? 0) + (this.outPos[n] ?? 0);
  }

  /** Sine of the angle from arriving on a to leaving the junction back along b (b arrives there). */
  private cross(a: number, b: number): number {
    const ax = this.inX[a] ?? 0;
    const ay = this.inY[a] ?? 0;
    // b's arm leads away from the junction opposite to the way b arrives.
    return ax * -(this.inY[b] ?? 0) - ay * -(this.inX[b] ?? 0);
  }

  /** Whether the arm b arrives by is on the right of a driver arriving by a (between about 30° and 150°). */
  rightOf(a: number, b: number): boolean {
    return -this.rightSign * this.cross(a, b) > 0.5;
  }

  /** Whether a and b arrive head on, from opposite sides. */
  opposite(a: number, b: number): boolean {
    return (this.inX[a] ?? 0) * (this.inX[b] ?? 0) + (this.inY[a] ?? 0) * (this.inY[b] ?? 0) < -0.7;
  }

  /** Car lanes each way on directed edge d. */
  lanes(d: number): number {
    return Math.max(0, (this.rankStart[d + 1] ?? 0) - (this.rankStart[d] ?? 0));
  }

  /** A number for lane `rank` of directed edge d, from 0 to laneCount, the same for every vehicle. */
  key(d: number, rank: number): number {
    return (this.rankStart[d] ?? 0) + rank;
  }

  /** The lane of directed edge d nearest `right` metres right of travel; -1 when none is within half a lane. */
  rankOf(d: number, right: number): number {
    const first = this.rankStart[d] ?? 0;
    const count = this.lanes(d);
    let best = -1;
    let bestGap = 1.6;
    for (let r = 0; r < count; r++) {
      const gap = Math.abs((this.rankRight[first + r] ?? 0) - right);
      if (gap < bestGap) {
        bestGap = gap;
        best = r;
      }
    }
    return best;
  }

  /** Which way going from directed edge d onto n turns (Turn); straight on with no link. */
  turnKind(d: number, n: number): number {
    const t = this.turnIndex(d, n);
    return t < 0 ? Turn.straight : (this.turnKindOf[t] ?? Turn.straight);
  }

  /** The path through the node from lane `leave` of `from` to lane `enter` of d, by rank (see connector). */
  connectorByRank(from: number, leave: number, d: number, enter: number): Connector {
    if (from < 0 || from === d) {
      return NO_CONNECTOR;
    }
    const t = this.turnIndex(from, d);
    const key = leave * 16 + enter;
    const list = t >= 0 ? this.turnRank[t] : undefined;
    let connector =
      list !== undefined
        ? list[key]
        : this.looseConnectors.get((this.turnKey(from, d) * 16 + leave) * 16 + enter);
    if (connector === undefined) {
      connector = this.joins.connector(from, this.right(from, leave), d, this.right(d, enter));
      if (list !== undefined) {
        list[key] = connector;
      } else {
        this.looseConnectors.set((this.turnKey(from, d) * 16 + leave) * 16 + enter, connector);
      }
    }
    return connector;
  }

  /** Metres right of travel of lane `rank` (0 the inside one) on directed edge d; clamped to its lanes. */
  right(d: number, rank: number): number {
    const count = this.lanes(d);
    if (count === 0) {
      return 0;
    }
    const r = Math.min(Math.max(Math.round(rank), 0), count - 1);
    return this.rankRight[(this.rankStart[d] ?? 0) + r] ?? 0;
  }

  /** The kerb lane of directed edge d, metres right of travel. */
  kerb(d: number): number {
    return this.right(d, this.lanes(d) - 1);
  }

  /**
   * Where a car pulled in to the kerb of directed edge d stands, metres right
   * of travel: the parking strip, or a car's width past the kerb lane (into a
   * driveway) on a street without one.
   */
  pulledIn(d: number): number {
    const strip = this.parkingRight[d >> 1] ?? 0;
    return strip > 0 ? strip : this.kerb(d) + PULL_IN_DRIVEWAY;
  }

  /** Metres of lane on directed edge d, between the junctions. */
  laneLength(d: number): number {
    const e = d >> 1;
    return Math.max(0, (this.laneEnd[e] ?? 0) - (this.laneStart[e] ?? 0));
  }

  /** The share of its street, from → to, level with `along` metres into directed edge d's lane (alongOf's inverse). */
  shareOf(d: number, along: number): number {
    const e = d >> 1;
    const length = Math.max(this.roadLength[e] ?? 0, 1e-9);
    const s = (d & 1) === 0 ? (this.laneStart[e] ?? 0) + along : (this.laneEnd[e] ?? 0) - along;
    return Math.min(Math.max((d & 1) === 0 ? s / length : 1 - s / length, 0), 1);
  }

  /** Metres along directed edge d's lane level with share `t` of its street, from → to. */
  alongOf(d: number, t: number): number {
    const e = d >> 1;
    const s = t * (this.roadLength[e] ?? 0);
    const along = (d & 1) === 0 ? s - (this.laneStart[e] ?? 0) : (this.laneEnd[e] ?? 0) - s;
    return Math.min(Math.max(along, 0), this.laneLength(d));
  }

  /**
   * The lanes a vehicle takes from directed edge d onto n: one of Road Lab's
   * lane links between them, `choice` picking among them (a citizen, say).
   * With no link (straight back, or a dead end) the inside lanes for a turn
   * back, else the kerb lanes.
   */
  turn(d: number, n: number, choice: number): LaneTurn {
    const pairs = this.turns.get(this.turnKey(d, n));
    if (pairs !== undefined && pairs.length >= 2) {
      const k = Math.abs(Math.trunc(choice)) % (pairs.length / 2);
      return { leave: pairs[2 * k] ?? 0, enter: pairs[2 * k + 1] ?? 0 };
    }
    return n === (d ^ 1)
      ? { leave: 0, enter: 0 }
      : { leave: this.lanes(d) - 1, enter: this.lanes(n) - 1 };
  }

  /** The connector for `turn(d, n, choice)`, between those lanes: the same as `connector` makes, without its string key. */
  turnConnector(d: number, n: number, choice: number): Connector {
    if (d < 0 || d === n) {
      return NO_CONNECTOR;
    }
    const key = this.turnKey(d, n);
    const pairs = this.turns.get(key);
    const k =
      pairs !== undefined && pairs.length >= 2
        ? Math.abs(Math.trunc(choice)) % (pairs.length / 2)
        : 0;
    let list = this.turnConnectors.get(key);
    if (list === undefined) {
      list = [];
      this.turnConnectors.set(key, list);
    }
    let connector = list[k];
    if (connector === undefined) {
      const turn = this.turn(d, n, choice);
      connector = this.joins.connector(d, this.right(d, turn.leave), n, this.right(n, turn.enter));
      list[k] = connector;
    }
    return connector;
  }

  /** Every lane link from d onto n, as leave, enter pairs; empty when there is none. */
  links(d: number, n: number): Int32Array {
    const t = this.turnIndex(d, n);
    return t < 0 ? NO_LINKS : (this.turnLinks[t] ?? NO_LINKS);
  }

  /**
   * A spot `along` metres into directed edge d's lane, `right` metres right
   * of travel. Before the lane's start or past its end it carries on
   * straight, for a queue that overflows.
   */
  onLane(d: number, along: number, right: number): LanePlace {
    const e = d >> 1;
    const forward = (d & 1) === 0;
    const s = forward ? (this.laneStart[e] ?? 0) + along : (this.laneEnd[e] ?? 0) - along;
    const first = this.rowStart[e] ?? 0;
    const last = (this.rowStart[e + 1] ?? 0) - 1;
    let px = 0;
    let py = 0;
    let ux = 1;
    let uy = 0;
    if (last >= first) {
      // The row piece holding s, by bisection; past either end, the end piece.
      let lo = first;
      let hi = last;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if ((this.rowS[mid] ?? 0) <= s) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const s0 = this.rowS[lo] ?? 0;
      const s1 = this.rowS[hi] ?? 0;
      const f = hi > lo && s1 > s0 ? (s - s0) / (s1 - s0) : 0;
      const inside = Math.min(Math.max(f, 0), 1);
      const dx = lerp(this.rowDX[lo] ?? 1, this.rowDX[hi] ?? 1, inside);
      const dy = lerp(this.rowDY[lo] ?? 0, this.rowDY[hi] ?? 0, inside);
      const norm = Math.sqrt(dx * dx + dy * dy);
      ux = norm > 0 ? dx / norm : 1;
      uy = norm > 0 ? dy / norm : 0;
      const ax = this.rowX[lo] ?? 0;
      const ay = this.rowY[lo] ?? 0;
      if (hi > lo && f >= 0 && f <= 1) {
        px = lerp(ax, this.rowX[hi] ?? 0, f);
        py = lerp(ay, this.rowY[hi] ?? 0, f);
      } else {
        // Off the rows: straight on from the nearer end.
        const end = f > 1 || hi === lo ? hi : lo;
        const over = s - (this.rowS[end] ?? 0);
        px = (this.rowX[end] ?? 0) + ux * over;
        py = (this.rowY[end] ?? 0) + uy * over;
      }
    }
    // Road Lab's offset: right of its forward direction is (-dy, dx), with y down.
    const w = forward ? right : -right;
    const rx = px - uy * w;
    const ry = py + ux * w;
    const dx = forward ? ux : -ux;
    const dy = forward ? -uy : uy;
    const length = this.roadLength[e] ?? 0;
    return {
      x: rx,
      y: -ry,
      dx,
      dy,
      heading: PortableMath.atan2(dy, dx),
      edge: e,
      t: length > 0 ? s / length : 0,
    };
  }

  /**
   * The spot `s` metres along street e from its `from` node, `right` metres right of from → to.
   * Past the street's trimmed ends it carries on straight, as onLane does.
   */
  atS(e: number, s: number, right: number): LanePlace {
    return this.onLane(2 * e, s - (this.laneStart[e] ?? 0), right);
  }

  /** Metres along street e of its trimmed rows between `s0` and `s1`, exclusive, in order from s0. */
  rowsBetween(e: number, s0: number, s1: number): number[] {
    const out: number[] = [];
    const first = this.rowStart[e] ?? 0;
    const last = this.rowStart[e + 1] ?? 0;
    const lo = Math.min(s0, s1);
    const hi = Math.max(s0, s1);
    for (let i = first; i < last; i++) {
      const s = this.rowS[i] ?? 0;
      if (s > lo && s < hi) {
        out.push(s);
      }
    }
    return s0 <= s1 ? out : out.reverse();
  }

  /** The spot on street e's centre line at share `t` of it from `from` to `to`, facing that way. */
  centre(e: number, t: number): LanePlace {
    const along = t * (this.roadLength[e] ?? 0) - (this.laneStart[e] ?? 0);
    return this.onLane(2 * e, along, 0);
  }

  /**
   * The path through the node between `from` and d as connector has it, but
   * along a tram's rails (`xs`, `ys`, as Road Lab lays them) where they run:
   * straight on from `from`'s lane end to where they start, along them, and
   * straight on from where they end to d's lane start.
   */
  railConnector(
    from: number,
    leave: number,
    d: number,
    enter: number,
    xs: readonly number[],
    ys: readonly number[],
  ): Connector {
    const key = `${String(from)}>${String(d)}:${String(leave)}:${String(enter)}:${String(xs[0])},${String(ys[0])}:${String(xs.length)}`;
    const cached = this.joins.rails.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const a = this.onLane(from, this.laneLength(from), leave);
    const b = this.onLane(d, 0, enter);
    const px = [a.x];
    const py = [a.y];
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i] ?? 0;
      const y = ys[i] ?? 0;
      // Only what lies between the lane ends: the rails may start or end a little back along a lane.
      if ((x - a.x) * a.dx + (y - a.y) * a.dy > 0 && (b.x - x) * b.dx + (b.y - y) * b.dy > 0) {
        px.push(x);
        py.push(y);
      }
    }
    px.push(b.x);
    py.push(b.y);
    const pieces = px.slice(1).map((x, i) => line(px[i] ?? 0, py[i] ?? 0, x, py[i + 1] ?? 0));
    const { x, y, s } = sampled(pieces);
    const length = snap(s.at(-1) ?? 0);
    const bend = PortableMath.acos(Math.min(Math.max(a.dx * b.dx + a.dy * b.dy, -1), 1));
    const junction = this.tailOf[from ^ 1] ?? 0;
    const slot = this.junctionSlots[junction] ?? 0;
    this.junctionSlots[junction] = slot + 1;
    const connector = {
      id: this.joins.made++,
      junction,
      slot,
      length,
      bend,
      speed: turnSpeed(length, bend),
      x,
      y,
      s,
    };
    this.joins.rails.set(key, connector);
    return connector;
  }

  /** Node `junction`'s table of conflicts, grown to hold at least `size` connectors a side. */
  conflictTable(
    junction: number,
    size: number,
  ): { size: number; z: (Float64Array | null | undefined)[] } {
    const table = this.junctionConflicts[junction];
    if (table !== undefined && table.size >= size) {
      return table;
    }
    const grown = Math.max(size, 2 * (table?.size ?? 4));
    const z = new Array<Float64Array | null | undefined>(grown * grown).fill(undefined);
    if (table !== undefined) {
      for (let i = 0; i < table.size; i++) {
        for (let j = 0; j < table.size; j++) {
          z[i * grown + j] = table.z[i * table.size + j];
        }
      }
    }
    const next = { size: grown, z };
    this.junctionConflicts[junction] = next;
    return next;
  }

  /**
   * The line through a junction from lane end a to lane start b, sampled.
   * A turn goes straight on from a, rounds the corner on a circular arc and
   * carries on straight into b, as a driver does: the widest arc, one that
   * starts right at the nearer lane end, cut tighter only where a bus on it
   * would leave the asphalt or swing over a car `waiting` at another stop
   * line (the least bad if none is clear), or where it would cut the corner
   * over the traffic coming the other way: it keeps right of the centre line
   * of a's street, `keep.a` metres left of a, and of b's, `keep.b` left of b,
   * until past both (Infinity for a one-way street, where nobody comes back).
   * Straight on or turning (nearly) back, one cubic sized like an arc.
   */
  turnPath(
    a: LanePlace,
    b: LanePlace,
    waiting: readonly LanePlace[],
    keep: { readonly a: number; readonly b: number } = { a: Infinity, b: Infinity },
  ): { x: Float64Array; y: Float64Array; s: Float64Array } {
    const cross = a.dx * b.dy - a.dy * b.dx;
    const cos = Math.min(Math.max(a.dx * b.dx + a.dy * b.dy, -1), 1);
    const wx = b.x - a.x;
    const wy = b.y - a.y;
    // Where the lanes, carried on, meet: t metres on from a, u metres short of b.
    const t = Math.abs(cross) > 0.2 ? (wx * b.dy - wy * b.dx) / cross : -1;
    const u = Math.abs(cross) > 0.2 ? (wy * a.dx - wx * a.dy) / cross : -1;
    if (t <= 0 || u <= 0 || cos < TURN_FIT_COS) {
      const chord = Math.hypot(wx, wy);
      const handle = (2 * chord) / (3 * (1 + Math.sqrt((1 + cos) / 2)));
      return sampled([
        cubic(
          a.x,
          a.y,
          a.x + a.dx * handle,
          a.y + a.dy * handle,
          b.x - b.dx * handle,
          b.y - b.dy * handle,
          b.x,
          b.y,
        ),
      ]);
    }
    const theta = PortableMath.acos(cos);
    const most = Math.min(t, u);
    const build = (tangent: number): ((f: number) => [number, number])[] => {
      // The arc's ends, `tangent` metres either side of the meeting point, and its handles.
      const r = tangent / PortableMath.tan(theta / 2);
      const h = (4 / 3) * PortableMath.tan(theta / 4) * r;
      const p1x = a.x + a.dx * (t - tangent);
      const p1y = a.y + a.dy * (t - tangent);
      const p2x = b.x - b.dx * (u - tangent);
      const p2y = b.y - b.dy * (u - tangent);
      return [
        line(a.x, a.y, p1x, p1y),
        cubic(p1x, p1y, p1x + a.dx * h, p1y + a.dy * h, p2x - b.dx * h, p2y - b.dy * h, p2x, p2y),
        line(p2x, p2y, b.x, b.y),
      ];
    };
    // Every arc tried lies in the triangle of a, b and the meeting point: only the asphalt there counts.
    const mx = a.x + a.dx * t;
    const my = a.y + a.dy * t;
    const pad = TURN_BUS.length + 1;
    const minX = Math.min(a.x, b.x, mx) - pad;
    const maxX = Math.max(a.x, b.x, mx) + pad;
    const minY = Math.min(a.y, b.y, my) - pad;
    const maxY = Math.max(a.y, b.y, my) + pad;
    const asphalt = this.asphalt.length > 0;
    const near: Asphalt[] = [];
    const rings: string[] = [];
    for (let i = 0; i < this.asphalt.length; i++) {
      const q = this.asphalt[i];
      if (q !== undefined && q.maxX >= minX && q.minX <= maxX && q.maxY >= minY && q.minY <= maxY) {
        near.push(q);
        const key = this.ringKeys[i] ?? ringKey(q.xs, q.ys);
        this.ringKeys[i] = key;
        rings.push(key);
      }
    }
    return this.memo.path(turnKey(a, b, waiting, keep, rings, asphalt), () =>
      this.fitTurn(a, b, waiting, keep, { most, near, asphalt, build }),
    );
  }

  /** The widest arc (`build` of a tangent, at most `most` metres) that keeps a bus on the asphalt. */
  private fitTurn(
    a: LanePlace,
    b: LanePlace,
    waiting: readonly LanePlace[],
    keep: { readonly a: number; readonly b: number },
    fit: {
      most: number;
      near: readonly Asphalt[];
      asphalt: boolean;
      build: (tangent: number) => ((f: number) => [number, number])[];
    },
  ): { x: Float64Array; y: Float64Array; s: Float64Array } {
    const { most, near, asphalt, build } = fit;
    // From the widest arc, tighter until a bus keeps to the asphalt and clear of waiting cars; else the least bad.
    const step = Math.max(TURN_FIT_STEP, most / TURN_FIT_TRIES);
    let best = most;
    let bestOff = Infinity;
    for (let tangent = most; tangent > 0.5; tangent -= step) {
      const path = sampled(build(tangent));
      const off =
        oncoming(path, a, b, keep) + offRoad(path, a, b, near, waiting, asphalt, bestOff - 1e-6);
      if (off < bestOff - 1e-6) {
        best = tangent;
        bestOff = off;
      }
      if (off === 0) {
        break;
      }
    }
    return sampled(build(best));
  }

  /**
   * Where a vehicle is `along` metres into directed edge d: on the connector
   * in from `from` (left `leave` metres right of travel) while negative,
   * then on the lane, moving from `enter` to `exit` metres right of travel
   * over the last LANE_CHANGE metres (core's laneAt). Further back than the
   * connector is long, it is still on the end of `from`'s lane: a vehicle
   * that has started through the junction but not yet reached it.
   *
   * With `axles` (half the wheelbase, metres) a vehicle with any wheels in
   * the junction stands on its two axles: both on the path, its middle
   * between them and facing from the back one to the front, so a long one
   * swings in round a corner as a real one does, not out at both ends.
   * `through` is the path to take through the junction (a tram's rails),
   * if not the usual one.
   */
  place(
    from: number,
    leave: number,
    d: number,
    enter: number,
    exit: number,
    along: number,
    axles = 0,
    through?: Connector,
  ): LanePlace {
    if (axles > 0 && along - axles < 0 && from >= 0 && from !== d) {
      const connector = through ?? this.joins.connector(from, leave, d, enter);
      if (along + axles > -connector.length) {
        const front = this.place(from, leave, d, enter, exit, along + axles, 0, connector);
        const back = this.place(from, leave, d, enter, exit, along - axles, 0, connector);
        const dx = front.x - back.x;
        const dy = front.y - back.y;
        const n = Math.hypot(dx, dy) || 1;
        // The street and share along it from the car's middle, for its height there: an axle's
        // would put it up or down a ramp, and jump from one to the other.
        const { edge, t } = this.place(from, leave, d, enter, exit, along, 0, connector);
        return {
          edge,
          t,
          x: (front.x + back.x) / 2,
          y: (front.y + back.y) / 2,
          dx: dx / n,
          dy: dy / n,
          heading: PortableMath.atan2(dy, dx),
        };
      }
    }
    if (along < 0 && from >= 0 && from !== d) {
      const connector = through ?? this.joins.connector(from, leave, d, enter);
      if (along < -connector.length) {
        return this.onLane(from, this.laneLength(from) + connector.length + along, leave);
      }
      return this.joins.onConnector(connector, connector.length + along, d);
    }
    const length = this.laneLength(d);
    return this.onLane(d, along, laneAt(enter, exit, along, length));
  }

  /**
   * Where a vehicle is `along` metres into directed edge d, as place, but
   * across the lane moving from `rightFrom` to `rightTo` metres right of
   * travel, `shift` of the way (0 to 1, eased), over a lane change
   * `span` metres long: turned along the way it steers across.
   */
  placeShift(
    from: number,
    leave: number,
    d: number,
    enter: number,
    rightFrom: number,
    rightTo: number,
    shift: number,
    span: number,
    along: number,
    axles = 0,
  ): LanePlace {
    if (along - axles < 0 && from >= 0 && from !== d) {
      return this.place(from, leave, d, enter, enter, along, axles);
    }
    const f = Math.min(Math.max(shift, 0), 1);
    const eased = f * f * (3 - 2 * f);
    const place = this.onLane(d, along, rightFrom + (rightTo - rightFrom) * eased);
    if (rightFrom === rightTo || span <= 0) {
      return place;
    }
    // Sideways metres per metre on, from the slope of the easing; right of travel turns clockwise.
    const slope = ((rightTo - rightFrom) * 6 * f * (1 - f)) / span;
    const turn = -PortableMath.atan(slope);
    const cos = PortableMath.cos(turn);
    const sin = PortableMath.sin(turn);
    const dx = place.dx * cos - place.dy * sin;
    const dy = place.dx * sin + place.dy * cos;
    return { ...place, dx, dy, heading: PortableMath.atan2(dy, dx) };
  }

  private turnKey(d: number, n: number): number {
    return d * 2 * this.edgeCount + n;
  }

  connector(from: number, leave: number, d: number, enter: number): Connector {
    return this.joins.connector(from, leave, d, enter);
  }

  parting(a: Connector, b: Connector): number {
    return this.joins.parting(a, b);
  }

  conflict(a: Connector, b: Connector): Float64Array | null {
    return this.joins.conflict(a, b);
  }

  onConnector(connector: Connector, u: number, d: number): LanePlace {
    return this.joins.onConnector(connector, u, d);
  }
}

/**
 * Metres of a turn's path that cut the corner over the lanes the other way:
 * more than `keep.a` metres left of a's line and `keep.b` left of b's at once,
 * over both streets' centre lines (a left turn swinging in too early).
 */
function oncoming(
  path: { x: Float64Array; y: Float64Array; s: Float64Array },
  a: LanePlace,
  b: LanePlace,
  keep: { readonly a: number; readonly b: number },
): number {
  if (keep.a === Infinity || keep.b === Infinity) {
    return 0;
  }
  const { x, y, s } = path;
  let over = 0;
  for (let i = 1; i < s.length; i++) {
    const px = x[i] ?? 0;
    const py = y[i] ?? 0;
    const leftOfA = a.dx * (py - a.y) - a.dy * (px - a.x);
    const leftOfB = b.dx * (py - b.y) - b.dy * (px - b.x);
    if (leftOfA > keep.a && leftOfB > keep.b) {
      over += (s[i] ?? 0) - (s[i - 1] ?? 0);
    }
  }
  return over;
}

/** A rail path's key: the edges it joins and its lane offsets at each end, to the centimetre. */
export function railKey(from: number, leave: number, d: number, enter: number): string {
  return `${String(from)}>${String(d)}:${String(Math.round(leave * 100))}:${String(Math.round(enter * 100))}`;
}
