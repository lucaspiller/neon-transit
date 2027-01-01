import type { LanePlace } from './lane-shared.ts';

/** A turn's sampled path (see StreetLanes.turnPath). */
export interface TurnPath {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly s: Float64Array;
}

/**
 * Turn paths by everything fitting one reads: its lane ends, the cars waiting by it, the centre
 * lines it keeps right of and the asphalt round it, all to the last bit. A city edit makes new
 * lanes for the whole city, but the turns of every junction it didn't touch come out the same, so
 * the new lanes take them from the old ones' memo rather than fitting them again (fitting is the
 * slow part of an edit). Same inputs, same path: nothing a vehicle does changes.
 */
export class TurnMemo {
  private readonly paths = new Map<string, TurnPath>();
  /** The memo of the lanes made before these: an edit's old city. Only one back, not a chain. */
  private prior: TurnMemo | undefined;

  constructor(prior: TurnMemo | undefined) {
    this.prior = prior;
  }

  /** Drops the prior memo, so memos don't hold every city before them. */
  forget(): void {
    this.prior = undefined;
  }

  /** The path for `key`, from here or the prior memo (kept here from then on), else made. */
  path(key: string, make: () => TurnPath): TurnPath {
    let path = this.paths.get(key) ?? this.prior?.paths.get(key);
    if (path === undefined) {
      path = make();
    }
    this.paths.set(key, path);
    return path;
  }
}

/** A lane place's part of a turn's key. */
function placeKey(p: LanePlace): string {
  return `${String(p.x)},${String(p.y)},${String(p.dx)},${String(p.dy)}`;
}

/** An asphalt ring's part of a turn's key: its corners, exactly. */
export function ringKey(xs: Float64Array, ys: Float64Array): string {
  let key = '';
  for (let i = 0; i < xs.length; i++) {
    key += `${String(xs[i])},${String(ys[i])};`;
  }
  return key;
}

/**
 * A turn's key: `rings` the keys of the asphalt rings it is fitted to (their order doesn't count,
 * only whether a point is on any), `any` whether the city has asphalt at all.
 */
export function turnKey(
  a: LanePlace,
  b: LanePlace,
  waiting: readonly LanePlace[],
  keep: { readonly a: number; readonly b: number },
  rings: string[],
  any: boolean,
): string {
  return [
    placeKey(a),
    placeKey(b),
    String(keep.a),
    String(keep.b),
    String(any),
    waiting.map(placeKey).join('|'),
    rings.sort().join('/'),
  ].join('#');
}

/** The memo of the lanes made last, which the next lanes made read as their prior. */
let latest: TurnMemo | undefined;

/** A memo for new lanes, reading the last lanes' memo. */
export function nextTurnMemo(): TurnMemo {
  latest?.forget();
  latest = new TurnMemo(latest);
  return latest;
}
