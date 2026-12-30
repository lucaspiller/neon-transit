import type { City } from '@neon-transit/core';
import { cityRoads, LANE_CHANGE, laneAt, PortableMath } from '@neon-transit/core';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { priorities } from '@neon-transit/roadlab/priority.ts';
import { isReservationLane, laneOffset, types } from '@neon-transit/roadlab/network.ts';
import { end as zebraEnd, zebraDepth, zebras } from '@neon-transit/roadlab/zebras.ts';
import { TURN_LATERAL, TURN_MIN_SPEED } from './tuning.ts';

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

/** A spot on a lane or connector, in city space. */
export interface LanePlace {
  readonly x: number;
  readonly y: number;
  /** Way of travel: a unit vector, and atan2 of it. */
  readonly dx: number;
  readonly dy: number;
  readonly heading: number;
  /** The street under it and the share along it from `from` to `to`, for its height. */
  readonly edge: number;
  readonly t: number;
}

/** A path through a node from the end of one lane to the start of the next. */
export interface Connector {
  /** A number for it, unique among connectors (-1 for none). */
  readonly id: number;
  /** The node it goes through, and a number for it among that node's connectors (-1 for none). */
  readonly junction: number;
  readonly slot: number;
  /** Metres. */
  readonly length: number;
  /** Radians it turns through, end to end (0 straight on). */
  readonly bend: number;
  /** Fastest a vehicle takes it, m/s (see turnSpeed). */
  readonly speed: number;
  /** Points in city space, and metres from the start to each. */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly s: Float64Array;
}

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
/** Fastest a vehicle takes a connector `length` metres long turning through `bend` radians. */
export function turnSpeed(length: number, bend: number): number {
  if (bend < 0.15 || length <= 0) {
    return Infinity;
  }
  return Math.max(TURN_MIN_SPEED, Math.sqrt((TURN_LATERAL * length) / bend));
}

/** Points on a connector. */
/** Metres between two paths' centre lines closer than which cars on them would touch (a car's width and a little). */
const CONFLICT_GAP = 2.2;
/** Metres apart two paths start within which they leave the same lane. */
const SAME_LANE = 1;
/** Metres between the points a connector is sampled at. */
const CONNECTOR_STEP = 0.5;
/** Metres the arc of a turn is shortened by at a time, fitting it to the asphalt. */
const TURN_FIT_STEP = 0.25;
/** Most tangent lengths tried fitting a turn: past that, longer steps. */
const TURN_FIT_TRIES = 40;
/** Turns sharper than this (cosine; about 160 degrees) are not fitted: one cubic instead. */
const TURN_FIT_COS = -0.94;
/** A car waiting at a stop line, as turns keep clear of it: metres from the lane end to its middle, half its length and width (with a little room). */
const WAITING_CAR = { stand: 2.6, length: 2.5, width: 1.15 } as const;
/** A box's corners, as multiples of its half length and half width. */
const CORNERS = [
  [1, 1],
  [1, -1],
  [-1, -1],
  [-1, 1],
] as const;
/** The body that must stay on the asphalt through a turn, metres: a bus's half length and width, and half its wheelbase. */
const TURN_BUS = { length: 6, width: 1.25, axles: 3 } as const;

