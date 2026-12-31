import { ALL_RED, AMBER, crossingSeconds } from '@neon-transit/roadlab/priority.ts';
import type { RoadType } from '@neon-transit/roadlab/network.ts';
import type { JunctionPriority, Timing } from '@neon-transit/roadlab/priority.ts';
import type { DriveStyle } from './tuning.ts';

/**
 * Traffic lights: Road Lab picks the junctions that get them, groups their approaches into
 * phases and works out a fixed-time plan (`priorities`). Here that plan runs on the clock.
 * Each phase in turn gets its green, then AMBER seconds of amber, then ALL_RED seconds of red
 * all round, and the cycle starts again. Nothing is saved: the lights follow from the tick.
 */

/** What an approach's light shows. */
export const Light = { none: -1, green: 0, amber: 1, red: 2, redAmber: 3 } as const;

/**
 * Seconds of red and amber together just before a phase's green, as Nordic and Baltic lights
 * show it: get ready. Drivers still wait. It comes out of the red, inside the phase before's
 * amber and all-red.
 */
export const RED_AMBER = 2;

/** One junction's lights. */
export interface SignalPlan {
  node: number;
  cycle: number;
  /** Seconds into the cycle at time 0, so neighbouring junctions don't all change together. */
  offset: number;
  /** Per phase: seconds into the cycle its green starts, and how long it lasts. */
  starts: number[];
  greens: number[];
  /** The directed edges arriving at the junction, and each one's phase. */
  arms: number[];
  phases: number[];
  /** Per arm, seconds before its traffic's red ends that walkers over it get red (walkOf). */
  clears: number[];
}

/** The fewest seconds of green a walkers' light keeps, however long its clearance. */
export const MIN_WALK = 5;

/** Seconds of red walkers get before the turning traffic crossing a road of `type` must be clear: time to cross, and an amber's. */
export function walkClear(type: RoadType): number {
  return crossingSeconds(type) + AMBER;
}

/**
 * What the walkers over an arm see, its traffic on phase `phase` of `plan`: green while that
 * traffic has red, but red again `clear` seconds before the red ends (keeping MIN_WALK), so the
 * last to step out are over before the drivers turning across them must be gone.
 */
export function walkOf(plan: SignalPlan, phase: number, clear: number, seconds: number): number {
  if (lightOf(plan, phase, seconds) !== Light.red) {
    return Light.red;
  }
  const red = plan.cycle - (plan.greens[phase] ?? 0) - AMBER - RED_AMBER;
  const lead = Math.max(0, Math.min(clear, red - MIN_WALK));
  return lightOf(plan, phase, seconds + lead) === Light.red ? Light.green : Light.red;
}

export function makePlan(
  node: number,
  timing: Timing,
  arms: readonly { d: number; phase: number; clear?: number }[],
): SignalPlan {
  const starts: number[] = [];
  let at = 0;
  for (const green of timing.greens) {
    starts.push(at);
    at += green + AMBER + ALL_RED;
  }
  return {
    node,
    cycle: timing.cycle,
    // A spread that depends only on the node, so the same city runs the same lights.
    offset: (Math.imul(node + 1, 2654435761) >>> 0) % Math.max(1, Math.round(timing.cycle)),
    starts,
    greens: timing.greens,
    arms: arms.map((a) => a.d),
    phases: arms.map((a) => a.phase),
    clears: arms.map((a) => a.clear ?? 0),
  };
}

/** Every junction's lights, and per directed edge the plan where it arrives (-1: none) and its phase there. */
export class Signals {
  readonly plans: SignalPlan[] = [];
  readonly planOf: Int32Array;
  readonly phaseOf: Int8Array;
  readonly clearOf: Float32Array;

  /**
   * From Road Lab's priorities, over `m` roads; `into` finds the directed edge arriving at a node
   * along a road, and `type` a road's type (for the walkers' clearance, walkClear).
   */
  constructor(
    junctions: readonly JunctionPriority[],
    into: (road: number, node: number) => number,
    m: number,
    type: (road: number) => RoadType,
  ) {
    this.planOf = new Int32Array(2 * m).fill(-1);
    this.phaseOf = new Int8Array(2 * m).fill(-1);
    this.clearOf = new Float32Array(2 * m);
    for (const { node, signals, timing, arms } of junctions) {
      if (signals === undefined || timing === undefined) {
        continue;
      }
      const at = arms.map((arm) => ({
        d: into(arm.road, node),
        phase: arm.phase,
        clear: walkClear(type(arm.road)),
      }));
      for (const { d, phase, clear } of at) {
        this.planOf[d] = this.plans.length;
        this.phaseOf[d] = phase;
        this.clearOf[d] = clear;
      }
      this.plans.push(makePlan(node, timing, at));
    }
  }

  /** The light facing directed edge d at its junction, `seconds` into the simulation (Light). */
  light(d: number, seconds: number): number {
    const plan = this.plans[this.planOf[d] ?? -1];
    return plan === undefined ? Light.none : lightOf(plan, this.phaseOf[d] ?? 0, seconds);
  }

  /** What the walkers crossing `arm` (whose traffic comes in along arm ^ 1) see (walkOf; Light.none without lights). */
  walk(arm: number, seconds: number): number {
    const plan = this.plans[this.planOf[arm ^ 1] ?? -1];
    return plan === undefined
      ? Light.none
      : walkOf(plan, this.phaseOf[arm ^ 1] ?? 0, this.clearOf[arm ^ 1] ?? 0, seconds);
  }
}

/** What phase `phase` of `plan` shows `seconds` into the simulation. */
export function lightOf(plan: SignalPlan, phase: number, seconds: number): number {
  const { cycle } = plan;
  const into = (((seconds + plan.offset - (plan.starts[phase] ?? 0)) % cycle) + cycle) % cycle;
  const green = plan.greens[phase] ?? 0;
  if (into < green) {
    return Light.green;
  }
  if (into < green + AMBER) {
    return Light.amber;
  }
  return into >= cycle - RED_AMBER ? Light.redAmber : Light.red;
}

/**
 * Whether a vehicle `dist` metres short of the stop line at `v` m/s stops for `light`: 0 not, 1
 * gently, 2 braking hard. On red (or red and amber) it stops, hard if it must. On amber a driver
 * who rushes (`style.rush`) puts its foot down for the line if it can make it, at that speed,
 * within the amber; otherwise, as anyone else, it stops if it can do so gently, else goes on
 * through. (Too fast even to stop hard on red, it goes too: that can't be undone.)
 */
export function stopFor(light: number, v: number, dist: number, style: DriveStyle): number {
  if (light === Light.none || light === Light.green) {
    return 0;
  }
  if (light === Light.amber && rushes(v, dist, style)) {
    return 0;
  }
  const room = Math.max(0, dist) + 0.1;
  if ((v * v) / (3 * style.brake) <= room) {
    return 1;
  }
  return light !== Light.amber && (v * v) / (2 * style.hardBrake) <= room ? 2 : 0;
}

/** Whether a driver short of the line on amber guns it to get through: it can make it in time. */
function rushes(v: number, dist: number, style: DriveStyle): boolean {
  return style.rush !== undefined && dist >= 0 && dist <= v * style.rush * AMBER;
}

/** What a driver's free speed is multiplied by for `light`: over the limit while it rushes an amber. */
export function rushFor(light: number, v: number, dist: number, style: DriveStyle): number {
  return light === Light.amber && rushes(v, dist, style) ? (style.rush ?? 1) : 1;
}
