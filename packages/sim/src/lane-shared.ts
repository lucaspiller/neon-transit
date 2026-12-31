import { TURN_LATERAL, TURN_MIN_SPEED } from './tuning.ts';

/** A path through a node from the end of one lane to the start of the next. */
export interface Connector {
  /** A number for it, unique among connectors (-1 for none). */
  readonly id: number;
  /** The node it goes through, and a number for it among that node's connectors (-1 for none). */
  readonly junction: number;
  readonly slot: number;
  /** Metres. */
  readonly length: number;
  /** Radians it turns through, end to end (0 straight on). */
  readonly bend: number;
  /** Fastest a vehicle takes it, m/s (see turnSpeed). */
  readonly speed: number;
  /** Points in city space, and metres from the start to each. */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly s: Float64Array;
}

export const NO_CONNECTOR: Connector = {
  id: -1,
  junction: -1,
  slot: -1,
  length: 0,
  bend: 0,
  speed: Infinity,
  x: new Float64Array(0),
  y: new Float64Array(0),
  s: new Float64Array(0),
};

/** Fastest a vehicle takes a connector `length` metres long turning through `bend` radians. */
export function turnSpeed(length: number, bend: number): number {
  if (bend < 0.15 || length <= 0) {
    return Infinity;
  }
  return Math.max(TURN_MIN_SPEED, Math.sqrt((TURN_LATERAL * length) / bend));
}

/** Points on a connector. */
/** Metres between two paths' centre lines closer than which cars on them would touch (a car's width and a little). */
export const CONFLICT_GAP = 2.2;

/** Metres apart two paths start within which they leave the same lane. */
export const SAME_LANE = 1;

/** A spot on a lane or connector, in city space. */
export interface LanePlace {
  readonly x: number;
  readonly y: number;
  /** Way of travel: a unit vector, and atan2 of it. */
  readonly dx: number;
  readonly dy: number;
  readonly heading: number;
  /**
   * The street under it and the share along it from `from` to `to`, for its height: below 0 or
   * above 1 when run on straight past a node (see surfaceAt).
   */
  readonly edge: number;
  readonly t: number;
}

/** A car waiting at a stop line, as turns keep clear of it: metres from the lane end to its middle, half its length and width (with a little room). */
export const WAITING_CAR = { stand: 2.6, length: 2.5, width: 1.15 } as const;
