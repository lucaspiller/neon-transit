import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { box } from '../kit/shapes.ts';
import { srgb } from '../palette.ts';

/**
 * The steps up to a door that is a little above the pavement outside, where
 * the wall is too close to the pavement for a path (see the frontage): solid
 * stone blocks stacked out from the wall onto the pavement. Modelled in the
 * frame of the frontage: origin on the wall at the door's floor level, +y out
 * from the wall, z up.
 */
export interface DoorStepsInput {
  /** How far the floor is above the pavement at the door, metres. */
  readonly rise: number;
  /** Clear width of the flight, metres. */
  readonly width: number;
}

/** Riser of a step, and the most steps in a flight, so a tall rise runs steeper. */
const RISE = 0.17;
const MOST_STEPS = 8;
const TREAD = 0.3;
/** The blocks go this far under the pavement, so no gap shows below them. */
const SUNK = 0.3;
/** Stone, the colour of the frontage's own steps. */
const STONE = srgb(0x3e3b38);

/** The riser's count for a floor `rise` above the pavement: the last is up from the pavement. */
export function doorStepCount(rise: number): number {
  return Math.min(MOST_STEPS, Math.max(1, Math.ceil(rise / RISE - 1e-6)));
}

/** How far the flight reaches out from the wall, metres. */
export function doorStepsReach(rise: number): number {
  return (doorStepCount(rise) - 1) * TREAD;
}

/** Nothing when one riser does it (the threshold). */
export function doorSteps(input: DoorStepsInput): AssetBuild {
  const b = new AssetBuilder();
  const count = doorStepCount(input.rise);
  const riser = input.rise / count;
  // Step k (1 first, at the door) tops out k risers under the floor and runs k treads from the wall.
  for (let k = 1; k < count; k++) {
    const top = -k * riser;
    const depth = k * TREAD;
    const height = input.rise + SUNK - k * riser;
    b.add(
      'stone',
      box(input.width, depth, height, { color: STONE }),
      place(0, depth / 2, top - height),
    );
  }
  return b.build();
}
