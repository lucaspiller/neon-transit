import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { giveWays } from '@neon-transit/roadlab/giveway.ts';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { atDistance, required } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Network, RoadType, TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import {
  carriageHalf,
  isReservationLane,
  laneOffset,
  reservationHalf,
  travelDirection,
  types,
} from '@neon-transit/roadlab/network.ts';
import { priorities } from '@neon-transit/roadlab/priority.ts';
import { end, zebraDepth, zebras } from '@neon-transit/roadlab/zebras.ts';
import type { SignalPlan } from '@neon-transit/sim';
import { makePlan, walkClear } from '@neon-transit/sim';

/**
 * Where the traffic lights stand, from Road Lab's signalled junctions: per
 * approach, a pole at the right kerb by the stop line with a head facing the
 * drivers, a repeater diagonally across the junction where the approach is
 * wide, and on boulevards and six-lane roads an overhead frame with a head
 * over each lane. Trams get their own head beside the cars'. Walkers get a
 * small head on a post at each end of the arm's crossing, facing across the
 * road. City space, z up.
 */

/** What a head's lenses show: discs, one arrow, a tram's bars, or the walkers' figures. */
export const Shape = { disc: 0, left: 1, straight: 2, right: 3, tram: 4, walk: 5 } as const;

export interface Head {
  /** The housing's centre. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Radians about z; the lenses face local +y, toward the drivers. */
  readonly rotation: number;
  /** Index into `plans`, and the approach's phase there. */
  readonly plan: number;
  readonly phase: number;
  readonly shape: number;
  /** Hung from an overhead frame rather than on a pole. */
  readonly overhead: boolean;
  /** A walkers' head: its clearance, seconds (walkOf). */
  readonly clear?: number;
}

/** A pole or a frame's post, standing on (x, y, z). */
export interface Mast {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
}

/** A frame's beam: its centre, turned about z, `length` along local x. */
export interface Beam {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotation: number;
  readonly length: number;
}

export interface TrafficLights {
  readonly plans: readonly SignalPlan[];
  readonly heads: readonly Head[];
  readonly masts: readonly Mast[];
  readonly beams: readonly Beam[];
  /** Overhead frames' countdowns: beside the kerb lane's head, its plan and phase. */
  readonly countdowns: readonly Head[];
  /** The walkers' heads: the plan and phase of the traffic over their crossing, and their clearance (see walkOf). */
  readonly walkers: readonly Head[];
}

/** Heights, metres: a pole, a pole head's centre, the clearance under an overhead head. */
export const POLE_HEIGHT = 3.4;
const POLE_HEAD = 2.8;
const CLEARANCE = 5.5;
/** The housing's size. */
export const HOUSING = { width: 0.3, height: 0.95, depth: 0.22 } as const;
/** A walkers' head: its housing, its post and its centre's height. */
export const WALK_HOUSING = { width: 0.3, height: 0.62, depth: 0.18 } as const;
const WALK_POLE = 2.6;
const WALK_HEAD = 2.05;
/** Metres a walkers' post stands off the crossing's edge, on the junction's side. */
const WALK_OFF = 0.6;
/** An overhead head's centre, and the beam behind it. */
export const OVERHEAD_HEAD = CLEARANCE + HOUSING.height / 2;
const POST_HEIGHT = OVERHEAD_HEAD + 0.45;
/** Metres past the kerb a pole stands, and a head in front of its pole. */
const KERB_SETBACK = 0.5;
const HEAD_FORWARD = 0.17;
/** A countdown's centre beside the kerb lane's overhead head, metres. */
const COUNTDOWN_BESIDE = 0.68;
/** A tram head sits this far to the left of the cars' head on a pole. */
const TRAM_BESIDE = 0.42;
/** Pavement above the road line. */
const KERB_TOP = 0.15;
/** Approaches wider than this many lanes, or junctions wider than this, get a repeater. */
const REPEAT_LANES = 2;
const REPEAT_WIDTH = 20;
/** Roads that get an overhead frame, and any approach with this many lanes. */
const FRAMED: readonly RoadType[] = ['boulevard', 'sixLane'];
const FRAME_LANES = 3;
/** How far off straight, radians, the road across a junction may bend and still carry a repeater. */
const THROUGH = (40 * Math.PI) / 180;
/** Metres short of the junction's mouth a light stands when there's no stop line. */
const MOUTH_GAP = 1;

/** The arm straight across the junction from `arm`, if one runs on within THROUGH of straight. */
function straightOn<A extends { heading: Point }>(arms: readonly A[], arm: A): A | undefined {
  let best: A | undefined;
  let most = -Math.cos(THROUGH);
  for (const other of arms) {
    const dot = other.heading.x * arm.heading.x + other.heading.y * arm.heading.y;
    if (other !== arm && dot < most) {
      most = dot;
      best = other;
    }
  }
  return best;
}

/** Turns a head to face against `travel` (city space). */
const facing = (travel: { x: number; y: number }): number => Math.atan2(travel.x, -travel.y);

