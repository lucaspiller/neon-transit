import type { FrontageInput } from '@neon-transit/assets';
import { FRONTAGE_STEP, frontageFlight, frontageLean } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { FittedLot } from './fit.ts';
import type { FittedFrontage } from './front-layout.ts';
import { forecourtFront, frontInput, frontLayout } from './front-layout.ts';
import { drawnGround } from './terrain.ts';

export type { FittedFrontage } from './front-layout.ts';

/**
 * Fitting a building's frontage (see the assets' frontage generator): the
 * path from the middle of its front wall, where the simulation's walkers come
 * out (Zones.doorX), square across to the back of the pavement, and the room
 * either side of it (front-layout.ts).
 */

/** Across a forecourt, where its ground is asked for the paving's sides to reach down to. */
const ACROSS = [0, 0.25, 0.5, 0.75, 1];

/**
 * The frontage for a fitted building standing at `floor`, or undefined where
 * it fronts no street it can walk out onto, is up against the pavement, or
 * the way out would cross another lot.
 *
 * A forecourt is a ramp from the floor to the pavement (`forecourtFront`),
 * with the ground drawn under it noted so its sides reach down to it; any
 * other frontage follows the ground as drawn, banked up to the street.
 */
export function fitFrontage(city: City, fit: FittedLot, floor: number): FittedFrontage | undefined {
  const layout = frontLayout(city, fit);
  if (layout === undefined) {
    return undefined;
  }
  const { dx, dy, ux, uy, length, room } = layout;
  // The drawn ground at s metres out and x across the frame (+x is (uy, -ux)).
  const drawn = drawnGround(city);
  const groundAt = (s: number, x: number): number =>
    drawn(dx + ux * s + uy * x, dy + uy * s - ux * x);
  const forecourt = forecourtFront(fit, layout, floor);
  if (forecourt !== undefined) {
    const lean = frontageLean(forecourt.input);
    const under: number[] = [];
    for (let y = 0; ; y += FRONTAGE_STEP) {
      const s = Math.min(y, length);
      let low = Infinity;
      for (const t of ACROSS) {
        const x = -room[0] + t * (room[0] + room[1]);
        low = Math.min(low, groundAt(s, x) - lean(x, s) - floor);
      }
      under.push(low);
      if (s >= length) {
        break;
      }
    }
    return { ...forecourt, input: { ...forecourt.input, under } };
  }
  // The frame's +x is (uy, -ux). Heights of the ground as drawn, banked up to the street.
  const ground: number[] = [];
  const cross: number[] = [];
  const width = Math.max(1, room[0] + room[1]);
  for (let y = 0; ; y += FRONTAGE_STEP) {
    const s = Math.min(y, length);
    ground.push(groundAt(s, 0) - floor);
    cross.push((groundAt(s, room[1]) - groundAt(s, -room[0])) / width);
    if (s >= length) {
      break;
    }
  }
  // Up to just under the pavement's top at the end, so the bit tucked under
  // it stays under.
  ground[ground.length - 1] = layout.endTop - floor;
  cross[cross.length - 1] = layout.endCross;
  const input: FrontageInput = frontInput(fit, layout, ground, cross);
  // Too steep for steps from the door to reach the ground.
  if (frontageFlight(input) === undefined) {
    return undefined;
  }
  return { x: dx, y: dy, z: floor, rotation: Math.atan2(-ux, uy), input };
}
