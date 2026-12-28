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
 * Builds a stop on the street nearest a map position, on one kerb: `side`
 * is stopSide's (1 right of the street's from → to, -1 left), and buses
 * call there only driving that way. Stop ids count up from 0 in the order
 * stops are built and are never reused, so a script knows the id of every
 * stop it places.
 */
export interface PlaceStop {
  readonly type: 'placeStop';
  readonly x: number;
  readonly y: number;
  readonly side: 1 | -1;
}

/** Takes a stop down; lines through it skip it (and go when fewer than 2 stops are left). */
export interface RemoveStop {
  readonly type: 'removeStop';
  readonly stop: number;
}

/**
 * Opens a line through stops in order: buses call at each in turn, then
 * run back from the last to the first by the quickest way (a round trip,
 * as in Cities in Motion; stops for the way back go on the other kerb).
 * Line ids count up from 0 like stop ids. The line starts with no buses.
 */
export interface CreateLine {
  readonly type: 'createLine';
  readonly stops: readonly number[];
}

/** Re-routes a line through new stops; its buses start again spread along it. */
export interface EditLine {
  readonly type: 'editLine';
  readonly line: number;
  readonly stops: readonly number[];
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
      return [tick, code, command.x, command.y, command.side];
    case 'removeStop':
      return [tick, code, command.stop];
    case 'createLine':
      return [tick, code, command.stops.length, ...command.stops];
    case 'editLine':
      return [tick, code, command.line, command.stops.length, ...command.stops];
    case 'removeLine':
      return [tick, code, command.line];
    case 'setLineBuses':
      return [tick, code, command.line, command.count];
    case 'setLineFare':
      return [tick, code, command.line, command.fare];
  }
}
