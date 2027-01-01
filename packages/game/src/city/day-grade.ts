import type { Node } from 'three/webgpu';
import { uniform } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { NOON_ELEVATION } from '@neon-transit/render-3d';

/** The tone mapping's exposure gain under a shining sun at the morning's height, and what noon keeps of it. */
const SUN_EXPOSURE = 0.14;
const NOON_EXPOSURE_KEPT = 0.5;
/**
 * Sun heights, degrees: the 08:30 benchmark (19.6) and above keep the day's look as tuned; the
 * exposure lift eases off from NOON_EASE_FROM to the noon height, and the shade is lifted and
 * cooled, and the warm bounce thinned, as the sun drops from LOW_SUN_FROM to LOW_SUN_TO.
 */
const NOON_EASE_FROM = 22;
const LOW_SUN_FROM = 18.5;
const LOW_SUN_TO = 14;
/** The warm street bounce is a night and dusk light: by day it is capped at what 08:30 has. */
const DAY_BOUNCE_SHARE = 0.08;

/** Eased 0 to 1: flat at both ends, so the lights settle into day and night. */
export function smooth(x: number): number {
  return x * x * (3 - 2 * x);
}

/** 0 at `from` and before, 1 at `to` and beyond (either way round), eased. */
function smoothBetween(from: number, to: number, x: number): number {
  return smooth(Math.min(1, Math.max(0, (x - from) / (to - from))));
}

/** How far the exposure lift has eased off towards noon, and how low the sun is (for the shade), both 0 to 1. */
export function dayGrade(elevation: number): { noonEase: number; lowSun: number } {
  const degrees = (elevation * 180) / Math.PI;
  return {
    noonEase: smoothBetween(NOON_EASE_FROM, NOON_ELEVATION, degrees),
    lowSun: smoothBetween(LOW_SUN_FROM, LOW_SUN_TO, degrees),
  };
}

/** The tone mapping's exposure: a shining sun lifts it so the day is crisp, less towards noon; the night's stays as tuned. */
export function dayExposure(base: number, sunShines: number, noonEase: number): number {
  return base * (1 + SUN_EXPOSURE * (1 - (1 - NOON_EXPOSURE_KEPT) * noonEase) * sunShines);
}

/** The warm bounce light's share, 0 to 1, at this daylight and sun strength: by day it is capped. */
export function bounceShare(daylight: number, strength: number): number {
  return Math.min(1 - smooth(daylight), 1 + (DAY_BOUNCE_SHARE - 1) * strength);
}

/**
 * The bloom's threshold: 0.85 as tuned. A low sun lights a wall so bright that it glares, and the
 * halo reads as a flare on a tower's sunlit face, so as the sun drops the threshold goes up to where
 * only lamps and signs bloom. `lowSun` is 0 at night and at the morning's height and above.
 */
const BLOOM_THRESHOLD = 0.85;
const BLOOM_THRESHOLD_LOW_SUN = 2.5;
const bloomLevel = uniform(BLOOM_THRESHOLD);

/** Sets how low the sun is (0 to 1) for the bloom's threshold. */
export function setBloomLowSun(lowSun: number): void {
  bloomLevel.value = BLOOM_THRESHOLD + (BLOOM_THRESHOLD_LOW_SUN - BLOOM_THRESHOLD) * lowSun;
}

/** The bloom passes dayBloom made last, for the debug panel's scale switch. */
let glow: ReturnType<typeof bloom> | undefined;

/** The scene colour with the bloom added. ?bloomscale=0.25 starts it at a quarter of the screen. */
export function dayBloom(sceneColor: Node<'vec4'>): Node<'vec4'> {
  glow = bloom(sceneColor, 0.7, 0.45, bloomLevel);
  const quarter = new URLSearchParams(location.search).get('bloomscale');
  setBloomScale(quarter === '0.25' ? 0.25 : 0.5);
  // TSL's typings build nodes as intersections, which this rule can't follow.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  return sceneColor.add(glow);
}

/** The bloom's start, a fraction of the screen: three's 0.5, or 0.25 (cheaper, a little softer). */
export function bloomScale(): number {
  return glow?.getResolutionScale() ?? 0.5;
}

export function setBloomScale(scale: number): void {
  glow?.setResolutionScale(scale);
}

/**
 * Daylight to light level: day is about this many times brighter than night, and through dusk the
 * light falls by the same factor in each step, as it does outside. So the sky, haze, fill and
 * the street's day colours (all driven by the light level) darken steadily instead of holding
 * bright till the very end.
 */
const DAY_OVER_NIGHT = 12;
/** Daylight where the sunset's warm band in the sky is strongest, and how far either side it lasts. */
const TWILIGHT_AT = 0.52;
const TWILIGHT_SPAN = 0.22;

/** How much day the city shows once the sun is fully up, whatever the eased level of the clock's ramp. */
const SUNLIT = 0.97;

function lightLevel(daylight: number): number {
  return (DAY_OVER_NIGHT ** daylight - 1) / (DAY_OVER_NIGHT - 1);
}

/** The city's light level at this daylight and sun strength: it follows the sun once it is up. */
export function cityLight(daylight: number, strength: number): number {
  return Math.max(lightLevel(daylight), SUNLIT * strength);
}

/** The sunset's warm band in the sky, 0 to 1: it belongs to a sun that has set, so it fades as the sun shines. */
export function twilightAmount(daylight: number, strength: number): number {
  return smooth(Math.max(0, 1 - Math.abs(daylight - TWILIGHT_AT) / TWILIGHT_SPAN)) * (1 - strength);
}
