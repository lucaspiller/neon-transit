/**
 * Everything that changes the simulation from outside goes in as a command,
 * stamped with the tick it applies on. Commands are applied between ticks,
 * before the stamped tick is stepped, so a replay of the same commands on
 * the same save gives the same state. A command that can't apply (no
 * street there, not enough money) is dropped with a notice.
 */
export type Command =
  | CloseStreet
  | PlaceStop
  | RemoveStop
  | CreateLine
  | EditLine
  | RemoveLine
  | SetLineBuses
  | SetLineFare;

/**
 * Closes the street nearest a map position to vehicles, or opens it again.
 * People still walk it. The route table is rebuilt on the tick it applies.
 */
export interface CloseStreet {
  readonly type: 'closeStreet';
  readonly x: number;
  readonly y: number;
  readonly closed: boolean;
}

/**
 * Builds a stop on the street nearest a map position. Stop ids count up
 * from 0 in the order stops are built and are never reused, so a script
 * knows the id of every stop it places.
 */
export interface PlaceStop {
  readonly type: 'placeStop';
  readonly x: number;
  readonly y: number;
}

/** Takes a stop down; lines through it skip it (and go when fewer than 2 stops are left). */
export interface RemoveStop {
  readonly type: 'removeStop';
  readonly stop: number;
}

/**
 * Opens a line through stops in order. A loop runs back from the last stop
 * to the first; otherwise buses turn at the end and come back. Line ids
 * count up from 0 like stop ids. The line starts with no buses.
 */
export interface CreateLine {
  readonly type: 'createLine';
  readonly stops: readonly number[];
  readonly loop: boolean;
}

/** Re-routes a line through new stops; its buses start again spread along it. */
export interface EditLine {
  readonly type: 'editLine';
  readonly line: number;
  readonly stops: readonly number[];
  readonly loop: boolean;
}

export interface RemoveLine {
  readonly type: 'removeLine';
  readonly line: number;
}

/** Buys or sells buses until the line has `count`. */
export interface SetLineBuses {
  readonly type: 'setLineBuses';
  readonly line: number;
  readonly count: number;
}

/** Credits per boarding. */
export interface SetLineFare {
  readonly type: 'setLineFare';
  readonly line: number;
  readonly fare: number;
}

export interface StampedCommand {
  readonly tick: number;
  readonly command: Command;
}

export const COMMAND_TYPES = [
  'closeStreet',
  'placeStop',
  'removeStop',
  'createLine',
  'editLine',
  'removeLine',
  'setLineBuses',
  'setLineFare',
] as const satisfies readonly Command['type'][];

/** A command as numbers, for state hashes. */
export function commandNumbers({ tick, command }: StampedCommand): number[] {
  const code = COMMAND_TYPES.indexOf(command.type) + 1;
  switch (command.type) {
    case 'closeStreet':
      return [tick, code, command.x, command.y, command.closed ? 1 : 0];
    case 'placeStop':
      return [tick, code, command.x, command.y];
    case 'removeStop':
      return [tick, code, command.stop];
    case 'createLine':
      return [tick, code, command.loop ? 1 : 0, command.stops.length, ...command.stops];
    case 'editLine':
      return [
        tick,
        code,
        command.line,
        command.loop ? 1 : 0,
        command.stops.length,
        ...command.stops,
      ];
    case 'removeLine':
      return [tick, code, command.line];
    case 'setLineBuses':
      return [tick, code, command.line, command.count];
    case 'setLineFare':
      return [tick, code, command.line, command.fare];
  }
}
