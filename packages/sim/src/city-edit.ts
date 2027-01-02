import type { City, StreetKind } from '@neon-transit/core';
import { ROAD_TYPE } from '@neon-transit/core';
import type { TrackPoint, TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { travelDirection } from '@neon-transit/roadlab/network.ts';
import { CitizenFlag, Phase, copyCitizens } from './citizens.ts';
import type { DepotJunction } from './depot-junction.ts';
import { RoadNetwork } from './network.ts';
import { Parking, Space } from './parking.ts';
import type { StreetLanes } from './lanes.ts';
import type { SimSnapshot } from './simulation.ts';
import type { TrackState } from './tram-track.ts';
import type { BusTrip, Buses, LinePath, LineState, StopState, TransitSnapshot } from './transit.ts';
import type { RouteInputs } from './router.ts';
import { BusMode, copyBuses } from './transit.ts';
import { lotDriveways } from './trips.ts';
import { KERB_PER_CAR } from './tuning.ts';
import type { Zones } from './zones.ts';
import { zonesOf } from './zones.ts';

/** A place on a directed edge after the split: the edge, and the metres into its lane. */
interface Spot {
  readonly d: number;
  readonly along: number;
  /** Whether it is on the second of the two pieces its edge was cut into, in the way of travel. */
  readonly crossed: boolean;
}

/**
 * Where things on the split street go. Positions are kept by their metres
 * along the street's centre line from its old `from` node (`s`), so a
 * street the junction trims short moves only what stood where the junction now is.
 */
class Split {
  readonly e: number;
  readonly rest: number;
  private readonly old: StreetLanes;
  private readonly next: StreetLanes;
  /** Metres from the old `from` node to the junction. */
  private readonly cut: number;

  constructor(old: RoadNetwork, next: RoadNetwork, edit: DepotJunction) {
    this.e = edit.split;
    this.rest = edit.rest;
    this.old = old.lanes;
    this.next = next.lanes;
    this.cut = next.lanes.roadLength[edit.split] ?? 0;
  }

  /** Whether directed edge `d` is one of the split street's. */
  on(d: number): boolean {
    return d >> 1 === this.e;
  }

  /**
   * The new place of `along` metres into directed edge `d`'s lane (see
   * lanes.ts). In the junction, between the first piece's lane and the
   * second's, it is on the second with a negative `along`: on the
   * connector through the junction from the first.
   */
  lane(d: number, along: number): Spot {
    if (!this.on(d)) {
      return { d, along, crossed: false };
    }
    const { e, rest, cut, old, next } = this;
    const forward = (d & 1) === 0;
    const s = forward ? (old.laneStart[e] ?? 0) + along : (old.laneEnd[e] ?? 0) - along;
    const restStart = cut + (next.laneStart[rest] ?? 0);
    const restEnd = cut + (next.laneEnd[rest] ?? 0);
    const first = forward ? s <= (next.laneEnd[e] ?? 0) : s >= restStart;
    const piece = first === forward ? e : rest;
    const nd = 2 * piece + (d & 1);
    const there =
      piece === e
        ? forward
          ? s - (next.laneStart[e] ?? 0)
          : (next.laneEnd[e] ?? 0) - s
        : forward
          ? s - restStart
          : restEnd - s;
    return { d: nd, along: Math.min(there, next.laneLength(nd)), crossed: !first };
  }

  /**
   * `spot` made to stand on a lane's own metres: one in the junction (a negative `along`)
   * goes to the nearer end of it. For anyone who isn't driving through (a driving car can be
   * on the connector).
   */
  snap(spot: Spot): Spot {
    if (spot.along >= 0) {
      return spot;
    }
    const gap = this.cut + (this.next.laneStart[this.rest] ?? 0) - (this.next.laneEnd[this.e] ?? 0);
    if (-spot.along > gap / 2) {
      const first = this.pieces(spot.d)[0];
      return { d: first, along: this.next.laneLength(first), crossed: false };
    }
    return { ...spot, along: 0 };
  }

  /**
   * The new place of a walker `along` metres (of the street's 3D length) from the tail
   * of directed edge `d`: the same share of the street's centre line, on the piece it falls on.
   */
  walk(d: number, along: number, was: RoadNetwork, now: RoadNetwork): Spot {
    if (!this.on(d)) {
      return { d, along, crossed: false };
    }
    const forward = (d & 1) === 0;
    const t = Math.min(Math.max(along / Math.max(was.lengthOf(d), 1e-9), 0), 1);
    const s = (forward ? t : 1 - t) * (this.old.roadLength[this.e] ?? 0);
    const crossed = s > this.cut;
    const piece = crossed ? this.rest : this.e;
    const length = Math.max(this.next.roadLength[piece] ?? 0, 1e-9);
    const u = Math.min(Math.max((s - (crossed ? this.cut : 0)) / length, 0), 1);
    const nd = 2 * piece + (d & 1);
    return { d: nd, along: (forward ? u : 1 - u) * now.lengthOf(nd), crossed };
  }

  /** The new street (the street itself or its rest) a share `t` along the old one falls on, and its share. */
  share(t: number): { edge: number; t: number } {
    const s = t * (this.old.roadLength[this.e] ?? 0);
    const edge = s <= this.cut ? this.e : this.rest;
    const length = Math.max(this.next.roadLength[edge] ?? 0, 1e-9);
    return { edge, t: Math.min(Math.max((s - (edge === this.e ? 0 : this.cut)) / length, 0), 1) };
  }

  /** The two directed edges that replace old directed edge `d`, in the way of travel. */
  pieces(d: number): [number, number] {
    return (d & 1) === 0 ? [2 * this.e, 2 * this.rest] : [2 * this.rest + 1, 2 * this.e + 1];
  }
}

/** A path of directed edges with the split street's edges cut in two: where each old index went. */
interface Spliced {
  readonly edges: Int32Array;
  readonly track: Int16Array | undefined;
  /** Per old index: the new index of its first piece. */
  readonly base: Int32Array;
}

/**
 * `edges` (and `track`, a lane per edge) with each directed edge of the split
 * street replaced by its two pieces. `keep` (per old index, default both)
 * says how many pieces of an edge to keep: a trip ending partway along one.
 */
function splice(
  split: Split,
  edges: Int32Array,
  track: Int16Array | undefined,
  keep: (k: number) => number = () => 2,
): Spliced {
  const out: number[] = [];
  const lanes: number[] = [];
  const base = new Int32Array(edges.length);
  edges.forEach((d, k) => {
    base[k] = out.length;
    const pieces = split.on(d) ? split.pieces(d).slice(0, keep(k)) : [d];
    for (const p of pieces) {
      out.push(p);
      lanes.push(track?.[k] ?? 0);
    }
  });
  return {
    edges: Int32Array.from(out),
    track: track === undefined ? undefined : Int16Array.from(lanes),
    base,
  };
}

/** `array` with room for `length` entries, the new ones `fill`. */
function extend<T extends Float32Array | Int32Array | Uint8Array>(
  array: T,
  length: number,
  fill = 0,
): T {
  const out = new (array.constructor as new (n: number) => T)(length);
  out.fill(fill);
  out.set(array.subarray(0, Math.min(array.length, length)));
  return out;
}

/** A per-street-edge array for the new city: the rest of the split street starts as a copy of the street. */
function perStreet<T extends Float32Array | Int32Array | Uint8Array>(
  array: T,
  edit: DepotJunction,
): T {
  const out = extend(array, edit.road + 1);
  out[edit.rest] = array[edit.split] ?? 0;
  return out;
}

/** Route inputs carried over to the city `edit` makes: nothing drives the depot's road yet. */
export function editedRouteInputs(from: RouteInputs, edit: DepotJunction): RouteInputs {
  return {
    driveTime: perDirected(Float32Array.from(from.driveTime), edit, Infinity),
    parkingPenalty: Float32Array.from(from.parkingPenalty),
  };
}

/**
 * A per-directed-edge array for the new city: the rest of the street starts
 * as a copy of the street, and the depot's road (nothing drives it yet) as `fill`.
 */
function perDirected<T extends Float32Array | Int32Array>(
  array: T,
  edit: DepotJunction,
  fill = 0,
): T {
  const out = extend(array, 2 * (edit.road + 1), fill);
  out[2 * edit.rest] = array[2 * edit.split] ?? 0;
  out[2 * edit.rest + 1] = array[2 * edit.split + 1] ?? 0;
  return out;
}

/** The road network, and an empty kerb parking, of a city. */
function parkingOf(
  city: City,
  network = new RoadNetwork(city),
  zones = zonesOf(city, network),
): { network: RoadNetwork; parking: Parking } {
  return { network, parking: new Parking(network.lanes, lotDriveways(zones, network)) };
}

/**
 * For each old kerb space the new one by it, -1 where none is: the nearest on
 * the same kerb of the street it lands on, if within half a space. The
 * junction takes some, and the rest of the split street's spaces start from
 * its own end, so they move a little.
 */
function matchSpaces(split: Split, old: Parking, next: Parking): Int32Array {
  const match = new Int32Array(old.count).fill(-1);
  const taken = new Uint8Array(next.count);
  for (let i = 0; i < old.count; i++) {
    const spot = split.lane(old.edge[i] ?? 0, old.along[i] ?? 0);
    let best = -1;
    let off = KERB_PER_CAR / 2;
    for (let k = next.start[spot.d] ?? 0; k < (next.start[spot.d + 1] ?? 0); k++) {
      const gap = Math.abs((next.along[k] ?? 0) - spot.along);
      if (taken[k] === 0 && gap <= off) {
        best = k;
        off = gap;
      }
    }
    if (best >= 0) {
      taken[best] = 1;
      match[i] = best;
    }
  }
  return match;
}

/**
 * The citizens moved onto the new streets: where they stand or drive, the
 * kerb space they hold, the crossing they wait at. A car whose space or
 * stopping place the junction took lets go of it and looks again. Returns
 * the new spaces whose claim was let go.
 */
function remapCitizens(
  citizens: SimSnapshot['citizens'],
  split: Split,
  edit: DepotJunction,
  match: Int32Array,
  next: Parking,
  roads: { was: RoadNetwork; now: RoadNetwork },
): Set<number> {
  const released = new Set<number>();
  for (let c = 0; c < citizens.count; c++) {
    const phase = citizens.phase[c];
    const was = citizens.edge[c] ?? -1;
    // On a lane: driving, or out to a car at the kerb. Otherwise on a pavement.
    const onLane = phase === Phase.drive || ((citizens.flags[c] ?? 0) & CitizenFlag.byCar) !== 0;
    let spot: Spot = { d: was, along: citizens.along[c] ?? 0, crossed: false };
    if (was >= 0) {
      spot = onLane
        ? split.lane(was, spot.along)
        : split.walk(was, spot.along, roads.was, roads.now);
      if (phase !== Phase.drive) {
        spot = split.snap(spot);
        const out = (citizens.flags[c] ?? 0) & CitizenFlag.driveway;
        const driveway = out === 0 ? -1 : next.drivewayNear(spot.d, spot.along);
        if (driveway >= 0) {
          // Out in a car from a driveway: the one nearest where it was.
          spot = { ...spot, along: next.driveway[driveway] ?? spot.along };
        }
      }
      citizens.edge[c] = spot.d;
      citizens.along[c] = spot.along;
    }
    const from = citizens.from[c] ?? -1;
    if (spot.crossed && phase === Phase.drive) {
      // Through the new junction: it came off the first piece.
      citizens.from[c] = split.pieces(was)[0];
      citizens.fromLane[c] = Math.max(citizens.lane[c] ?? 0, 0);
    } else if (from === 2 * edit.split) {
      // Came off the street's old far end: the rest of it now.
      citizens.from[c] = 2 * edit.rest;
    }
    // Looked for again where each stands now (see Simulation.init and the drivers).
    citizens.driveway[c] = 0;
    citizens.aim[c] = 0;
    citizens.looked[c] = 0;
    // The place to pull in at is on the car's own piece of street, or gone.
    const goal = citizens.goal[c] ?? 0;
    const goalGone = goal > 0 && was >= 0 && split.lane(was, goal).d !== spot.d;
    if (goal > 0) {
      citizens.goal[c] = goalGone ? 0 : split.lane(was, goal).along;
    }
    const held = (citizens.space[c] ?? 0) - 1;
    if (held >= 0) {
      const space = match[held] ?? -1;
      const lost = space < 0 || goalGone || (phase === Phase.drive && next.edge[space] !== spot.d);
      citizens.space[c] = lost ? 0 : space + 1;
      if (lost) {
        if (space >= 0) {
          released.add(space);
        }
        if (phase === Phase.drive) {
          // Out in the lane, no longer pulling in or sitting in a space.
          citizens.park[c] = 0;
        } else {
          // On the way out to a car that's gone: walks on to the street's node instead.
          citizens.flags[c] = (citizens.flags[c] ?? 0) & ~CitizenFlag.byCar;
          citizens.edge[c] = -1;
          citizens.along[c] = 0;
        }
      }
    }
    const crossing = citizens.crossing[c] ?? 0;
    if (crossing > 0 && crossing >> 2 === 2 * edit.split + 1) {
      // The arm leaving the street's old far end.
      citizens.crossing[c] = 4 * (2 * edit.rest + 1) + (crossing & 3);
    }
  }
  return released;
}

/** Where each stop stands once the street is cut. */
function remapStops(stops: readonly StopState[], split: Split): StopState[] {
  return stops.map((stop) => {
    if (stop.edge !== split.e) {
      return { ...stop };
    }
    const at = split.share(stop.t);
    return { ...stop, edge: at.edge, t: at.t };
  });
}

/** A line's path with the split street's edges cut in two, and its stop visits on the piece their stop is on. */
function remapPath(
  path: LinePath,
  split: Split,
  stops: readonly StopState[],
): { path: LinePath; base: Int32Array } {
  const cut = splice(split, path.edges, path.track);
  const visitSeg = Int32Array.from(path.visitSeg, (seg, k) => {
    const d = path.edges[seg] ?? 0;
    const stop = stops.find((s) => s.id === path.visitStop[k]);
    if (!split.on(d) || stop === undefined) {
      return cut.base[seg] ?? 0;
    }
    const onRest = stop.edge === split.rest;
    return (cut.base[seg] ?? 0) + ((d & 1) === 0 ? Number(onRest) : Number(!onRest));
  });
  return {
    path: {
      ...path,
      edges: cut.edges,
      visitSeg,
      visitAlong: Float64Array.from(path.visitAlong),
      ...(cut.track === undefined ? {} : { track: cut.track }),
    },
    base: cut.base,
  };
}

/**
 * Track the way Road Lab's addRoad leaves it when a road is cut: the lanes
 * laid on the street run on along its rest, the cut is a link in the lane's
 * way of travel, and links that ended on the street end on the piece they were at.
 */
function remapTrack(track: TrackState, edit: DepotJunction, city: City): TrackState {
  const type = ROAD_TYPE[(city.edges.kind[edit.split] ?? 0) as StreetKind];
  const point = (p: TrackPoint): TrackPoint => {
    if (p.road !== edit.split || p.t <= edit.t) {
      return p.road === edit.split ? { ...p, t: p.t / edit.t } : { ...p };
    }
    return { ...p, road: edit.rest, t: (p.t - edit.t) / (1 - edit.t) };
  };
  const links: TramLink[] = track.links.map((l) => ({ ...l, a: point(l.a), b: point(l.b) }));
  const lanes = track.lanes.flatMap(({ road, lane }): TramLane[] => {
    if (road !== edit.split) {
      return [{ road, lane }];
    }
    const a = { road, lane, t: 1 };
    const b = { road: edit.rest, lane, t: 0 };
    links.push(travelDirection(type, lane) > 0 ? { a, b } : { a: b, b: a });
    return [
      { road, lane },
      { road: edit.rest, lane },
    ];
  });
  return { lanes, links };
}

/** A path of old directed edges and where each old index went in the cut one (see splice). */
interface Route {
  readonly edges: Int32Array;
  readonly base: Int32Array;
}

/** The buses and trips moved onto the split street's pieces. */
function remapFleet(
  transit: TransitSnapshot,
  split: Split,
  lines: ReadonlyMap<number, Route>,
): { buses: Buses; trips: BusTrip[] } {
  const buses = copyBuses(transit.buses);
  const lineOf = new Map<number, number>();
  for (let i = 0; i < buses.count; i++) {
    lineOf.set(buses.id[i] ?? -1, buses.line[i] ?? -1);
  }
  const routes = new Map<number, Route>();
  const trips = transit.trips.map((trip): BusTrip => {
    const last = trip.edges.length - 1;
    // Driving out it joins its line entering the last edge: only the first piece of it. Driving back it parks partway along it.
    const end = split.lane(trip.edges[last] ?? 0, trip.endAlong);
    const kept = trip.seg >= 0 || !end.crossed ? 1 : 2;
    const cut = splice(split, trip.edges, trip.track, (k) => (k === last ? kept : 2));
    routes.set(trip.bus, { edges: trip.edges, base: cut.base });
    const base = lines.get(lineOf.get(trip.bus) ?? -1)?.base;
    return {
      ...trip,
      edges: cut.edges,
      endAlong: end.along,
      seg: trip.seg >= 0 ? (base?.[trip.seg] ?? trip.seg) : trip.seg,
      ...(cut.track === undefined ? {} : { track: cut.track }),
    };
  });
  for (let i = 0; i < buses.count; i++) {
    const mode = buses.mode[i] ?? BusMode.depot;
    const route =
      mode === BusMode.line
        ? lines.get(buses.line[i] ?? -1)
        : mode === BusMode.depot
          ? undefined
          : routes.get(buses.id[i] ?? -1);
    const seg = buses.seg[i] ?? 0;
    const d = route?.edges[seg];
    if (route === undefined || d === undefined) {
      continue;
    }
    // Every edge of the route after a cut one has a new index.
    buses.seg[i] = route.base[seg] ?? seg;
    if (split.on(d)) {
      const spot = split.lane(d, buses.along[i] ?? 0);
      buses.along[i] = spot.along;
      buses.seg[i] = (buses.seg[i] ?? 0) + (spot.crossed ? 1 : 0);
      // Its lane in traffic is placed anew on a different piece (see Buses.laneOn).
      buses.laneOn[i] = spot.d === d ? (buses.laneOn[i] ?? 0) : 0;
    }
  }
  return { buses, trips };
}

/**
 * A snapshot of the simulation on `oldCity`, moved onto `newCity`, the city
 * with the depot's junction cut into the street (see DepotJunction): every
 * street edge, kerb space and road position in it follows the street that
 * was split. Cars and buses standing where the junction now is move to
 * the end of their lane. What can't be kept (cars' plans, crossing claims)
 * is dropped; the simulation works it out again. `old` is the road network
 * and zones of `oldCity`, when the caller has them already.
 */
export function remapSnapshot(
  snapshot: SimSnapshot,
  oldCity: City,
  newCity: City,
  edit: DepotJunction,
  old?: { readonly network: RoadNetwork; readonly zones: Zones },
): SimSnapshot {
  const was = parkingOf(oldCity, old?.network, old?.zones);
  const now = parkingOf(newCity);
  const split = new Split(was.network, now.network, edit);
  const match = matchSpaces(split, was.parking, now.parking);

  const citizens = copyCitizens(snapshot.citizens);
  const released = remapCitizens(citizens, split, edit, match, now.parking, {
    was: was.network,
    now: now.network,
  });
  const spaces = snapshot.spaces ?? new Uint8Array(was.parking.count);
  const looks = snapshot.spaceLooks ?? Int32Array.from(was.parking.look);
  match.forEach((k, i) => {
    if (k >= 0) {
      const state = spaces[i] ?? Space.empty;
      // Build-outs are closed again from the stops (see Simulation.closeStopKerbs).
      now.parking.set(k, released.has(k) || state === Space.closed ? Space.empty : state);
      now.parking.look[k] = looks[i] ?? k;
    }
  });

  const stops = remapStops(snapshot.transit.stops, split);
  const routes = new Map<number, Route>();
  const lines = snapshot.transit.lines.map((line): LineState => {
    const cut = remapPath(line.path, split, stops);
    routes.set(line.id, { edges: line.path.edges, base: cut.base });
    return { ...line, stops: [...line.stops], path: cut.path };
  });
  const fleet = remapFleet(snapshot.transit, split, routes);
  const transit: TransitSnapshot = {
    ...snapshot.transit,
    stops,
    lines,
    buses: fleet.buses,
    trips: fleet.trips,
    ...(snapshot.transit.track === undefined
      ? {}
      : { track: remapTrack(snapshot.transit.track, edit, oldCity) }),
  };

  const inputs = (from: SimSnapshot['routeInputs']): SimSnapshot['routeInputs'] =>
    editedRouteInputs(from, edit);
  const {
    claims: _claims,
    load: _load,
    carPlans: _carPlans,
    // Its stops' nodes are the old city's: the edited network's transit is taken again.
    transitInputs: _transitInputs,
    nextRouteInputs: next,
    ...kept
  } = snapshot;
  return {
    ...kept,
    citizens,
    parked: Int32Array.from(now.parking.takenOn),
    spaces: Uint8Array.from(now.parking.state),
    spaceLooks: Int32Array.from(now.parking.look),
    closed: perStreet(snapshot.closed, edit),
    routeInputs: inputs(snapshot.routeInputs),
    ...(next === undefined ? {} : { nextRouteInputs: inputs(next) }),
    ...(snapshot.driveSeconds === undefined
      ? {}
      : { driveSeconds: perDirected(snapshot.driveSeconds, edit) }),
    ...(snapshot.driveLeft === undefined
      ? {}
      : { driveLeft: perDirected(snapshot.driveLeft, edit, -1) }),
    transit,
  };
}
