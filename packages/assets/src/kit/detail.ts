/**
 * Level of detail for everything built inside `atDetail`. The city builds
 * thousands of buildings that are mostly seen from far off:
 *
 * - `full`: as modelled.
 * - `medium`: round things get fewer sides, bevels go and hidden bottoms are
 *   skipped. Looks the same from a street away.
 * - `low`: the small parts go too (shop interiors, mullions, fan grilles,
 *   aerial bars, chimney pots), leaving the shapes, windows, signs and
 *   lights. For a building seen from hundreds of metres.
 *
 * Randomness is untouched, so a seed gives the same building at every level.
 */
export const DETAILS = ['full', 'medium', 'low'] as const;
export type Detail = (typeof DETAILS)[number];

let level = 0;

/** Medium or low: fewer sides, no bevels, no hidden bottoms. */
export function isReducedDetail(): boolean {
  return level >= 1;
}

/** Low: leave out the small parts. */
export function isLowDetail(): boolean {
  return level >= 2;
}

/** Builds at the named level; `full`, none or a name not in DETAILS build as modelled. */
export function atDetail<T>(detail: string | undefined, build: () => T): T {
  const was = level;
  level = Math.max(0, DETAILS.indexOf(detail as Detail));
  try {
    return build();
  } finally {
    level = was;
  }
}

/** Sides for a round shape: a third of them below full detail, never under 4. */
export function sides(segments: number): number {
  return level >= 1 ? Math.max(4, Math.round(segments / 3)) : segments;
}
