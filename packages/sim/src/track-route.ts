import { cityRoads, fromRoadLab } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import { travelDirection, types } from '@neon-transit/roadlab/network.ts';
import type { TramLane, TramLink } from '@neon-transit/roadlab/network.ts';
import { laneTrack, planTramLink, trackConnection } from '@neon-transit/roadlab/tram.ts';
import type { TrackPick } from './commands.ts';
import { MinHeap } from './heap.ts';
import type { TrackState } from './tram-track.ts';
import { laneRight } from './tram-track.ts';

/** The most lanes one Track tool click lays and links on from the picked one, the clicked one included. */
export const TRACK_REACH = 5;

type Line = readonly { x: number; y: number }[];

/** What a Track tool click on a lane does, with the lane picked before it (see trackStep). */
export interface TrackStep {
  /**
   * link: lays the lanes from the picked one to the clicked one that aren't laid and links them
   * in turn; lay: lays the clicked one, unlinked; pick: it is laid already and there's nothing
   * to link, so the click picks it.
   */
  readonly kind: 'link' | 'lay' | 'pick';
  /** The lanes the click lays or runs on through, the clicked one last, city metres along travel. */
  readonly lanes: readonly Line[];
  /** link: the new curves through the junctions, city metres. */
  readonly curves: readonly Line[];
  /** link: the links to make, in order, one linkTrack command each. */
  readonly links: readonly { readonly from: TrackPick; readonly to: TrackPick }[];
  /** Why the picked lane won't link on to this one. */
  readonly why?: string;
}

/** Per city: the roads at each node, and the links Road Lab fits between two lanes (or why not). */
interface Known {
  readonly atNode: Map<number, number[]>;
  readonly links: Map<string, TramLink | string>;
}
const known = new WeakMap<City, Known>();

function knownFor(city: City): Known {
  let k = known.get(city);
  if (k === undefined) {
    const atNode = new Map<number, number[]>();
    cityRoads(city).network.roads.forEach((road, i) => {
      for (const n of new Set([road.a, road.b])) {
        const list = atNode.get(n) ?? [];
        list.push(i);
        atNode.set(n, list);
      }
    });
    k = { atNode, links: new Map() };
    known.set(city, k);
  }
  return k;
}

const laneKey = (l: TramLane): string => `${String(l.road)}:${String(l.lane)}`;

/** A track lane along its travel, city metres: where a ghost of it goes. */
export function trackLaneLine(city: City, lane: TramLane): { x: number; y: number }[] {
  const { network, layout } = cityRoads(city);
  return laneTrack(network, layout, lane).map((row) => fromRoadLab(row.p));
}

/**
 * The link from the end of lane `from` onto the start of lane `to` through the junction they
 * share, as Road Lab fits it, or why it won't. It doesn't hang on the track laid (lanes link
 * by their roads alone), so it is worked out once per city.
 */
function laneLink(city: City, from: TramLane, to: TramLane): TramLink | string {
  const k = knownFor(city);
  const key = `${laneKey(from)}>${laneKey(to)}`;
  let link = k.links.get(key);
  if (link === undefined) {
    const { network, layout } = cityRoads(city);
    const type = (l: TramLane) => network.roads[l.road]?.type ?? 'street';
    // The ends they'd meet at, so roads meeting at both ends pick the right one.
    const out = travelDirection(type(from), from.lane) > 0 ? 1 : 0;
    const into = travelDirection(type(to), to.lane) > 0 ? 0 : 1;
    try {
      link = planTramLink(
        { ...network, tramLanes: [], tramLinks: [] },
        layout,
        { ...from, t: out },
        { ...to, t: into },
      );
    } catch (error) {
      link = error instanceof Error ? error.message : "Those tracks can't be linked";
    }
    k.links.set(key, link);
  }
  return link;
}

/**
 * How far round a run may go between the end of the picked lane and the start of the clicked
 * one, over the distance between them: an L round a corner is 1.4, round a block to come
 * back onto the street the other way 2 or more, and that isn't what the click meant.
 */
const DETOUR = 1.5;
/** Metres a run may always go, so the lane just across a junction isn't a detour. */
const DETOUR_SLACK = 60;

