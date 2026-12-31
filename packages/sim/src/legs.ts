import { PortableMath } from '@neon-transit/core';

/** Metres along polyline `leg` (x, y pairs). */
export function legLength(leg: readonly number[]): number {
  let total = 0;
  for (let k = 2; k < leg.length; k += 2) {
    total += Math.hypot((leg[k] ?? 0) - (leg[k - 2] ?? 0), (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0));
  }
  return total;
}

/** The point a share `t` of the way along polyline `leg` (x, y pairs), and the heading there. */
export function alongLeg(
  leg: readonly number[],
  t: number,
): { x: number; y: number; heading: number } {
  let left = t * legLength(leg);
  for (let k = 2; k < leg.length; k += 2) {
    const dx = (leg[k] ?? 0) - (leg[k - 2] ?? 0);
    const dy = (leg[k + 1] ?? 0) - (leg[k - 1] ?? 0);
    const span = Math.hypot(dx, dy);
    if (left <= span || k + 2 >= leg.length) {
      const f = span > 0 ? Math.min(left / span, 1) : 0;
      return {
        x: (leg[k - 2] ?? 0) + dx * f,
        y: (leg[k - 1] ?? 0) + dy * f,
        heading: PortableMath.atan2(dy, dx),
      };
    }
    left -= span;
  }
  return { x: leg[0] ?? 0, y: leg[1] ?? 0, heading: 0 };
}
