/**
 * Level of detail for everything built inside `withLowDetail`. The city
 * builds thousands of buildings that are rarely seen closer than 50 m, so
 * round things get fewer sides, bevels go and hidden bottoms are skipped.
 * Randomness is untouched, so a seed gives the same building either way.
 */
let low = false;

export function isLowDetail(): boolean {
  return low;
}

export function withLowDetail<T>(build: () => T): T {
  const was = low;
  low = true;
  try {
    return build();
  } finally {
    low = was;
  }
}

/**
 * The two levels as a generator's `details`: `full` as modelled, `low` as
 * the city builds it.
 */
export const KIT_DETAILS = ['full', 'low'] as const;

/** Builds at the named level: low inside `withLowDetail`, anything else as modelled. */
export function atDetail<T>(detail: string | undefined, build: () => T): T {
  return detail === 'low' ? withLowDetail(build) : build();
}

/** Sides for a round shape: a third of them at low detail, never under 4. */
export function sides(segments: number): number {
  return low ? Math.max(4, Math.round(segments / 3)) : segments;
}
