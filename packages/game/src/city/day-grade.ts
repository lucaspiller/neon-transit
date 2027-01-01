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
