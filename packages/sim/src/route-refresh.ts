import { TICKS_PER_HOUR } from '@neon-transit/core';
import type { RouteBuild, RouteInputs } from './router.ts';
import { ROUTE_REFRESH_HOURS, ROUTE_SPREAD_TICKS } from './tuning.ts';

/**
 * When the route table is refreshed for traffic and parking: every
 * ROUTE_REFRESH_HOURS, from what the streets were like ROUTE_SPREAD_TICKS
 * before, built a slice of zones each tick in between, so no one tick
 * builds it all. An edit rebuilds the table at once (see rebuilt).
 */
export class RouteRefresh {
  /** The tick the next refresh comes into use. */
  nextTick: number;
  private building: RouteBuild | undefined;
  private readonly begin: (inputs: RouteInputs) => RouteBuild;

  /**
   * `inputs`: a save's build under way, for its next refresh. It is begun
   * again from them; it comes out the same however it was sliced.
   */
  constructor(nextTick: number, begin: (inputs: RouteInputs) => RouteBuild, inputs?: RouteInputs) {
    this.nextTick = nextTick;
    this.begin = begin;
    this.building = inputs === undefined ? undefined : begin(inputs);
  }

  /** What the refresh under way is built from, for saves; undefined when none is. */
  get inputs(): RouteInputs | undefined {
    return this.building?.inputs;
  }

  /**
   * At the start of tick `tick`, with no edit to rebuild for: the build that
   * comes into use now, finished but for its transit part, or undefined.
   */
  step(tick: number, capture: () => RouteInputs): RouteBuild | undefined {
    if (tick >= this.nextTick) {
      const done = this.building;
      this.building = undefined;
      this.nextTick += Math.round(ROUTE_REFRESH_HOURS * TICKS_PER_HOUR);
      return done;
    }
    if (tick === this.nextTick - ROUTE_SPREAD_TICKS) {
      this.building = this.begin(capture());
    }
    this.building?.runShare(this.nextTick - tick);
    return undefined;
  }

  /**
   * The city was just edited at tick `tick`, and the refresh under way begun again from zone
   * none. One due within ROUTE_SPREAD_TICKS is put off until ROUTE_SPREAD_TICKS from now, so it
   * is still built a slice a tick rather than on the tick it's due.
   */
  edited(tick: number): void {
    if (this.building !== undefined && this.nextTick - tick < ROUTE_SPREAD_TICKS) {
      this.nextTick = tick + ROUTE_SPREAD_TICKS;
    }
  }

  /**
   * The table was just rebuilt at tick `tick` for an edit. A refresh due
   * within ROUTE_SPREAD_TICKS would be built from older streets than it, so
   * it is dropped: that refresh comes and goes with no new table.
   */
  rebuilt(tick: number): void {
    if (tick >= this.nextTick - ROUTE_SPREAD_TICKS) {
      this.building = undefined;
    }
    if (tick >= this.nextTick) {
      this.nextTick += Math.round(ROUTE_REFRESH_HOURS * TICKS_PER_HOUR);
    }
  }
}
