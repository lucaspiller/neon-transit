/**
 * Vehicles tilt to the grade of the road under them, so on a slope they climb
 * nose up instead of level, each a step above the one in front. The grade is
 * how much a vehicle climbed since it was last measured, once it has gone
 * GRADE_BASE along its heading (backwards too: reversing into a space).
 */

/** A vehicle's grade is how much it climbed over at least this far along its heading, metres. */
export const GRADE_BASE = 1.5;

/** The steepest a vehicle tilts, radians: past it is a jump in height (onto a bridge), not a road. */
const MAX_PITCH = 0.3;

/**
 * The tilt, radians nose up, for a vehicle facing `heading` that moved by
 * (dx, dy) and climbed dz since its grade was last measured: undefined while
 * it hasn't gone far enough along to tell, NaN when it moved mostly sideways
 * (round a tight corner) and should measure again from here.
 */
export function measuredPitch(
  dx: number,
  dy: number,
  dz: number,
  heading: number,
): number | undefined {
  const along = dx * Math.cos(heading) + dy * Math.sin(heading);
  if (Math.abs(along) >= GRADE_BASE) {
    return pitchOf(dz, along);
  }
  return dx * dx + dy * dy < 4 * GRADE_BASE * GRADE_BASE ? undefined : Number.NaN;
}

/** The tilt for climbing `rise` over `run` metres along the heading (negative going backwards), within MAX_PITCH. */
export function pitchOf(rise: number, run: number): number {
  return Math.min(Math.max(Math.atan(rise / run), -MAX_PITCH), MAX_PITCH);
}
