import { cityRoadProblems, cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { priorities } from '@neon-transit/roadlab/priority.ts';
import { zebras } from '@neon-transit/roadlab/zebras.ts';
import type { City } from '@neon-transit/core';
import type { Command } from './commands.ts';
import { editedRouteInputs } from './city-edit.ts';
import { depotJunction } from './depot-junction.ts';
import type { StreetLanes } from './lanes.ts';
import { RoadNetwork } from './network.ts';
import type { RouteInputs } from './router.ts';
import { RouteBuild } from './router.ts';
import { walkingFor } from './walk-paths.ts';
import { zonesOf } from './zones.ts';
import { withoutLots } from './lot-removal.ts';

/** Metres from a junction a vehicle is near it (see prepareEdit). */
const NEAR_JUNCTION = 30;

/** Where the vehicles in traffic are, the first `count` of each (see Traffic). */
export interface Vehicles {
  readonly count: number;
  readonly edge: Int32Array;
  readonly along: Float64Array;
  readonly lane: Int8Array;
  readonly from: Int32Array;
  readonly fromLane: Int8Array;
}

/**
 * Does ahead, a piece per step, the slow work of the city edit `command` would make on `city`
 * (a depot's road): Road Lab's checks, the new street network and height fields, the walking trees to every
 * zone of the new city, and the paths through junctions `lanes` (the city's now) has made, which
 * traffic asks for again as soon as the edit lands. Each piece is kept where the edit
 * looks it up (depotJunction's last answer, the lane and walking caches), so the edit is the
 * same, only quicker. Last, the new city's route table from `routes.inputs`, a zone a piece,
 * handed to `routes.keep` at the start: the edit takes it if nothing it's built from has changed
 * by then (see RouteBuild.matches). A command that edits nothing has nothing to prepare. `taken`
 * is the lots depots have already.
 */
export function* prepareEdit(
  city: City,
  command: Command,
  taken: ReadonlySet<number>,
  lanes: StreetLanes,
  traffic: Vehicles,
  routes?: { readonly inputs: RouteInputs; readonly keep: (build: RouteBuild) => void },
): Generator<void, void, void> {
  if (command.type !== 'placeDepot') {
    return;
  }
  // The city's own problems first, by themselves: the depot's check compares with them.
  cityRoadProblems(city);
  yield;
  const edited = depotJunction(city, command.x, command.y, taken, command.mode ?? 'bus');
  if ('reason' in edited) {
    return;
  }
  // The street network, its crossings, who gives way first and the lane links (kept by layout).
  const roads = cityRoads(edited.city);
  yield;
  zebras(roads.network, roads.layout);
  yield;
  priorities(roads.network, roads.layout);
  yield;
  laneLinks(roads.network, roads.layout);
  yield;
  const network = new RoadNetwork(edited.city);
  // The height fields walkers and vehicles are drawn on, a layer a piece.
  for (const level of layers(roads.layout)) {
    yield;
    elevation(roads.network, roads.layout, roads.layout.layers.size > 0 ? level : -1);
  }
  yield;
  const { trees } = walkingFor(edited.city, network);
  yield;
  // The zones the old snapshot is carried over with, then the new city's, without the lots taken.
  zonesOf(edited.city, network);
  yield;
  const zones = zonesOf(withoutLots(edited.city, edited.junction.takenLots), network);
  for (const node of zones.node) {
    yield;
    trees.tree(node);
  }
  // Streets keep their numbers but the one split, whose turns change. Only the turns vehicles
  // are on now or about to take, which traffic and drawing ask for at once; all would take
  // seconds. Lanes are by rank in traffic, by metres right of travel in connectors.
  const split = edited.junction.split;
  const joins = network.lanes.joins;
  const ahead = new Map<string, [number, number, number][]>();
  for (const [from, leave, d, enter] of lanes.joins.madeKeys()) {
    const key = `${String(from)},${String(leave)}`;
    const list = ahead.get(key) ?? [];
    list.push([leave, d, enter]);
    ahead.set(key, list);
  }
  const off = (d: number): boolean => d >> 1 === split;
  for (let s = 0; s < traffic.count; s++) {
    const d = traffic.edge[s] ?? 0;
    const along = traffic.along[s] ?? 0;
    const lane = traffic.lane[s] ?? -1;
    const from = traffic.from[s] ?? -1;
    const fromLane = traffic.fromLane[s] ?? -1;
    if (off(d) || lane < 0) {
      continue;
    }
    if (along < NEAR_JUNCTION && from >= 0 && !off(from) && fromLane >= 0) {
      if (joins.shape(from, lanes.right(from, fromLane), d, lanes.right(d, lane))) {
        yield;
      }
    }
    if (along > lanes.laneLength(d) - NEAR_JUNCTION) {
      for (const [leave, n, enter] of ahead.get(`${String(d)},${String(lanes.right(d, lane))}`) ??
        []) {
        if (!off(n)) {
          if (joins.shape(d, leave, n, enter)) {
            yield;
          }
        }
      }
    }
  }
  if (routes === undefined) {
    return;
  }
  const build = new RouteBuild(
    network,
    trees,
    zones,
    editedRouteInputs(routes.inputs, edited.junction),
  );
  routes.keep(build);
  for (let z = 0; z < zones.count; z++) {
    yield;
    build.run(1);
  }
}
