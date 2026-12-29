/**
 * Level of detail for everything built inside `atDetail`. The city builds
 * thousands of buildings that are mostly seen from far off, so each level
 * has a distance it is first seen from, and keeps only the parts that still
 * cover enough pixels there:
 *
 * - `full`: as modelled, for the tiles nearest the camera.
 * - `medium`: from 100 m. Bevels, ledges and fine ribs go; round things get
 *   only as many sides as show.
 * - `low`: from 400 m. Roof clutter, brackets, masts and thin trim go too,
 *   leaving the shapes, windows, signs and lights.
 * - `lowest`: from 1200 m. Only the main masses: a few prisms with their
 *   windows painted on by the facade shader, and the lit panels.
 *
 * Generators ask `shows(size)` (or `showsLine`, `showsGlow`) with a part's
 * real size rather than naming levels, so what a building keeps follows from
 * its shape. Randomness is untouched, so a seed gives the same building at
 * every level.
 */
export const DETAILS = ['full', 'medium', 'low', 'lowest'] as const;
export type Detail = (typeof DETAILS)[number];

/** Metres from the camera at which each of DETAILS takes over, for buildings. */
export const DETAIL_FROM: readonly number[] = [0, 100, 400, 1200];

/** The screen parts are judged against: a 4K screen's height in pixels. */
export const SCREEN_HEIGHT = 2160;
/** The city camera's vertical field of view, degrees. */
export const CITY_FOV = 45;
/** Pixels a part must cover to be kept; fog and bloom hide anything smaller. */
export const MIN_PIXELS = 4;
/**
 * Pixels a thin, long part (a mast, a post, a rail) must be wide to be kept:
 * a line shows long after a dot of the same width would not.
 */
export const MIN_LINE_PIXELS = 1.5;
/** A lit part counts this many times its size: bloom spreads it. */
export const GLOW_SPREAD = 2;
/** A part that hardly stands out from what is behind it (grey plant on a grey roof) counts this much of its size. */
export const LOW_CONTRAST = 0.5;

/** Screen pixels per metre at 1 m from the camera (about 2600): pixels = this x size / distance. */
export const PIXELS_PER_METRE_AT_1M = SCREEN_HEIGHT / (2 * Math.tan((CITY_FOV * Math.PI) / 360));

/** Metres from which a part `size` metres across covers fewer than `pixels`: about 650 x size at 4 px. */
export function visibleUntil(size: number, pixels = MIN_PIXELS): number {
  return (size * PIXELS_PER_METRE_AT_1M) / pixels;
}

/** The smallest part, metres, that covers `pixels` from `distance` metres. */
export function smallestShown(distance: number, pixels = MIN_PIXELS): number {
  return (distance * pixels) / PIXELS_PER_METRE_AT_1M;
}

let level = 0;
let nearest = 0;

/** The level being built, as an index into DETAILS. */
export function detailLevel(): number {
  return level;
}

/** Is a part `size` metres across (its smaller visible side) kept at this level? */
export function shows(size: number): boolean {
  return size >= smallestShown(nearest);
}

/** Is a thin, long part `width` metres wide kept at this level? */
export function showsLine(width: number): boolean {
  return width >= smallestShown(nearest, MIN_LINE_PIXELS);
}

/** Is a lit part `width` by `height` metres kept? Its lit area counts, spread by bloom. */
export function showsGlow(width: number, height: number): boolean {
  return shows(Math.sqrt(Math.abs(width * height)) * GLOW_SPREAD);
}

/** Is a face `a` by `b` metres seen at all: wide enough as a line, big enough as a dot? */
export function showsFace(a: number, b: number): boolean {
  return showsLine(Math.min(a, b)) && shows(Math.max(a, b));
}

/** Below full: hidden bottoms are skipped. */
export function isReducedDetail(): boolean {
  return level >= 1;
}

/**
 * Builds at the named level; `full`, none or a name not in DETAILS build as
 * modelled. `from` gives each level's distance (buildings' by default).
 */
export function atDetail<T>(
  detail: string | undefined,
  build: () => T,
  from: readonly number[] = DETAIL_FROM,
): T {
  const was = [level, nearest] as const;
  level = Math.max(0, DETAILS.indexOf(detail as Detail));
  nearest = from[level] ?? from.at(-1) ?? 0;
  try {
    return build();
  } finally {
    [level, nearest] = was;
  }
}

/**
 * Sides for a round shape of radius `radius`: as few as keep each facet's
 * bulge (the sagitta, r(1 - cos(pi/n))) under the smallest part shown, never
 * more than `segments` or under 4.
 */
export function sides(segments: number, radius: number): number {
  const most = smallestShown(nearest);
  if (most <= 0) {
    return segments;
  }
  if (most >= radius) {
    return Math.min(segments, 4);
  }
  const n = Math.ceil(Math.PI / Math.acos(1 - most / radius));
  return Math.max(Math.min(segments, 4), Math.min(segments, n));
}
