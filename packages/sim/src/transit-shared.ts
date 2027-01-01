import { TICKS_PER_SECOND, stopDirected } from '@neon-transit/core';
import type { VehicleMode } from './commands.ts';
import type { ShedRect } from './depots.ts';
import type { TrackState } from './tram-track.ts';
import { NO_TRACK, reservedTrack } from './tram-track.ts';
import type { RoadNetwork } from './network.ts';
import type { LineDay, LinePath, StopState } from './transit.ts';
import { stopAlong } from './transit.ts';
import type { KerbStretch } from './parking.ts';
import { BUS_BODY, STOP_BAY_MARGIN, TRAM_BODY } from './tuning.ts';

/** Stops on one street closer than this are refused. */
export const MIN_STOP_GAP = 25;

/** Drops a stop repeated straight after itself (and a last stop equal to the first: lines come back round anyway). */
export function withoutRepeats(stops: readonly number[]): number[] {
  const out: number[] = [];
  for (const s of stops) {
    if (out[out.length - 1] !== s) {
      out.push(s);
    }
  }
  if (out.length > 2 && out[0] === out[out.length - 1]) {
    out.pop();
  }
  return out;
}

export function samePath(a: LinePath, b: LinePath): boolean {
  return a.edges.length === b.edges.length && a.edges.every((e, i) => e === b.edges[i]);
}

export const seconds = (s: number): number => Math.max(1, Math.round(s * TICKS_PER_SECOND));

/** Where a line and a depot meet: the visits buses join and leave by, and the drive each way, seconds. */
export interface Meet {
  joinVisit: number;
  leaveVisit: number;
  outSeconds: number;
  backSeconds: number;
}

/** The player's network as plain data; `version` changes whenever any of it does. */
export interface TransitView {
  readonly version: number;
  readonly stops: readonly StopView[];
  readonly lines: readonly LineView[];
  readonly depots: readonly DepotView[];
  /** Tram track laid, in Road Lab's terms (see tram-track.ts). */
  readonly track: TrackState;
  /** The city's service profile: per period (ServicePeriod order), the headway factor, 0 for none. */
  readonly profile: readonly [number, number, number, number];
  /** The service period now (a ServicePeriod). */
  readonly period: number;
  /** The colour the next line made will get, for drawing it before it exists. */
  readonly nextLineColour: number;
}

/** A stop as the views draw it. */
export interface StopView {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly edge: number;
  readonly t: number;
  /** The kerb: 1 right of the edge's from → to, -1 left (see stopSide). */
  readonly side: 1 | -1;
  /** The directed edge buses calling here drive: 2·edge on the right kerb, 2·edge+1 on the left. */
  readonly dir: number;
  /** Where the stop stands on the pavement, metres; x, y is on the centre line. */
  readonly kerbX: number;
  readonly kerbY: number;
  /**
   * Its build-out, where kerb parking is: the pavement brought out over the
   * parking strip, metres along the street as Road Lab measures it, from → to.
   * Or at a tram stop on a boulevard, an island platform in its planted
   * middle (`island`). Null where there's neither.
   */
  readonly buildOut: {
    readonly from: number;
    readonly to: number;
    readonly island?: true;
  } | null;
}

