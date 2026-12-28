/**
 * Everything that changes the simulation from outside goes in as a command,
 * stamped with the tick it applies on. Commands are applied between ticks,
 * before the stamped tick is stepped, so a replay of the same commands on
 * the same save gives the same state.
 */
export type Command = CloseStreet;

/**
 * Closes the street nearest a map position to vehicles, or opens it again.
 * People still walk it. The route table is rebuilt on the tick it applies.
 * The first network change; G3's stops and lines follow the same path.
 */
export interface CloseStreet {
  readonly type: 'closeStreet';
  readonly x: number;
  readonly y: number;
  readonly closed: boolean;
}

export interface StampedCommand {
  readonly tick: number;
  readonly command: Command;
}

/** A command as numbers, for state hashes. */
export function commandNumbers({ tick, command }: StampedCommand): number[] {
  // The 1 is closeStreet's type code; G3's commands get their own.
  return [tick, 1, command.x, command.y, command.closed ? 1 : 0];
}