/** The city's lights; with tram track laid, the junctions its links turn through too, and tram heads. */
export function placeTrafficLights(
  city: City,
  track?: { readonly lanes: readonly TramLane[]; readonly links: readonly TramLink[] },
): TrafficLights {
  const { network, layout } = cityRoads(city);
  return placeOn(
    track === undefined
      ? network
      : { ...network, tramLanes: [...track.lanes], tramLinks: [...track.links] },
    layout,
  );
}

export function placeOn(network: Network, layout: Parameters<typeof giveWays>[1]): TrafficLights {
  const plans: SignalPlan[] = [];
  const heads: Head[] = [];
  const masts: Mast[] = [];
  const beams: Beam[] = [];
  const countdowns: Head[] = [];
  const walkers: Head[] = [];
  const junctions = priorities(network, layout).filter(
    (j) => j.signals !== undefined && j.timing !== undefined,
  );
  if (junctions.length === 0) {
    return { plans, heads, masts, beams, countdowns, walkers };
  }
  const crossings = zebras(network, layout).byEnd;
  const links = laneLinks(network, layout);
  const stops = new Map<string, number>();
  for (const line of giveWays(network, layout)) {
    if (line.kind === 'stop') {
      stops.set(`${String(line.node)}:${String(line.road)}`, line.way > 0 ? line.to : line.from);
    }
  }
  const trams = new Map<number, number[]>();
  for (const { road, lane } of network.tramLanes) {
    trams.set(road, [...(trams.get(road) ?? []), lane]);
  }
  for (const junction of junctions) {
    const timing = required(junction.timing);
    const plan = plans.length;
    plans.push(
      makePlan(
        junction.node,
        timing,
        junction.arms.map((arm, d) => ({ d, phase: arm.phase })),
      ),
    );
    const centre = required(network.nodes[junction.node]);
    for (const arm of junction.arms) {
      const road = required(network.roads[arm.road]);
      const type = types[road.type];
      // Traffic toward the junction: at the road's `a` end it drives from `b` to `a`.
      const way: 1 | -1 = arm.start ? -1 : 1;
      if (type.oneWay && way === -1) {
        continue;
      }
      const rows = required(layout.streets[arm.road]).rows;
      const mouth = arm.start
        ? required(rows[0]).s + MOUTH_GAP
        : required(rows.at(-1)).s - MOUTH_GAP;
      const s = stops.get(`${String(junction.node)}:${String(arm.road)}`) ?? mouth;
      const station = atDistance(road.curve, required(layout.samples[arm.road]), s);
      const travel = { x: station.dir.x * way, y: station.dir.y * way };
      // Driver's right of the road point p, metres; Road Lab space (y south).
      const across = (lateral: number): Point => ({
        x: station.p.x - travel.y * lateral,
        y: station.p.y + travel.x * lateral,
      });
      const field = roadField(network, layout, arm.road);
      const cityTravel = { x: travel.x, y: -travel.y };
      const rotation = facing(cityTravel);
      const front = { x: -cityTravel.x, y: -cityTravel.y };
      // The drivers' right, city space.
      const right = { x: cityTravel.y, y: -cityTravel.x };
      const lanes = Array.from({ length: type.lanes }, (_, lane) => lane).filter(
        (lane) => travelDirection(road.type, lane) === (type.oneWay ? 1 : way),
      );
      const carLanes = lanes.filter((lane) => !isReservationLane(road.type, lane));
      const tramLanes = (trams.get(arm.road) ?? []).filter((lane) => lanes.includes(lane));
      const head = (at: Point, z: number, shape: number, overhead: boolean): Head => {
        const p = fromRoadLab(at);
        return {
          x: p.x + front.x * HEAD_FORWARD,
          y: p.y + front.y * HEAD_FORWARD,
          z,
          rotation,
          plan,
          phase: arm.phase,
          shape,
          overhead,
        };
      };
      // A pole on the pavement at `at`, its head (and the tram's, to its left) facing the drivers;
      // with `shared`, the head goes on a pole that stands there already.
      const pole = (
        at: Point,
        height: number,
        ground = field.at(at) + KERB_TOP,
        shared = false,
      ): void => {
        const p = fromRoadLab(at);
        if (!shared) {
          masts.push({ x: p.x, y: p.y, z: ground, height });
        }
        heads.push(head(at, ground + POLE_HEAD, Shape.disc, false));
        if (tramLanes.length > 0) {
          const tram = head(at, ground + POLE_HEAD, Shape.tram, false);
          heads.push({
            ...tram,
            x: tram.x - right.x * TRAM_BESIDE,
            y: tram.y - right.y * TRAM_BESIDE,
          });
        }
      };
      const kerb = across(type.half + KERB_SETBACK);
      const framed = FRAMED.includes(road.type) || carLanes.length >= FRAME_LANES;
      pole(kerb, framed ? POST_HEIGHT : POLE_HEIGHT);
      // The walkers' heads: a post at each kerb by the crossing, its head facing the other kerb.
      const zebra = crossings.get(end(arm.road, arm.start));
      const zs =
        zebra === undefined ? mouth : zebra.s + (arm.start ? -1 : 1) * (zebraDepth / 2 + WALK_OFF);
      const by = atDistance(road.curve, required(layout.samples[arm.road]), zs);
      for (const side of [1, -1]) {
        const lateral = side * ((zebra?.half ?? type.half) + KERB_SETBACK);
        const at = {
          x: by.p.x - by.dir.y * way * lateral,
          y: by.p.y + by.dir.x * way * lateral,
        };
        const ground = field.at(at) + KERB_TOP;
        const p = fromRoadLab(at);
        masts.push({ x: p.x, y: p.y, z: ground, height: WALK_POLE });
        // Lenses toward the other kerb: on the right kerb, to the drivers' left.
        const toward = { x: -right.x * side, y: -right.y * side };
        walkers.push({
          x: p.x + toward.x * HEAD_FORWARD,
          y: p.y + toward.y * HEAD_FORWARD,
          z: ground + WALK_HEAD,
          rotation: facing({ x: -toward.x, y: -toward.y }),
          plan,
          phase: arm.phase,
          shape: Shape.walk,
          overhead: false,
          clear: walkClear(road.type),
        });
      }
      const reach = Math.hypot(station.p.x - centre.x, station.p.y - centre.y);
      const ahead = straightOn(junction.arms, arm);
      if (
        !framed &&
        ahead !== undefined &&
        (carLanes.length >= REPEAT_LANES || 2 * reach > REPEAT_WIDTH)
      ) {
        // Across the junction, on the drivers' left: at the far road's own kerb, by its mouth.
        const far = required(network.roads[ahead.road]);
        const farRows = required(layout.streets[ahead.road]).rows;
        const fs = ahead.start
          ? required(farRows[0]).s + MOUTH_GAP
          : required(farRows.at(-1)).s - MOUTH_GAP;
        const at = atDistance(far.curve, required(layout.samples[ahead.road]), fs);
        const away = ahead.start ? 1 : -1;
        const left = -(types[far.type].half + KERB_SETBACK);
        const spot = {
          x: at.p.x - at.dir.y * away * left,
          y: at.p.y + at.dir.x * away * left,
        };
        // The far road's own approach pole stands there already when it has no stop line further back.
        const theirs = stops.get(`${String(junction.node)}:${String(ahead.road)}`) ?? fs;
        const shared = !(types[far.type].oneWay && !ahead.start) && Math.abs(theirs - fs) < 1;
        pole(spot, POLE_HEIGHT, roadField(network, layout, ahead.road).at(spot) + KERB_TOP, shared);
      }
      if (!framed) {
        continue;
      }
      // Overhead: from the kerb post to the middle (a post there on a boulevard, else a mast arm).
      const outer = carriageHalf(road.type);
      const inner = type.oneWay ? -outer : 0;
      const lateralOf = (lane: number): number => way * laneOffset(road.type, lane);
      const z = field.at(station.p);
      const beamZ = z + OVERHEAD_HEAD;
      const from = across(type.half + KERB_SETBACK);
      const to = across(inner - 0.3);
      const mid = fromRoadLab({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
      beams.push({
        x: mid.x - front.x * 0.05,
        y: mid.y - front.y * 0.05,
        z: beamZ,
        rotation,
        length: Math.hypot(from.x - to.x, from.y - to.y),
      });
      if (reservationHalf(road.type) > 0) {
        const post = across(0);
        const p = fromRoadLab(post);
        masts.push({ x: p.x, y: p.y, z, height: POST_HEIGHT });
      }
      let kerbmost: Head | undefined;
      let kerbLateral = -Infinity;
      for (const lane of carLanes) {
        const turns = new Set(
          (
            links.exits.get(`${String(junction.node)}:${String(arm.road)}:${String(lane)}`) ?? []
          ).map((move) => move.turn),
        );
        const only = turns.size === 1 ? [...turns][0] : undefined;
        const shape =
          only === 'left'
            ? Shape.left
            : only === 'right'
              ? Shape.right
              : only === 'straight'
                ? Shape.straight
                : Shape.disc;
        const lateral = lateralOf(lane);
        const over = head(across(lateral), beamZ, shape, true);
        heads.push(over);
        if (lateral > kerbLateral) {
          kerbLateral = lateral;
          kerbmost = over;
        }
      }
      for (const lane of tramLanes) {
        heads.push(head(across(lateralOf(lane)), beamZ, Shape.tram, true));
      }
      if (kerbmost !== undefined) {
        // To the kerb side of the kerb lane's head, clear of its board.
        countdowns.push({
          ...kerbmost,
          x: kerbmost.x + right.x * COUNTDOWN_BESIDE,
          y: kerbmost.y + right.y * COUNTDOWN_BESIDE,
        });
      }
    }
  }
  return { plans, heads, masts, beams, countdowns, walkers };
}
