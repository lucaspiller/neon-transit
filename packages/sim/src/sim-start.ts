import { nextFloat, TICKS_PER_SECOND } from '@neon-transit/core';
import { expectedSeconds } from './choice.ts';
import type { Simulation } from './simulation.ts';

/** Most trips planned and taken in a row before the clock: a day holds a handful. */
const MAX_TRIPS = 40;
/**
 * A trip takes this many times what expectedSeconds says. Measured on seed 42 by
 * running to 08:00, 12:00 and 22:00 for real: trips there average two game hours
 * (jams, long walks), so about as many are out at once as with this factor and
 * far fewer with 1.
 */
const TRIP_SLOWDOWN = 4;
/**
 * How long before the time it is to show a game that starts mid-day is simulated for (fifteen game
 * minutes), so that people are on the road, in their cars and in the jams as they would be. Longer
 * than LEAVE_SPREAD, so everyone who set off with the plan is out by then.
 */
export const START_WARM_UP_TICKS = 562;
/** People still on a trip at the start set off within this many ticks (ten game minutes). */
const LEAVE_SPREAD = 375;

/**
 * Starts a fresh simulation part way through the day, without simulating the
 * hours before it. Each citizen starts at home with their day planned from
 * tick 0 (see Planner); this plays that plan forward on paper. A trip that
 * set off and got there by `tick` (at the usual trip time, see expectedSeconds, times TRIP_SLOWDOWN)
 * is done: they are at its end, and plan again from the arrival. One still
 * under way is not drawn halfway along: they stay at its start and set off
 * within the next few minutes, spread out, so a run of a few game minutes puts
 * them on the road. Everyone else waits where the plan has them.
 *
 * Only for a fresh simulation, before its first step; it uses the random
 * stream, so a run that starts this way is its own run, not an earlier one.
 */
export function placeCitizens(sim: Simulation, tick: number): void {
  const ctz = sim.citizens;
  for (let c = 0; c < ctz.count; c++) {
    for (let trips = 0; trips < MAX_TRIPS && (ctz.wake[c] ?? 0) <= tick; trips++) {
      const depart = ctz.wake[c] ?? 0;
      const origin = ctz.lot[c] ?? 0;
      const dest = ctz.dest[c] ?? 0;
      const arrive =
        origin === dest
          ? depart
          : depart +
            Math.round(
              expectedSeconds(sim.routes, sim.zones, origin, dest) *
                TICKS_PER_SECOND *
                TRIP_SLOWDOWN,
            );
      if (arrive > tick) {
        ctz.wake[c] = tick + Math.floor(nextFloat(sim.rng) * Math.min(arrive - tick, LEAVE_SPREAD));
        break;
      }
      ctz.lot[c] = dest;
      ctz.activity[c] = ctz.purpose[c] ?? 0;
      sim.planner.plan(c, arrive);
    }
  }
}