/** The shortest run of links from lane `from` on to lane `to`, at most TRACK_REACH of them and no detour; undefined with none. */
function route(
  city: City,
  from: TramLane,
  to: TramLane,
): { links: TramLink[]; between: number } | undefined {
  const { network, layout } = cityRoads(city);
  const { atNode } = knownFor(city);
  const length = (road: number): number => layout.streets[road]?.rows.at(-1)?.s ?? 0;
  // States are a lane and how many links it took: at most TRACK_REACH + 1 per lane.
  const states: { lane: TramLane; hops: number; cost: number; back: number; link?: TramLink }[] = [
    { lane: from, hops: 0, cost: 0, back: -1 },
  ];
  const best = new Map<string, number>();
  const heap = new MinHeap(64);
  heap.push(0, 0);
  while (heap.length > 0) {
    const i = heap.pop();
    const state = states[i];
    if (state === undefined) {
      continue;
    }
    const { lane, hops, cost } = state;
    if (lane.road === to.road && lane.lane === to.lane && hops > 0) {
      // The lanes between, with the steps sideways: the first path found is the shortest.
      const a = trackLaneLine(city, from).at(-1);
      const b = trackLaneLine(city, to)[0];
      const between = cost - length(to.road);
      const gap = a === undefined || b === undefined ? 0 : Math.hypot(b.x - a.x, b.y - a.y);
      if (between > DETOUR * gap + DETOUR_SLACK) {
        return undefined;
      }
      const links: TramLink[] = [];
      for (let s: (typeof states)[number] | undefined = state; s?.link !== undefined;) {
        links.push(s.link);
        s = states[s.back];
      }
      return { links: links.reverse(), between };
    }
    if (hops >= TRACK_REACH) {
      continue;
    }
    const road = network.roads[lane.road];
    if (road === undefined) {
      continue;
    }
    const node = travelDirection(road.type, lane.lane) > 0 ? road.b : road.a;
    for (const r of atNode.get(node) ?? []) {
      const next = network.roads[r];
      if (r === lane.road || next === undefined || next.a === next.b) {
        continue;
      }
      for (let k = 0; k < types[next.type].lanes; k++) {
        const leaves = travelDirection(next.type, k) > 0 ? next.a === node : next.b === node;
        if (!leaves) {
          continue;
        }
        const onto = { road: r, lane: k };
        const key = `${laneKey(onto)}/${String(hops + 1)}`;
        // Along the street, plus any step sideways, so a run keeps to its lane where it can.
        const c =
          cost + length(r) + Math.abs(laneRight(next.type, k) - laneRight(road.type, lane.lane));
        if (c >= (best.get(key) ?? Infinity)) {
          continue;
        }
        const link = laneLink(city, lane, onto);
        if (typeof link === 'string') {
          continue;
        }
        best.set(key, c);
        states.push({ lane: onto, hops: hops + 1, cost: c, back: i, link });
        heap.push(c, states.length - 1);
      }
    }
  }
  return undefined;
}

/**
 * What a Track tool click at `at` does with `from` picked before it (the lane laid or picked
 * last): lays and links the lanes on from `from` to `at`, the shortest way through at most
 * TRACK_REACH links (or back from `at` to `from`, when it's behind); otherwise lays `at`, or picks
 * it if it's laid. The game shows it as a ghost before the click.
 */
export function trackStep(
  city: City,
  track: TrackState,
  from: TrackPick | undefined,
  at: TrackPick,
): TrackStep {
  const { network, layout } = cityRoads(city);
  const laid = (l: TramLane): boolean =>
    track.lanes.some((m) => m.road === l.road && m.lane === l.lane);
  const fallback = laid(at) ? ('pick' as const) : ('lay' as const);
  const alone = { lanes: [trackLaneLine(city, at)], curves: [], links: [] };
  const to = { road: at.road, lane: at.lane };
  if (from === undefined || (from.road === at.road && from.lane === at.lane)) {
    return { kind: fallback, ...alone };
  }
  const start = { road: from.road, lane: from.lane };
  // On from the picked lane, or back from the clicked one to it when that runs clearly shorter.
  const on = route(city, start, to);
  const back = route(city, to, start);
  const ahead =
    back === undefined || (on !== undefined && on.between <= back.between + DETOUR_SLACK);
  const links = (ahead ? on : back)?.links;
  if (links === undefined) {
    // Said only where the two meet: a lane laid somewhere else is a fresh start, not a failure.
    const a = network.roads[from.road];
    const b = network.roads[at.road];
    const meet =
      a !== undefined && b !== undefined && [a.a, a.b].some((n) => n === b.a || n === b.b);
    const direct = meet && from.road !== at.road ? laneLink(city, start, to) : undefined;
    return typeof direct === 'string'
      ? { kind: fallback, ...alone, why: direct }
      : { kind: fallback, ...alone };
  }
  const linked = new Set(track.links.map((l) => `${linkKey(l.a)}>${linkKey(l.b)}`));
  const fresh = links.filter((l) => !linked.has(`${linkKey(l.a)}>${linkKey(l.b)}`));
  if (fresh.length === 0) {
    return { kind: fallback, ...alone, why: 'Already linked' };
  }
  // The lanes in order, the picked one left out: ahead, each link's far lane; behind, its near one.
  const lanes = links.map((l) => (ahead ? l.b : l.a));
  if (!ahead) {
    lanes.reverse();
  }
  const graph = { ...network, tramLanes: [...track.lanes], tramLinks: [...track.links] };
  return {
    kind: 'link',
    lanes: lanes.map((l) => trackLaneLine(city, { road: l.road, lane: l.lane ?? 0 })),
    curves: fresh.map((l) => trackConnection(graph, layout, l).rows.map((r) => fromRoadLab(r.p))),
    links: fresh.map((l) => ({ from: pickOf(l.a), to: pickOf(l.b) })),
  };
}

const linkKey = (p: { road: number; lane: number | null }): string =>
  `${String(p.road)}:${String(p.lane)}`;

const pickOf = (p: { road: number; lane: number | null; t: number }): TrackPick => ({
  road: p.road,
  lane: p.lane ?? 0,
  t: p.t,
});
