import type { SignalPlan } from '@neon-transit/sim';
import { Light, lightOf } from '@neon-transit/sim';
import type { ReflectSource } from '../wet.ts';
import { SIGNAL_COLORS } from './paint.ts';
import type { TrafficLights } from './placement.ts';
import { HOUSING, Shape } from './placement.ts';

/**
 * Lit lenses on wet roads. Each head is one static source for the wet
 * roads, binned once with the lamps and signs; the light changes only its
 * colour, which `signalColors` writes for the wet roads to take over. A
 * change of lights shows plainly on the road under a kerb head, softer than
 * a neon sign's streak.
 */

/** The brightest channel of a lit lens's reflection. */
const STRENGTH = 55;
/** Metres along the road a lens's streak reaches. */
const REACH = 20;
/** Half a lens, metres. */
const HALF = 0.15;

/**
 * One source per head, at its face. It starts lit (the wet roads leave out a dark source when
 * they pick each cell's shortlist) and `signalColors` sets its colour from then on.
 */
export function signalSources(lights: TrafficLights): ReflectSource[] {
  return lights.heads.map((h) => {
    const nx = -Math.sin(h.rotation);
    const ny = Math.cos(h.rotation);
    const front = HOUSING.depth / 2;
    return {
      x: h.x + nx * front,
      y: h.y + ny * front,
      z: h.z,
      normal: [nx, ny, 0],
      halfWidth: HALF,
      halfHeight: HALF,
      color: RED,
      reach: REACH,
    };
  });
}

function scaled(c: readonly [number, number, number]): readonly [number, number, number] {
  const top = Math.max(...c);
  return [(c[0] / top) * STRENGTH, (c[1] / top) * STRENGTH, (c[2] / top) * STRENGTH];
}

const RED = scaled(SIGNAL_COLORS.red);
const AMBER = scaled(SIGNAL_COLORS.amber);
const GREEN = scaled(SIGNAL_COLORS.green);
const TRAM = scaled(SIGNAL_COLORS.tram);
/** Red and amber together: their sum, held to the same brightest channel. */
const RED_AMBER = scaled([RED[0] + AMBER[0], RED[1] + AMBER[1], RED[2] + AMBER[2]]);
const DARK = [0, 0, 0] as const;

function colorOf(light: number, tram: boolean): readonly [number, number, number] {
  if (light === Light.none) {
    return DARK;
  }
  if (tram) {
    return TRAM;
  }
  return light === Light.green
    ? GREEN
    : light === Light.amber
      ? AMBER
      : light === Light.red
        ? RED
        : RED_AMBER;
}

/**
 * Writes each head's reflected colour at `seconds` into `out` (three floats
 * per head, in `signalSources` order). True when any changed, so the wet
 * roads are only rewritten on a change of lights.
 */
export function signalColors(lights: TrafficLights, seconds: number, out: Float32Array): boolean {
  const { plans, heads } = lights;
  let changed = false;
  heads.forEach((h, i) => {
    const plan: SignalPlan | undefined = plans[h.plan];
    const light = plan === undefined ? Light.none : lightOf(plan, h.phase, seconds);
    const c = colorOf(light, h.shape === Shape.tram);
    for (let k = 0; k < 3; k++) {
      const value = c[k] ?? 0;
      if (out[i * 3 + k] !== value) {
        out[i * 3 + k] = value;
        changed = true;
      }
    }
  });
  return changed;
}