/** A line as the views draw it. */
export interface LineView {
  readonly id: number;
  /** What runs it: buses, or trams on laid track. */
  readonly mode: VehicleMode;
  /** 0xRRGGBB. */
  readonly colour: number;
  readonly stops: readonly number[];
  readonly fare: number;
  /** Buses out on the line now, or driving out to it ("has"). */
  readonly buses: number;
  /** Buses the line needs now: round trip over the target headway, rounded up. 0 with no service. */
  readonly needs: number;
  /** Home depot id, -1 with none. */
  readonly depot: number;
  /** Base headway, real seconds, before the service profile stretches it. */
  readonly baseHeadway: number;
  /** The line's own headway per period (ServicePeriod order, 0 for none), or null when it follows the profile. */
  readonly periods: readonly [number, number, number, number] | null;
  /** Headway the line runs at in the current period, real seconds; 0 when it has no service now. */
  readonly targetHeadway: number;
  /** Seconds between buses with the buses it has, at the last route rebuild; Infinity with none. */
  readonly headway: number;
  /** Seconds for one bus to go round, at the last route rebuild. */
  readonly roundTrip: number;
  /** The most buses it needs in any service period. */
  readonly peakNeeds: number;
  /** Metres round the loop. */
  readonly length: number;
  /** Each call in order, with seconds after the first call a bus gets there (free flow, planned dwells). */
  readonly visits: readonly { readonly stop: number; readonly offset: number }[];
  /** Per depot: seconds to drive from it to where its buses would join this line; Infinity with no way. */
  readonly depotTimes: readonly { readonly depot: number; readonly seconds: number }[];
  /** Mean condition of its buses (1 fresh, 0 worn out); 1 with none. */
  readonly condition: number;
  /** The street centre line the buses drive, as x, y, z triples, closed back to the start. */
  readonly points: Float32Array;
  /** Directed edges in order (2e runs from → to); the last runs into the first. */
  readonly edges: Int32Array;
  /**
   * Per edge of `edges`, metres right of the centre line the buses drive
   * entering and leaving it (core's laneAt for in between): the kerb lane,
   * the inner one before a left turn on a 2-lane street.
   */
  readonly lanes: Float32Array;
}

/** A depot as the views draw it. */
export interface DepotView {
  readonly id: number;
  /** What it keeps: buses, or trams. */
  readonly mode: VehicleMode;
  /** The lot it was placed at, and every lot it takes (that one first). */
  readonly lot: number;
  readonly lots: readonly number[];
  /** Its shed: the renderers draw it, and its size sets `spaces`. */
  readonly shed: ShedRect;
  /** The shed's centre, and its height. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The access road's street edge, and the gate: where it meets the street. */
  readonly road: number;
  readonly gateX: number;
  readonly gateY: number;
  /** Where the access road ends, inside the shed (its door is on the shed's front, see `shed`). */
  readonly endX: number;
  readonly endY: number;
  readonly spaces: number;
  /** Buses it owns, wherever they are. */
  readonly buses: number;
  /** Buses standing in it now. */
  readonly inDepot: number;
  /** Of those, ones fit to go out (condition at least DUE_CONDITION). */
  readonly spares: number;
  /** Line ids that have it as home. */
  readonly lines: readonly number[];
}

/** A line's books for the views, with people who gave up at its stops today. */
export interface LineLedgerView {
  readonly line: number;
  readonly today: Readonly<LineDay>;
  readonly yesterday: Readonly<LineDay>;
  readonly total: Readonly<LineDay>;
  readonly gaveUp: number;
}

/** Every bus, parked or out, in one order; new arrays each output. */
export interface FleetOutput {
  readonly fleetId: Int32Array;
  readonly fleetDepot: Int32Array;
  /** The line it serves or is heading to; -1 parked. */
  readonly fleetLine: Int32Array;
  /** A BusMode. */
  readonly fleetMode: Uint8Array;
  readonly fleetCondition: Float32Array;
  readonly fleetLoad: Int32Array;
  /** BusFlag bits: release, urgent, servicing, held. */
  readonly fleetFlags: Uint8Array;
  /** Stop id it's driving to on its line; -1 off the line. */
  readonly fleetNext: Int32Array;
  readonly fleetBoardedToday: Int32Array;
  readonly fleetBoarded: Int32Array;
  /** 1 for a tram, 0 for a bus. */
  readonly fleetTram: Uint8Array;
}

/** Bus arrays in SimOutput: one entry per bus, `busId` stable across outputs. */
export interface BusOutput {
  readonly busCount: number;
  readonly busId: Int32Array;
  /** City space, kerb side like cars; z from node heights along the edge. */
  readonly busX: Float32Array;
  readonly busY: Float32Array;
  readonly busZ: Float32Array;
  /** Radians, atan2 of the travel direction. */
  readonly busHeading: Float32Array;
  /** Line id; -1 for a bus driving back to its depot from a line that's gone. */
  readonly busLine: Int32Array;
  readonly busLoad: Uint16Array;
  readonly busCapacity: Uint16Array;
  /** 1 while standing at a stop with the doors open. */
  readonly busDwelling: Uint8Array;
  /** 1 with its brake lights on: braking hard, or standing. */
  readonly busBraking: Uint8Array;
  /** 1 fresh, 0 worn out. */
  readonly busCondition: Float32Array;
  /** A BusMode: out (to its line), line, or back (to its depot). Buses in a depot aren't listed. */
  readonly busMode: Uint8Array;
  /** Owning depot id. */
  readonly busDepot: Int32Array;
  /** 1 for a tram, 0 for a bus. */
  readonly busTram: Uint8Array;
  /**
   * Per vehicle, TRAM_CARS cars of 4 numbers (x, y, z of the car's middle,
   * heading): each car lies between its own ends along the track, so a
   * tram bends at its joints. Zeros for buses. busX is a tram's nose.
   */
  readonly tramCars: Float32Array;
  /** Per vehicle, bit c set while its car c is inside its depot's shed, not to be drawn; 0 for buses. */
  readonly tramInShed: Uint8Array;
}

