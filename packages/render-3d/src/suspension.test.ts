import { tuning } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { CAR_SWAY, SWAY_STRIDE, swayMeasure, swayRest, swayStep, swayWake } from './suspension.ts';

const TICK = 0.05;
/** The sim's speeds are real ones times this, its accelerations times its square. */
const SIM = tuning.MOVEMENT_SPEED;
/** Sim speeds, one a tick, from `v` real metres a second changing by `a` real m/s². */
const speeds = (v: number, a: number): number[] =>
  Array.from({ length: 40 }, (_, i) => v * SIM + a * SIM * SIM * i * TICK);

/** A car driving at `speeds` (sim m/s, one per tick) turning `turn` radians a tick, drawn at 60 fps. */
function ride(speeds: readonly number[], turn = 0): { pitch: number[]; roll: number[] } {
  const s = new Float32Array(SWAY_STRIDE);
  swayRest(s, 0);
  const pitch: number[] = [];
  const roll: number[] = [];
  for (const v of speeds) {
    swayMeasure(CAR_SWAY, s, 0, v * TICK, turn, TICK);
    for (let f = 0; f < 3; f++) {
      swayStep(CAR_SWAY, s, 0, 1 / 60, 0);
      pitch.push(s[0] ?? 0);
      roll.push(s[2] ?? 0);
    }
  }
  return { pitch, roll };
}

describe('suspension', () => {
  test('braking noses down, pulling away noses up, a steady speed settles level', () => {
    // 3 m/s² either way, in real-world terms, for two seconds.
    const braking = ride(speeds(12, -3));
    const pulling = ride(speeds(0, 3));
    const steady = ride(speeds(10, 0));
    const lastOf = (xs: number[]): number => xs[xs.length - 1] ?? 0;
    // About 0.3 g: a degree and a half.
    expect(lastOf(braking.pitch)).toBeCloseTo(-0.3 * CAR_SWAY.pitchPerG, 2);
    expect(lastOf(pulling.pitch)).toBeCloseTo(0.3 * CAR_SWAY.pitchPerG, 2);
    expect(Math.abs(lastOf(steady.pitch))).toBeLessThan(1e-4);
  });

  test('a left turn leans it right, no further than its limit', () => {
    const gentle = ride(speeds(8, 0), 0.02);
    const hard = ride(speeds(20, 0), 0.2);
    expect(gentle.roll.at(-1) ?? 0).toBeGreaterThan(0.005);
    expect(Math.max(...hard.roll)).toBeLessThanOrEqual(CAR_SWAY.maxLean * 1.3);
    expect(ride(speeds(8, 0), -0.02).roll.at(-1) ?? 0).toBeLessThan(-0.005);
  });

  test('it eases into a lean rather than snapping', () => {
    const braking = ride(speeds(12, -3));
    const aim = -0.3 * CAR_SWAY.pitchPerG;
    // Two ticks in (six frames) it's still on its way.
    expect(braking.pitch[5] ?? 0).toBeGreaterThan(aim * 0.9);
    const steps = braking.pitch.slice(1).map((p, i) => Math.abs(p - (braking.pitch[i] ?? 0)));
    expect(Math.max(...steps)).toBeLessThan(Math.abs(aim) * 0.25);
  });

  test('the body follows a steady climb, and a step in the road comes out as a soft bob', () => {
    const s = new Float32Array(SWAY_STRIDE);
    swayWake(s, 0, 1);
    let worst = 0;
    for (let f = 0; f < 120; f++) {
      swayStep(CAR_SWAY, s, 0, 1 / 60, 1);
      worst = Math.max(worst, Math.abs(s[4] ?? 0));
    }
    expect(worst).toBeLessThan(1e-6);
    // The road jumps 5 cm in one frame: the body stays behind, then catches up.
    swayStep(CAR_SWAY, s, 0, 1 / 60, 1 + 0.05 * 60);
    swayStep(CAR_SWAY, s, 0, 1 / 60, 1);
    expect(s[4] ?? 0).toBeLessThan(-0.025);
    let over = 0;
    for (let f = 0; f < 120; f++) {
      swayStep(CAR_SWAY, s, 0, 1 / 60, 1);
      over = Math.max(over, s[4] ?? 0);
    }
    expect(over).toBeLessThan(0.015);
    expect(Math.abs(s[4] ?? 0)).toBeLessThan(0.002);
  });
});
