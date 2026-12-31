import { shows } from '@neon-transit/assets';

/**
 * The level being built inside `atDetail`, 0 (full) to 3 (lowest), read
 * back from the smallest part it keeps: 0.15 m at 100 m, 0.6 m at 400 m,
 * 1.85 m at 1200 m.
 */
export function detailNow(): number {
  return shows(0.1) ? 0 : shows(0.5) ? 1 : shows(1.5) ? 2 : 3;
}
