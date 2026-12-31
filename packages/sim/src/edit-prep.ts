import { cityRoadProblems } from '@neon-transit/core';
import type { City } from '@neon-transit/core';
import type { Command } from './commands.ts';
import { depotJunction } from './depot-junction.ts';
import { RoadNetwork } from './network.ts';
import { walkingFor } from './walk-paths.ts';
import { Zones } from './zones.ts';

/**
 * Does ahead, a piece per step, the slow work of the city edit `command` would make on `city`
 * (a depot's road): Road Lab's checks, the new street network, and the walking trees to every
 * zone of the new city, about three quarters of an edit. Each piece is kept where the edit
 * looks it up (depotJunction's last answer, the lane and walking caches), so the edit is the
 * same, only quicker. A command that edits nothing has nothing to prepare. `taken` is the lots
 * depots have already.
 */
export function* prepareEdit(
  city: City,
  command: Command,
  taken: ReadonlySet<number>,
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
  yield;
  const network = new RoadNetwork(edited.city);
  yield;
  const { trees } = walkingFor(edited.city, network);
  yield;
  const zones = new Zones(edited.city, network);
  for (const node of zones.node) {
    yield;
    trees.tree(node);
  }
}
