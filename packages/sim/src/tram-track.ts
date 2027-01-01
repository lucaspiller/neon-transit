import { cityRoads, fromRoadLab, ROAD_TYPE, stopDirected, toRoadLab } from '@neon-transit/core';
import type { City, StreetKind } from '@neon-transit/core';
import { laneOffset, travelDirection, types } from '@neon-transit/roadlab/network.ts';
import { priorities } from '@neon-transit/roadlab/priority.ts';
import {
  joinTram,
  laneTrack,
  pickTrack,
  planTramLink,
  trackConnection,
} from '@neon-transit/roadlab/tram.ts';
import type { Connector } from './lanes.ts';
import { railKey, streetLanes } from './lanes.ts';
import type { RoadType, TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { MinHeap } from './heap.ts';
import { Signals } from './signals.ts';
import type { RoadNetwork } from './network.ts';
import type { TrackPick } from './commands.ts';
import type { LinePath, RouteStop } from './transit.ts';
import { climbShare, stopAlong } from './transit.ts';
import { TRAM_TOP_SPEED } from './tuning.ts';

/**
 * Tram track as the player lays it, in Road Lab's terms: a lane of a road
 * (the road is the street edge, the lane Road Lab's index across it,
 * counted from the right-hand kerb with the boulevard's tram slots in) and
 * the links joining one lane's end to the next lane's start at a junction.
 * Trams drive only along laid lanes and only through links: track never
 * joins up by itself.
 */
export interface TrackState {
  readonly lanes: readonly TramLane[];
  readonly links: readonly TramLink[];
}

export const NO_TRACK: TrackState = { lanes: [], links: [] };

/**
 * The city's traffic lights with this track laid: Road Lab also signals a
 * junction a tram link runs through, so the tram gets its green there.
 */
export function trackSignals(city: City, track: TrackState): Signals {
  if (track.links.length === 0) {
    return streetLanes(city).signals;
  }
  const { network, layout } = cityRoads(city);
  const graph = { ...network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  const { to } = city.edges;
  return new Signals(
    priorities(graph, layout),
    (road, node) => (to[road] === node ? 2 * road : 2 * road + 1),
    to.length,
    (road) => graph.roads[road]?.type ?? 'street',
  );
}

/**
 * The track lane under a city point, as Road Lab's Track tool picks it:
 * the street within its half width, the lane slot across it the point is
 * in, and how far along (0 to 1). Undefined off the streets.
 */
export function trackPickAt(city: City, x: number, y: number): TrackPick | undefined {
  const { network, layout } = cityRoads(city);
  const hit = pickTrack(network, layout, toRoadLab(x, y), 0);
  return hit === undefined || hit.lane === null
    ? undefined
    : { road: hit.road, lane: hit.lane, t: hit.t };
}

/** What a Track tool click on a lane does, with the lane picked before it (see trackStep). */
export interface TrackStep {
  /**
   * link: lays the lane if it isn't and links the picked one to it; lay: lays it, unlinked;
   * pick: it is laid already and there's nothing to link, so the click picks it.
   */
  readonly kind: 'link' | 'lay' | 'pick';
  /** The lane clicked, along its travel, city metres. */
  readonly lane: readonly { x: number; y: number }[];
  /** link: the curve through the junction, city metres. */
  readonly curve?: readonly { x: number; y: number }[];
  /** Why the picked lane won't link to this one, when they meet at a junction. */
  readonly why?: string;
}

/** A track lane along its travel, city metres: where a ghost of it goes. */
export function trackLaneLine(city: City, lane: TramLane): { x: number; y: number }[] {
  const { network, layout } = cityRoads(city);
  return laneTrack(network, layout, lane).map((row) => fromRoadLab(row.p));
}

/**
 * What a Track tool click at `at` does with `from` picked before it (the lane laid or picked
 * last): links the two through their junction when Road Lab can, laying `at` if it isn't;
 * otherwise lays `at`, or picks it if it's laid. The game shows it as a ghost before the click.
 */
export function trackStep(
  city: City,
  track: TrackState,
  from: TrackPick | undefined,
  at: TrackPick,
): TrackStep {
  const { network, layout } = cityRoads(city);
  const lane = laneTrack(network, layout, at).map((row) => fromRoadLab(row.p));
  const laid = track.lanes.some((l) => l.road === at.road && l.lane === at.lane);
  const fallback = laid ? ('pick' as const) : ('lay' as const);
  if (from === undefined || from.road === at.road) {
    return { kind: fallback, lane };
  }
  const a = network.roads[from.road];
  const b = network.roads[at.road];
  if (a === undefined || b === undefined || ![a.a, a.b].some((n) => n === b.a || n === b.b)) {
    return { kind: fallback, lane };
  }
  const graph = { ...network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  try {
    const link = planTramLink(graph, layout, from, at);
    if (joinTram(graph, link).tramLinks.length === graph.tramLinks.length) {
      return { kind: fallback, lane, why: 'Already linked' };
    }
    const curve = trackConnection(graph, layout, link).rows.map((row) => fromRoadLab(row.p));
    return { kind: 'link', lane, curve };
  } catch (error) {
    const why = error instanceof Error ? error.message : "Those tracks can't be linked";
    return { kind: fallback, lane, why };
  }
}

/** Which way a track lane runs along its street: 1 from → to, -1 back. */
export function trackDirection(city: City, road: number, lane: number): 1 | -1 {
  return travelDirection(ROAD_TYPE[(city.edges.kind[road] ?? 0) as StreetKind], lane);
}

/** The Road Lab road type of each street edge. */
export function roadTypes(network: RoadNetwork): (e: number) => RoadType {
  const kinds = network.city.edges.kind;
  return (e) => ROAD_TYPE[(kinds[e] ?? 0) as StreetKind];
}

/** The directed edge a track lane runs along: 2e with the street, 2e+1 against it. */
export function laneDirected(type: RoadType, lane: TramLane): number {
  return 2 * lane.road + (travelDirection(type, lane.lane) > 0 ? 0 : 1);
}

/** Metres right of travel of a track lane, as StreetLanes counts its lane offsets. */
export function laneRight(type: RoadType, lane: number): number {
  const forward = types[type].oneWay || lane >= types[type].lanes / 2;
  return forward ? laneOffset(type, lane) : -laneOffset(type, lane);
}

/**
 * Whether a tram on directed edge d runs on its own track, clear of
 * traffic: on a boulevard, whose middle is kept for trams. Elsewhere the
 * track lies in a traffic lane and trams queue with the cars.
 */
export function reservedTrack(network: RoadNetwork, d: number): boolean {
  return roadTypes(network)(d >> 1) === 'boulevard';
}

/** Free-flow tram speed on a directed edge, m/s; 0 where it's closed. */
export function tramFreeSpeed(network: RoadNetwork, closed: Uint8Array, d: number): number {
  if (closed[d >> 1] === 1) {
    return 0;
  }
  const limit = reservedTrack(network, d)
    ? TRAM_TOP_SPEED
    : Math.min(network.carSpeed[d] ?? 0, TRAM_TOP_SPEED);
  return limit * climbShare(network, d);
}

/** Seconds per directed edge for trams at free flow: Infinity where they can't go. */
export function tramTime(network: RoadNetwork, closed: Uint8Array): (d: number) => number {
  return (d) => {
    const speed = tramFreeSpeed(network, closed, d);
    return speed > 0 ? network.lengthOf(d) / speed : Infinity;
  };
}

/** A run of track lanes: the directed edges and, per edge, the Road Lab lane. */
export interface TrackRun {
  readonly edges: number[];
  readonly lanes: number[];
}

/** The laid track as a graph of lanes, joined only by the player's links. */
export class TramTrack {
  readonly lanes: readonly TramLane[];
  /** Per lane: the directed edge it runs along, and metres right of travel. */
  readonly directed: Int32Array;
  readonly right: Float64Array;
  private readonly next: number[][];
  private readonly index = new Map<string, number>();
  private readonly byDirected = new Map<number, number[]>();

  constructor(network: RoadNetwork, track: TrackState) {
    const typeOf = roadTypes(network);
    this.lanes = track.lanes;
    this.directed = Int32Array.from(track.lanes, (l) => laneDirected(typeOf(l.road), l));
    this.right = Float64Array.from(track.lanes, (l) => laneRight(typeOf(l.road), l.lane));
    track.lanes.forEach((l, k) => {
      this.index.set(key(l.road, l.lane), k);
      const d = this.directed[k] ?? 0;
      const list = this.byDirected.get(d) ?? [];
      list.push(k);
      this.byDirected.set(d, list);
    });
    this.next = track.lanes.map(() => []);
    for (const { a, b } of track.links) {
      if (a.lane === null || b.lane === null) {
        continue;
      }
      const from = this.find(a.road, a.lane);
      const to = this.find(b.road, b.lane);
      if (from >= 0 && to >= 0) {
        this.next[from]?.push(to);
      }
    }
  }

  /** The index of a laid lane, or -1. */
  find(road: number, lane: number): number {
    return this.index.get(key(road, lane)) ?? -1;
  }

  /** Laid lanes along directed edge d. */
  on(d: number): readonly number[] {
    return this.byDirected.get(d) ?? [];
  }

  /** Whether track runs either way along street edge e. */
  fronts(e: number): boolean {
    return this.on(2 * e).length > 0 || this.on(2 * e + 1).length > 0;
  }

  /**
   * The quickest run of lanes from the end of lane `from` to the start of
   * lane `to`, neither included, through links only; undefined with none.
   * `time` is seconds per directed edge.
   */
  between(from: number, to: number, time: (d: number) => number): number[] | undefined {
    const n = this.lanes.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const heap = new MinHeap(64);
    dist[from] = 0;
    heap.push(0, from);
    let last = -1;
    while (heap.length > 0 && last < 0) {
      const t = heap.peekKey();
      const k = heap.pop();
      if (t > (dist[k] ?? Infinity)) {
        continue;
      }
      for (const m of this.next[k] ?? []) {
        if (m === to) {
          last = k;
          break;
        }
        const c = time(this.directed[m] ?? 0);
        if (c === Infinity) {
          continue;
        }
        if (t + c < (dist[m] ?? Infinity)) {
          dist[m] = t + c;
          prev[m] = k;
          heap.push(t + c, m);
        }
      }
    }
    if (last < 0) {
      return undefined;
    }
    const out: number[] = [];
    for (let k = last; k !== from; k = prev[k] ?? -1) {
      if (k < 0) {
        return undefined;
      }
      out.push(k);
    }
    return out.reverse();
  }

  /** Seconds along lanes `run`, at `time` per directed edge. */
  seconds(run: readonly number[], time: (d: number) => number): number {
    let total = 0;
    for (const k of run) {
      total += time(this.directed[k] ?? 0);
    }
    return total;
  }

  /** The quickest way from lane `from` onto any of `targets`, lanes in order from `from`; undefined with none. */
  wayTo(
    from: number,
    along: number,
    targets: readonly number[],
    network: RoadNetwork,
    time: (d: number) => number,
  ): { lanes: number[]; seconds: number } | undefined {
    let best: { lanes: number[]; seconds: number } | undefined;
    for (const to of targets) {
      if (to === from && along <= network.lanes.laneLength(this.directed[from] ?? 0) / 2) {
        return { lanes: [from], seconds: 0 };
      }
      const run = this.between(from, to, time);
      if (run === undefined) {
        continue;
      }
      const seconds = this.seconds(run, time) + time(this.directed[to] ?? 0);
      if (best === undefined || seconds < best.seconds) {
        best = { lanes: [from, ...run, to], seconds };
      }
    }
    return best;
  }

  /** Lanes as a run: their directed edges and Road Lab lanes. */
  run(lanes: readonly number[]): TrackRun {
    return {
      edges: lanes.map((k) => this.directed[k] ?? 0),
      lanes: lanes.map((k) => this.lanes[k]?.lane ?? 0),
    };
  }
}

const key = (road: number, lane: number): string => `${String(road)}:${String(lane)}`;

/**
 * Plans a tram line's round trip through its stops in order, on laid track
 * and through links only: each stop is called at from a track lane on its
 * kerb's side of the street. Undefined when the track doesn't join them.
 */
export function planTramPath(
  network: RoadNetwork,
  track: TramTrack,
  time: (d: number) => number,
  stops: readonly (RouteStop & { readonly id: number })[],
): LinePath | undefined {
  const K = stops.length;
  if (K < 2) {
    return undefined;
  }
  const dirOf = (k: number): number => {
    const stop = stops[k];
    return stop === undefined ? -1 : stopDirected(stop.edge, stop.side);
  };
  for (const start of track.on(dirOf(0))) {
    const lanes = tramLegs(network, track, time, stops, start, true);
    if (lanes === undefined) {
      continue;
    }
    const visitSeg = new Int32Array(K);
    const visitAlong = new Float64Array(K);
    for (let k = 0; k < K; k++) {
      const stop = stops[k];
      visitSeg[k] = lanes.visits[k] ?? 0;
      visitAlong[k] = stop === undefined ? 0 : stopAlong(network, stop, dirOf(k));
    }
    const all = lanes.lanes;
    // The loop ends back on the first visit's lane: fold it into index 0.
    const last = all.length - 1;
    if (last > 0 && all[last] === all[0]) {
      all.pop();
      for (let k = 1; k < K; k++) {
        if (visitSeg[k] === last) {
          visitSeg[k] = 0;
        }
      }
    }
    const run = track.run(all);
    return {
      edges: Int32Array.from(run.edges),
      visitStop: Int32Array.from(stops, (s) => s.id),
      visitSeg,
      visitAlong,
      track: Int16Array.from(run.lanes),
    };
  }
  return undefined;
}

/**
 * Lanes from stop 0's lane `start` through each stop in turn (and back to
 * `start` when `closing`), and the index into them of each visit;
 * undefined when a leg has no way.
 */
export function tramLegs(
  network: RoadNetwork,
  track: TramTrack,
  time: (d: number) => number,
  stops: readonly RouteStop[],
  start: number,
  closing: boolean,
): { lanes: number[]; visits: number[] } | undefined {
  const lanes = [start];
  const visits = [0];
  let at = start;
  const count = closing ? stops.length : stops.length - 1;
  for (let k = 0; k < count; k++) {
    const a = stops[k];
    const b = stops[(k + 1) % stops.length];
    if (a === undefined || b === undefined) {
      return undefined;
    }
    const dB = stopDirected(b.edge, b.side);
    const back = closing && k === stops.length - 1;
    const targets = back ? [start] : track.on(dB);
    const dA = track.directed[at] ?? -1;
    let leg: number[] | undefined;
    let best = Infinity;
    for (const to of targets) {
      if (to === at && dA === dB && stopAlong(network, b, dB) > stopAlong(network, a, dA) + 0.5) {
        leg = [];
        break;
      }
      const run = track.between(at, to, time);
      if (run === undefined) {
        continue;
      }
      const seconds = track.seconds(run, time);
      if (seconds < best) {
        best = seconds;
        leg = [...run, to];
      }
    }
    if (leg === undefined) {
      return undefined;
    }
    lanes.push(...leg);
    at = lanes[lanes.length - 1] ?? start;
    if (!back) {
      visits.push(lanes.length - 1);
    }
  }
  return { lanes, visits };
}

/**
 * Per path edge, metres right of travel entering and leaving it (as
 * busLanes gives for buses): the track lane all the way along.
 */
export function trackOffsets(
  network: RoadNetwork,
  edges: ArrayLike<number>,
  lanes: ArrayLike<number>,
): Float32Array {
  const typeOf = roadTypes(network);
  const out = new Float32Array(2 * edges.length);
  for (let i = 0; i < edges.length; i++) {
    const right = laneRight(typeOf((edges[i] ?? 0) >> 1), lanes[i] ?? 0);
    out[2 * i] = right;
    out[2 * i + 1] = right;
  }
  return out;
}

/**
 * The paths through junctions along the rails, as the track is drawn: by
 * the edges and lane offsets they join (see railKey). Trams take these
 * rather than the lanes' own, so they keep to the rails round a corner,
 * and a tram line's route is drawn along them.
 */
export function railPaths(city: City, track: TrackState): Map<string, Connector> {
  const out = new Map<string, Connector>();
  if (track.links.length === 0) {
    return out;
  }
  const lanes = streetLanes(city);
  const { network, layout } = cityRoads(city);
  const graph = { ...network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  const typeOf = (e: number): RoadType => ROAD_TYPE[(city.edges.kind[e] ?? 0) as StreetKind];
  for (const link of graph.tramLinks) {
    const { a, b } = link;
    if (a.lane === null || b.lane === null) {
      continue;
    }
    let ends = [
      { road: a.road, lane: a.lane },
      { road: b.road, lane: b.lane },
    ];
    let rows = trackConnection(graph, layout, link).rows.map((r) => fromRoadLab(r.p));
    // A link joins one lane's end to the next one's start, whichever end was picked first.
    const first = rows[0] ?? { x: 0, y: 0 };
    const d0 = laneDirected(typeOf(a.road), ends[0] ?? { road: 0, lane: 0 });
    const right0 = laneRight(typeOf(a.road), a.lane);
    const end = lanes.onLane(d0, lanes.laneLength(d0), right0);
    const start = lanes.onLane(d0, 0, right0);
    if (
      Math.hypot(first.x - start.x, first.y - start.y) <
      Math.hypot(first.x - end.x, first.y - end.y)
    ) {
      ends = ends.toReversed();
      rows = rows.toReversed();
    }
    const [p, q] = ends as [{ road: number; lane: number }, { road: number; lane: number }];
    const from = laneDirected(typeOf(p.road), p);
    const d = laneDirected(typeOf(q.road), q);
    const leave = laneRight(typeOf(p.road), p.lane);
    const enter = laneRight(typeOf(q.road), q.lane);
    out.set(
      railKey(from, leave, d, enter),
      lanes.railConnector(
        from,
        leave,
        d,
        enter,
        rows.map((r) => r.x),
        rows.map((r) => r.y),
      ),
    );
  }
  return out;
}
