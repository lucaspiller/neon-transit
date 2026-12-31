import type { SignalPlan } from '@neon-transit/sim';
import { Light } from '@neon-transit/sim';

/** Seconds until phase `phase` of `plan` next changes between go and stop: its green's end, or its next green. */
export function secondsLeft(plan: SignalPlan, phase: number, seconds: number): number {
  const { cycle } = plan;
  const into = (((seconds + plan.offset - (plan.starts[phase] ?? 0)) % cycle) + cycle) % cycle;
  const green = plan.greens[phase] ?? 0;
  return Math.ceil(into < green ? green - into : cycle - into);
}

/** What the walkers over an arm see when its traffic shows `light`: green only on its red (as the sim's Crossings). */
export function walkLight(light: number): number {
  return light === Light.red ? Light.green : light === Light.none ? Light.none : Light.red;
}
