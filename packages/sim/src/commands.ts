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
  | SetLineHeadway
  | SetLineFare
  | SetLineDepot
  | PlaceDepot
  | RemoveDepot
  | BuyBuses
  | SellBuses
  | SetServiceProfile
  | SendBusToDepot
  | SellBus
  | LayTrack
  | LinkTrack
  | RemoveTrack;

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
 * run back from the last to the first by the quickest way (a loop,
 * as in Cities in Motion; stops for the way back go on the other kerb).
 * Line ids count up from 0 like stop ids. The line starts with no buses.
 */
export interface CreateLine {
  readonly type: 'createLine';
  readonly stops: readonly number[];
  /** 'tram' for a tram line: it runs on laid track only, from a tram depot. Buses otherwise. */
  readonly mode?: VehicleMode;
}

/** What runs a line or lives in a depot. */
export type VehicleMode = 'bus' | 'tram';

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

/**
 * How often a line's buses come, in real seconds between buses. `headway`
 * is the base the city's service profile stretches through the day;
 * `periods`, when given, overrides the profile for this line with a headway
 * per period (peak, day, evening, night; 0 for no service then). The home
 * depot sends buses out at the headway, as many as the round trip needs.
 */
export interface SetLineHeadway {
  readonly type: 'setLineHeadway';
  readonly line: number;
  readonly headway: number;
  readonly periods?: readonly [number, number, number, number] | null;
}

/** Which depot a line takes its buses from. Buses already out finish and go home to their own depot. */
export interface SetLineDepot {
  readonly type: 'setLineDepot';
  readonly line: number;
  readonly depot: number;
}

/**
 * Turns the eligible lot nearest a map position into a bus depot (see
 * depotSite). Depot ids count up from 0 like stop ids. Lines without a
 * depot take this one.
 */
export interface PlaceDepot {
  readonly type: 'placeDepot';
  readonly x: number;
  readonly y: number;
  /** 'tram' for a tram depot: its street must carry track. Buses otherwise. */
  readonly mode?: VehicleMode;
}

/** Closes a depot: its buses are sold (riders on them walk on), and its lines move to the nearest other depot. */
export interface RemoveDepot {
  readonly type: 'removeDepot';
  readonly depot: number;
}

/** Buys buses into a depot, up to its spaces. They wait there as spares until a line needs them. */
export interface BuyBuses {
  readonly type: 'buyBuses';
  readonly depot: number;
  readonly count: number;
}

/** Sells spares standing in a depot, most worn first. Buses out on lines can't be sold. */
/** Sends one bus (by id) to its depot to be serviced back to full; a spare takes its place. */
export interface SendBusToDepot {
  readonly type: 'sendBusToDepot';
  readonly bus: number;
}

/** Sells one bus (by id) wherever it is; riders on it walk on. */
export interface SellBus {
  readonly type: 'sellBus';
  readonly bus: number;
}

export interface SellBuses {
  readonly type: 'sellBuses';
  readonly depot: number;
  readonly count: number;
}

/**
 * The city's service profile: per period (peak, day, evening, night), the
 * factor every line's base headway is stretched by. 0 runs no service then.
 */
export interface SetServiceProfile {
  readonly type: 'setServiceProfile';
  readonly factors: readonly [number, number, number, number];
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
  'setLineHeadway',
  'setLineFare',
  'setLineDepot',
  'placeDepot',
  'removeDepot',
  'buyBuses',
  'sellBuses',
  'setServiceProfile',
  'sendBusToDepot',
  'sellBus',
  'layTrack',
  'linkTrack',
  'removeTrack',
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
      return [
        tick,
        code,
        command.stops.length,
        ...command.stops,
        ...(command.mode === 'tram' ? [1] : []),
      ];
    case 'editLine':
      return [tick, code, command.line, command.stops.length, ...command.stops];
    case 'removeLine':
      return [tick, code, command.line];
    case 'setLineHeadway':
      return [tick, code, command.line, command.headway, ...(command.periods ?? [-1])];
    case 'setLineFare':
      return [tick, code, command.line, command.fare];
    case 'setLineDepot':
      return [tick, code, command.line, command.depot];
    case 'placeDepot':
      return [tick, code, command.x, command.y, ...(command.mode === 'tram' ? [1] : [])];
    case 'removeDepot':
      return [tick, code, command.depot];
    case 'buyBuses':
    case 'sellBuses':
      return [tick, code, command.depot, command.count];
    case 'setServiceProfile':
      return [tick, code, ...command.factors];
    case 'sendBusToDepot':
    case 'sellBus':
      return [tick, code, command.bus];
    case 'layTrack':
    case 'removeTrack':
      return [tick, code, command.road, command.lane];
    case 'linkTrack':
      return [tick, code, ...[command.from, command.to].flatMap((p) => [p.road, p.lane, p.t])];
  }
}

/**
 * Lays tram track along one lane of a street edge, one way, as Road Lab's
 * Track tool does: `lane` is Road Lab's lane index across the road (from
 * the right-hand kerb, a boulevard's tram slots included). Costs
 * TRACK_COST_PER_METRE along it.
 */
export interface LayTrack {
  readonly type: 'layTrack';
  readonly road: number;
  readonly lane: number;
}

/**
 * Links two track lanes through the junction they share, from a lane
 * running into it to one running out (Road Lab's planTramLink): trams turn
 * only where the player links track. Refused when the curve has no room.
 * Lanes not laid yet are laid with it.
 */
export interface LinkTrack {
  readonly type: 'linkTrack';
  readonly from: TrackPick;
  readonly to: TrackPick;
}

/** A point on a track lane, as Road Lab's pickTrack gives it. */
export interface TrackPick {
  readonly road: number;
  readonly lane: number;
  readonly t: number;
}

/** Takes up one lane of track and its links. Refused while a tram line or a tram uses it. */
export interface RemoveTrack {
  readonly type: 'removeTrack';
  readonly road: number;
  readonly lane: number;
}
