/**
 * Everything that changes the simulation from outside goes in as a command,
 * stamped with the tick it applies on. Commands are applied between ticks,
 * before the stamped tick is stepped, so a replay of the same commands on
 * the same save gives the same state.
 */
export type Command = SpawnProbes;

/**
 * G0 test agents: probes wander the street graph so the map, the worker,
 * saves and the determinism test have something moving. Citizens replace
 * them in G2. Placed by map position, snapped to the nearest street node.
 */
export interface SpawnProbes {
  readonly type: 'spawnProbes';
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

export interface StampedCommand {
  readonly tick: number;
  readonly command: Command;
}

export const MAX_PROBES_PER_COMMAND = 1000;