export interface VehiclePlace {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
}

/** Metres from each end of a tram car to its bogie. */
export const TRAM_BOGIE_INSET = 1.5;

/** Keeps a list sorted by `compare`, then by value. */
export function insertSorted(
  list: number[],
  value: number,
  compare: (a: number, b: number) => number,
): void {
  let at = list.length;
  while (at > 0) {
    const prev = list[at - 1] ?? 0;
    const order = compare(prev, value) || prev - value;
    if (order <= 0) {
      break;
    }
    at--;
  }
  list.splice(at, 0, value);
}

/**
 * The kerb a stop keeps clear of parking: where its bus stands (its tram
 * with `tram`), and STOP_BAY_MARGIN past either end.
 */
export function stopStretch(network: RoadNetwork, stop: StopState, tram: boolean): KerbStretch {
  const d = stopDirected(stop.edge, stop.side);
  const along = stopAlong(network, stop, d);
  const body = tram ? TRAM_BODY : BUS_BODY;
  return {
    d,
    from: along - body.back - STOP_BAY_MARGIN,
    to: along + body.front + STOP_BAY_MARGIN,
  };
}

/**
 * A stop's build-out: its stretch of kerb (stopStretch) as metres along
 * its street as Road Lab measures it, from → to, kept to the street's lanes
 * so it stays clear of junctions and crossings. On a street with a parking
 * strip, the kerb brought out over it. At a tram stop on a boulevard's
 * planted middle, an island platform beside the tram in the middle's other
 * half, if no track is laid there (`island`). Otherwise null, as where too
 * little of it fits.
 */
export function stopBuildOut(
  network: RoadNetwork,
  stop: StopState,
  tram: boolean,
  track: TrackState = NO_TRACK,
): StopView['buildOut'] {
  const lanes = network.lanes;
  const { d, from, to } = stopStretch(network, stop, tram);
  // The middle's two track slots: 3 runs from → to, 2 back (Road Lab's lane numbers).
  const other = (d & 1) === 0 ? 2 : 3;
  const island =
    tram &&
    reservedTrack(network, d) &&
    !track.lanes.some((lane) => lane.road === stop.edge && lane.lane === other);
  if (!island && (lanes.parkingRight[stop.edge] ?? 0) <= 0) {
    return null;
  }
  const a = Math.max(from, 0);
  const b = Math.min(to, lanes.laneLength(d));
  if (b - a < 2 * STOP_BAY_MARGIN) {
    return null;
  }
  const start = lanes.laneStart[stop.edge] ?? 0;
  const end = lanes.laneEnd[stop.edge] ?? 0;
  const [sa, sb] = (d & 1) === 0 ? [start + a, start + b] : [end - b, end - a];
  // Clear of the crossing at either end and the kerb Road Lab drops beside it.
  const e = stop.edge;
  const lo = Math.max(sa, (lanes.crossFar[2 * e] ?? 0) + CROSSING_RAMP);
  const hi = Math.min(
    sb,
    (lanes.roadLength[e] ?? 0) - (lanes.crossFar[2 * e + 1] ?? 0) - CROSSING_RAMP,
  );
  if (hi - lo < 2 * STOP_BAY_MARGIN) {
    return null;
  }
  return island ? { from: lo, to: hi, island: true } : { from: lo, to: hi };
}

/** Metres a build-out keeps from a crossing: Road Lab drops the kerb 3 m either side of one. */
export const CROSSING_RAMP = 3.5;