interface Asphalt {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

/** Whether (px, py) is inside ring q (even-odd). */
/** Whether a point is inside the box `length` by `width` metres either side of a spot, facing its way. */
function inBox(
  at: { x: number; y: number; dx: number; dy: number },
  length: number,
  width: number,
  px: number,
  py: number,
): boolean {
  const ex = px - at.x;
  const ey = py - at.y;
  return Math.abs(ex * at.dx + ey * at.dy) <= length && Math.abs(ey * at.dx - ex * at.dy) <= width;
}

function inRing(q: Asphalt, px: number, py: number): boolean {
  if (px < q.minX || px > q.maxX || py < q.minY || py > q.maxY) {
    return false;
  }
  let inside = false;
  const { xs, ys } = q;
  for (let i = 0, j = xs.length - 1; i < xs.length; j = i++) {
    const yi = ys[i] ?? 0;
    const yj = ys[j] ?? 0;
    if (yi > py !== yj > py) {
      const xi = xs[i] ?? 0;
      const xj = xs[j] ?? 0;
      if (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/** A straight piece, f from 0 to 1. */
function line(x0: number, y0: number, x1: number, y1: number): (f: number) => [number, number] {
  return (f) => [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
}

/** A cubic Bézier piece, f from 0 to 1. */
function cubic(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): (f: number) => [number, number] {
  return (f) => {
    const v = 1 - f;
    return [
      v * v * v * x0 + 3 * v * v * f * x1 + 3 * v * f * f * x2 + f * f * f * x3,
      v * v * v * y0 + 3 * v * v * f * y1 + 3 * v * f * f * y2 + f * f * f * y3,
    ];
  };
}

/** Pieces joined end to end, sampled about every CONNECTOR_STEP metres (each piece's length guessed from a coarse pass). */
function sampled(pieces: readonly ((f: number) => [number, number])[]): {
  x: Float64Array;
  y: Float64Array;
  s: Float64Array;
} {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const piece of pieces) {
    let rough = 0;
    let [px, py] = piece(0);
    for (let k = 1; k <= 8; k++) {
      const [qx, qy] = piece(k / 8);
      rough += Math.hypot(qx - px, qy - py);
      px = qx;
      py = qy;
    }
    if (rough < 1e-6) {
      continue;
    }
    const steps = Math.max(2, Math.ceil(rough / CONNECTOR_STEP));
    for (let k = xs.length === 0 ? 0 : 1; k <= steps; k++) {
      const [qx, qy] = piece(k / steps);
      xs.push(qx);
      ys.push(qy);
    }
  }
  if (xs.length === 0) {
    const [qx, qy] = pieces[0]?.(0) ?? [0, 0];
    xs.push(qx, qx);
    ys.push(qy, qy);
  }
  const s = new Float64Array(xs.length);
  for (let i = 1; i < xs.length; i++) {
    s[i] =
      (s[i - 1] ?? 0) +
      Math.hypot((xs[i] ?? 0) - (xs[i - 1] ?? 0), (ys[i] ?? 0) - (ys[i - 1] ?? 0));
  }
  return { x: Float64Array.from(xs), y: Float64Array.from(ys), s };
}
const NO_CONNECTOR: Connector = {
  id: -1,
  junction: -1,
  slot: -1,
  length: 0,
  bend: 0,
  speed: Infinity,
  x: new Float64Array(0),
  y: new Float64Array(0),
  s: new Float64Array(0),
};

const cache = new WeakMap<City, StreetLanes>();

/** The city's lanes, worked out once per city. */
export function streetLanes(city: City): StreetLanes {
  let lanes = cache.get(city);
  if (lanes === undefined) {
    lanes = new StreetLanes(city);
    cache.set(city, lanes);
  }
  return lanes;
}

const NO_LINKS = new Int32Array(0);

export class StreetLanes {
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
  private readonly connectors = new Map<string, Connector>();
  /** Connectors made so far, for their ids. */
  private made = 0;
  private readonly rails = new Map<string, Connector>();
  /** Turns by directed edge in and out (see turnIndex): links, kind and connectors by rank. */
  private readonly turnBase: Int32Array;
  private readonly outPos: Int32Array;
  private readonly tailOf: Int32Array;
  private readonly turnLinks: Int32Array[];
  private readonly turnKindOf: Int8Array;
  /** Per turn slot: lanes.leaveMask's answer. */
  private readonly turnLeave: Int32Array;
  private readonly turnRank: Connector[][];
  /** Connectors by rank for turns with no lane link (back the way it came, a dead end). */
  private readonly looseConnectors = new Map<number, Connector>();
  /** Per directed edge: its Standing at the junction it arrives at. */
  readonly standing: Int8Array;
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
  private readonly arrivals = new Map<number, number[]>();
  /**
   * Per connector id, then per the other connector's id, where they come too close to pass side
   * by side (see conflict). Keyed in two steps so both keys stay small integers, which Maps
   * look up much faster than a combined key past 2^31.
   */
  private readonly conflicts: (Map<number, Float64Array | null> | undefined)[] = [];
  /** Per node, how many connectors through it there are so far (Connector.slot). */
  private readonly junctionSlots: number[] = [];
  /**
   * Per node, conflict's answers for pairs of connectors through it, at
   * a.slot * size + b.slot: conflict runs for every pair of vehicles in a
   * junction every tick, so this is a plain array, not a map.
   */
  private readonly junctionConflicts: (
    { size: number; z: (Float64Array | null | undefined)[] } | undefined
  )[] = [];
  private readonly partings: (Map<number, number> | undefined)[] = [];
  /** Road Lab's asphalt (streets, junctions, bends, transitions) in city space, for keeping turns on it. */
  private readonly asphalt: Asphalt[];

  constructor(city: City) {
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
    const rows: { s: number; x: number; y: number; dx: number; dy: number }[] = [];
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
        rows.push({ s: row.s, x: row.p.x, y: row.p.y, dx: row.dir.x, dy: row.dir.y });
      }
      this.rowStart[e + 1] = rows.length;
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
    this.rowS = Float64Array.from(rows, (r) => r.s);
    this.rowX = Float64Array.from(rows, (r) => r.x);
    this.rowY = Float64Array.from(rows, (r) => r.y);
    this.rowDX = Float64Array.from(rows, (r) => r.dx);
    this.rowDY = Float64Array.from(rows, (r) => r.dy);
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
      const xs = Float64Array.from(ring, (q) => q.x);
      const ys = Float64Array.from(ring, (q) => -q.y);
      return [
        {
          xs,
          ys,
          minX: Math.min(...xs),
          maxX: Math.max(...xs),
          minY: Math.min(...ys),
          maxY: Math.max(...ys),
        },
      ];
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
      connector = this.connector(from, this.right(from, leave), d, this.right(d, enter));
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
      connector = this.connector(d, this.right(d, turn.leave), n, this.right(n, turn.enter));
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
      t: length > 0 ? Math.min(Math.max(s / length, 0), 1) : 0,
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
   * The path through the node between `from` and d: from `from`'s lane end,
   * `leave` metres right of travel, to the start of d's lane, `enter` metres
   * right, leaving and arriving along the lanes (see turnPath). Empty with no edge before, or the same edge.
   */
  connector(from: number, leave: number, d: number, enter: number): Connector {
    if (from < 0 || from === d) {
      return NO_CONNECTOR;
    }
    const key = `${String(from)}>${String(d)}:${String(leave)}:${String(enter)}`;
    const cached = this.connectors.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const a = this.onLane(from, this.laneLength(from), leave);
    const b = this.onLane(d, 0, enter);
    const { x, y, s } = this.turnPath(a, b, this.waiting(from, leave));
    const length = snap(s.at(-1) ?? 0);
    const bend = PortableMath.acos(Math.min(Math.max(a.dx * b.dx + a.dy * b.dy, -1), 1));
    const junction = this.tailOf[from ^ 1] ?? 0;
    const slot = this.junctionSlots[junction] ?? 0;
    this.junctionSlots[junction] = slot + 1;
    const connector = {
      id: this.made++,
      junction,
      slot,
      length,
      bend,
      speed: turnSpeed(length, bend),
      x,
      y,
      s,
    };
    this.connectors.set(key, connector);
    return connector;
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
    const cached = this.rails.get(key);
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
      id: this.made++,
      junction,
      slot,
      length,
      bend,
      speed: turnSpeed(length, bend),
      x,
      y,
      s,
    };
    this.rails.set(key, connector);
    return connector;
  }

  /**
   * Two connectors out of the same lane: metres along a from which it is
   * clear of b (further than CONFLICT_GAP from it), so that a vehicle on a
   * with its back past there no longer holds up one on b.
   */
  parting(a: Connector, b: Connector): number {
    let partings = this.partings[a.id];
    if (partings === undefined) {
      partings = new Map();
      this.partings[a.id] = partings;
    }
    const cached = partings.get(b.id);
    if (cached !== undefined) {
      return cached;
    }
    const close = CONFLICT_GAP * CONFLICT_GAP;
    let at = a.length;
    for (let i = 0; i < a.x.length; i++) {
      const ax = a.x[i] ?? 0;
      const ay = a.y[i] ?? 0;
      let near = false;
      for (let j = 0; j < b.x.length && !near; j++) {
        const dx = (b.x[j] ?? 0) - ax;
        const dy = (b.y[j] ?? 0) - ay;
        near = dx * dx + dy * dy < close;
      }
      if (!near) {
        at = a.s[i] ?? 0;
        break;
      }
    }
    partings.set(b.id, at);
    return at;
  }

  /** Node `junction`'s table of conflicts, grown to hold at least `size` connectors a side. */
  private conflictTable(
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

  private conflictsOf(id: number): Map<number, Float64Array | null> {
    let map = this.conflicts[id];
    if (map === undefined) {
      map = new Map();
      this.conflicts[id] = map;
    }
    return map;
  }

  /**
   * Where two paths through the same junction come close enough that cars on
   * both would touch: metres into a where that stretch starts and ends, then
   * the same into b. Null when they never do, or when they start from the
   * same lane (cars on them follow each other there).
   */
  conflict(a: Connector, b: Connector): Float64Array | null {
    if (a.id < 0 || b.id < 0 || a.id === b.id) {
      return null;
    }
    const same = a.junction === b.junction;
    const table = same ? this.junctionConflicts[a.junction] : undefined;
    if (table !== undefined && a.slot < table.size && b.slot < table.size) {
      const kept = table.z[a.slot * table.size + b.slot];
      if (kept !== undefined) {
        return kept;
      }
    } else if (!same) {
      const cached = this.conflictsOf(a.id).get(b.id);
      if (cached !== undefined) {
        return cached;
      }
    }
    let result: Float64Array | null = null;
    const n = a.x.length;
    const m = b.x.length;
    const startGap = Math.hypot((a.x[0] ?? 0) - (b.x[0] ?? 0), (a.y[0] ?? 0) - (b.y[0] ?? 0));
    if (startGap > SAME_LANE) {
      let aIn = Infinity;
      let aOut = -Infinity;
      let bIn = Infinity;
      let bOut = -Infinity;
      const close = CONFLICT_GAP * CONFLICT_GAP;
      for (let i = 0; i < n; i++) {
        const ax = a.x[i] ?? 0;
        const ay = a.y[i] ?? 0;
        for (let j = 0; j < m; j++) {
          const dx = (b.x[j] ?? 0) - ax;
          const dy = (b.y[j] ?? 0) - ay;
          if (dx * dx + dy * dy < close) {
            const sa = a.s[i] ?? 0;
            const sb = b.s[j] ?? 0;
            aIn = Math.min(aIn, sa);
            aOut = Math.max(aOut, sa);
            bIn = Math.min(bIn, sb);
            bOut = Math.max(bOut, sb);
          }
        }
      }
      if (aIn <= aOut) {
        result = Float64Array.of(aIn, aOut, bIn, bOut);
      }
    }
    const reverse =
      result === null
        ? null
        : Float64Array.of(result[2] ?? 0, result[3] ?? 0, result[0] ?? 0, result[1] ?? 0);
    if (same) {
      const z = this.conflictTable(a.junction, Math.max(a.slot, b.slot) + 1);
      z.z[a.slot * z.size + b.slot] = result;
      z.z[b.slot * z.size + a.slot] = reverse;
    } else {
      this.conflictsOf(a.id).set(b.id, result);
      this.conflictsOf(b.id).set(a.id, reverse);
    }
    return result;
  }

  /**
   * Cars waiting at the stop lines of the junction at the head of `from`,
   * one in each lane but the one a vehicle leaves from (`leave` metres right
   * of travel): what a turn must swing clear of.
   */
  private waiting(from: number, leave: number): LanePlace[] {
    if (this.arrivals.size === 0) {
      for (let e = 0; e < 2 * this.edgeCount; e++) {
        const node = this.tailOf[e ^ 1] ?? 0;
        let list = this.arrivals.get(node);
        if (list === undefined) {
          list = [];
          this.arrivals.set(node, list);
        }
        list.push(e);
      }
    }
    const out: LanePlace[] = [];
    for (const e of this.arrivals.get(this.tailOf[from ^ 1] ?? 0) ?? []) {
      for (let k = 0; k < this.lanes(e); k++) {
        const right = this.right(e, k);
        if (e !== from || right !== leave) {
          out.push(this.onLane(e, this.laneLength(e) - WAITING_CAR.stand, right));
        }
      }
    }
    return out;
  }

  /**
   * The line through a junction from lane end a to lane start b, sampled.
   * A turn goes straight on from a, rounds the corner on a circular arc and
   * carries on straight into b, as a driver does: the widest arc, one that
   * starts right at the nearer lane end, cut tighter only where a bus on it
   * would leave the asphalt or swing over a car `waiting` at another stop
   * line (the least bad if none is clear).
   * Straight on or turning (nearly) back, one cubic sized like an arc.
   */
  private turnPath(
    a: LanePlace,
    b: LanePlace,
    waiting: readonly LanePlace[],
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
    const near = this.asphalt.filter(
      (q) => q.maxX >= minX && q.minX <= maxX && q.maxY >= minY && q.minY <= maxY,
    );
    // From the widest arc, tighter until a bus keeps to the asphalt and clear of waiting cars; else the least bad.
    const step = Math.max(TURN_FIT_STEP, most / TURN_FIT_TRIES);
    let best = most;
    let bestOff = Infinity;
    for (let tangent = most; tangent > 0.5; tangent -= step) {
      const off = this.offRoad(sampled(build(tangent)), a, b, near, waiting);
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
   * Metres of a sampled path from a to b along which a bus on it (TURN_BUS,
   * standing on its axles as place puts it) is off the asphalt or touching a
   * car `waiting` at a stop line, by the share of its body that is.
   */
  private offRoad(
    path: { x: Float64Array; y: Float64Array; s: Float64Array },
    a: LanePlace,
    b: LanePlace,
    near: readonly Asphalt[],
    waiting: readonly LanePlace[],
  ): number {
    const asphalt = this.asphalt.length > 0;
    const { x, y, s } = path;
    const last = s.length - 1;
    const total = s[last] ?? 0;
    // A point `u` metres along the path, on along the lanes either side of it.
    let k = 0;
    const at = (u: number): [number, number] => {
      if (u <= 0) {
        return [a.x + a.dx * u, a.y + a.dy * u];
      }
      if (u >= total) {
        return [b.x + b.dx * (u - total), b.y + b.dy * (u - total)];
      }
      while (k > 0 && (s[k] ?? 0) > u) {
        k--;
      }
      while (k < last - 1 && (s[k + 1] ?? 0) < u) {
        k++;
      }
      const s0 = s[k] ?? 0;
      const f = (u - s0) / Math.max((s[k + 1] ?? 0) - s0, 1e-9);
      return [lerp(x[k] ?? 0, x[k + 1] ?? 0, f), lerp(y[k] ?? 0, y[k + 1] ?? 0, f)];
    };
    const { length, width, axles } = TURN_BUS;
    let off = 0;
    for (let i = 1; i <= last; i++) {
      const u = s[i] ?? 0;
      const [fx, fy] = at(u + axles);
      const [bx, by] = at(u - axles);
      const n = Math.hypot(fx - bx, fy - by) || 1;
      const dx = (fx - bx) / n;
      const dy = (fy - by) / n;
      const cx = (fx + bx) / 2;
      const cy = (fy + by) / 2;
      const step = u - (s[i - 1] ?? 0);
      // Its corners and points along its sides, which a kerb's corner can poke into.
      for (let l = -length; l <= length; l += length / 2) {
        for (const w of [width, -width]) {
          const px = cx + dx * l - dy * w;
          const py = cy + dy * l + dx * w;
          if (asphalt && !near.some((q) => inRing(q, px, py))) {
            off += step / 10;
          }
          if (waiting.some((car) => inBox(car, WAITING_CAR.length, WAITING_CAR.width, px, py))) {
            off += step / 10;
          }
        }
      }
      // And a waiting car's corners, which can poke into its side.
      for (const car of waiting) {
        for (const [l, w] of CORNERS) {
          const px = car.x + car.dx * l * WAITING_CAR.length - car.dy * w * WAITING_CAR.width;
          const py = car.y + car.dy * l * WAITING_CAR.length + car.dx * w * WAITING_CAR.width;
          if (inBox({ x: cx, y: cy, dx, dy }, length, width, px, py)) {
            off += step / 10;
          }
        }
      }
    }
    return off;
  }

  /** A spot `u` metres into a connector onto directed edge d (at its tail node, for the height). */
  onConnector(connector: Connector, u: number, d: number): LanePlace {
    const { x, y, s } = connector;
    const last = s.length - 1;
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((s[mid] ?? 0) <= u) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const s0 = s[lo] ?? 0;
    const s1 = s[hi] ?? 0;
    const f = s1 > s0 ? Math.min(Math.max((u - s0) / (s1 - s0), 0), 1) : 0;
    // Facing: the piece's direction, eased towards its neighbours' so it turns smoothly, not in steps.
    const dir = (k: number): [number, number] => {
      const i0 = Math.min(Math.max(k, 0), last - 1);
      const ex = (x[i0 + 1] ?? 0) - (x[i0] ?? 0);
      const ey = (y[i0 + 1] ?? 0) - (y[i0] ?? 0);
      const n = Math.sqrt(ex * ex + ey * ey) || 1;
      return [ex / n, ey / n];
    };
    const [cx, cy] = dir(lo);
    const [nx, ny] = f < 0.5 ? dir(lo - 1) : dir(lo + 1);
    const w = f < 0.5 ? 0.5 - f : f - 0.5;
    const hx = cx * (1 - w) + nx * w;
    const hy = cy * (1 - w) + ny * w;
    const norm = Math.sqrt(hx * hx + hy * hy) || 1;
    return {
      x: lerp(x[lo] ?? 0, x[hi] ?? 0, f),
      y: lerp(y[lo] ?? 0, y[hi] ?? 0, f),
      dx: hx / norm,
      dy: hy / norm,
      heading: PortableMath.atan2(hy, hx),
      edge: d >> 1,
      t: (d & 1) === 0 ? 0 : 1,
    };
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
      const connector = through ?? this.connector(from, leave, d, enter);
      if (along + axles > -connector.length) {
        const front = this.place(from, leave, d, enter, exit, along + axles, 0, connector);
        const back = this.place(from, leave, d, enter, exit, along - axles, 0, connector);
        const dx = front.x - back.x;
        const dy = front.y - back.y;
        const n = Math.hypot(dx, dy) || 1;
        const mid = along < 0 ? back : front;
        return {
          ...mid,
          x: (front.x + back.x) / 2,
          y: (front.y + back.y) / 2,
          dx: dx / n,
          dy: dy / n,
          heading: PortableMath.atan2(dy, dx),
        };
      }
    }
    if (along < 0 && from >= 0 && from !== d) {
      const connector = through ?? this.connector(from, leave, d, enter);
      if (along < -connector.length) {
        return this.onLane(from, this.laneLength(from) + connector.length + along, leave);
      }
      return this.onConnector(connector, connector.length + along, d);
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
}

/** A rail path's key: the edges it joins and its lane offsets at each end, to the centimetre. */
export function railKey(from: number, leave: number, d: number, enter: number): string {
  return `${String(from)}>${String(d)}:${String(Math.round(leave * 100))}:${String(Math.round(enter * 100))}`;
}

/** A point of a route's line, with the street under it for the height (see LanePlace). */
export interface RoutePoint {
  readonly x: number;
  readonly y: number;
  readonly edge: number;
  readonly t: number;
}

/**
 * The line vehicles take along a route of directed edges: each lane, cut
 * every `step` metres and where its lane change starts, and the connectors
 * between them; back into the first when `closed`. `lanes` holds 2 offsets
 * per edge (entering and leaving, metres right of travel; the kerb lane
 * when missing), and `shift(k)` moves edge k's line that far left.
 * `rails`, by railKey, holds a tram's paths through junctions: taken
 * instead of the lanes' own where there is one (see railPaths).
 */
export function routeLine(
  lanes: StreetLanes,
  edges: ArrayLike<number>,
  offsets: ArrayLike<number> | undefined,
  shift: (k: number) => number,
  closed: boolean,
  step: number,
  rails?: ReadonlyMap<string, Connector>,
): RoutePoint[] {
  const P = edges.length;
  const enter = (k: number): number => (offsets?.[2 * k] ?? lanes.kerb(edges[k] ?? 0)) - shift(k);
  const leave = (k: number): number =>
    (offsets?.[2 * k + 1] ?? lanes.kerb(edges[k] ?? 0)) - shift(k);
  const points: RoutePoint[] = [];
  const join = (k: number, next: number): void => {
    const from = edges[k] ?? 0;
    const d = edges[next] ?? 0;
    const rail = rails?.get(
      railKey(
        from,
        offsets?.[2 * k + 1] ?? lanes.kerb(from),
        d,
        offsets?.[2 * next] ?? lanes.kerb(d),
      ),
    );
    if (rail !== undefined) {
      // Along the rails, moved left as the lanes either side are, blending from one to the other.
      const { x, y, s: along } = rail;
      const total = along.at(-1) ?? 1;
      for (let i = 1; i + 1 < along.length; i++) {
        const dx = (x[i + 1] ?? 0) - (x[i - 1] ?? 0);
        const dy = (y[i + 1] ?? 0) - (y[i - 1] ?? 0);
        const l = Math.hypot(dx, dy) || 1;
        const f = (along[i] ?? 0) / total;
        const left = shift(k) * (1 - f) + shift(next) * f;
        points.push({
          x: (x[i] ?? 0) - (dy / l) * left,
          y: (y[i] ?? 0) + (dx / l) * left,
          edge: d >> 1,
          t: (d & 1) === 0 ? 0 : 1,
        });
      }
      return;
    }
    const connector = lanes.connector(from, leave(k), d, enter(next));
    for (let i = 1; i + 1 < connector.s.length; i++) {
      points.push({
        x: connector.x[i] ?? 0,
        y: connector.y[i] ?? 0,
        edge: d >> 1,
        t: (d & 1) === 0 ? 0 : 1,
      });
    }
  };
  for (let k = 0; k < P; k++) {
    const d = edges[k] ?? 0;
    const length = lanes.laneLength(d);
    const steps = Math.max(1, Math.ceil(length / step));
    const alongs: number[] = [];
    for (let i = 0; i <= steps; i++) {
      alongs.push((length * i) / steps);
    }
    const a = enter(k);
    const b = leave(k);
    const turn = length - Math.min(LANE_CHANGE, length);
    if (a !== b && turn > 0 && turn < length) {
      alongs.push(turn);
      alongs.sort((p, q) => p - q);
    }
    for (const along of alongs) {
      const place = lanes.onLane(d, along, laneAt(a, b, along, length));
      points.push({ x: place.x, y: place.y, edge: place.edge, t: place.t });
    }
    if (k + 1 < P) {
      join(k, k + 1);
    } else if (closed && P > 1) {
      join(k, 0);
    }
  }
  const first = points[0];
  if (closed && first !== undefined) {
    points.push(first);
  }
  return points;
}

/**
 * Rounds metres to a 1/1024 m grid. Road Lab's layout uses trigonometry, which
 * can differ in the last bit between JavaScript engines; lengths that become
 * sim state are snapped so Node and the browser's worker agree.
 */
function snap(metres: number): number {
  return Math.round(metres * 1024) / 1024;
}

function lerp(a: number, b: number, f: number): number {
  return a + (b - a) * f;
}
