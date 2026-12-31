/** A vehicle switches into or out of ultra only this far past the line, metres, so one on it doesn't flicker. */
export const ULTRA_SLACK = 2;

/** The other lines' slack, as a share of the distance. */
export const LEVEL_SLACK = 0.06;

/**
 * The level (an index into `from`, a generator's detailFrom) a vehicle `d`
 * metres from the camera is drawn at: the one whose band it's in, kept from
 * `level` until it's past the slack. Cars, buses and trams all switch this way.
 */
export function vehicleLevel(d: number, level: number, from: readonly number[]): number {
  const slack = (n: number): number => (n === 1 ? ULTRA_SLACK : (from[n] ?? 0) * LEVEL_SLACK);
  let l = Math.min(level, from.length - 1);
  while (l + 1 < from.length && d > (from[l + 1] ?? 0) + slack(l + 1)) {
    l++;
  }
  while (l > 0 && d < (from[l] ?? 0) - slack(l)) {
    l--;
  }
  return l;
}
