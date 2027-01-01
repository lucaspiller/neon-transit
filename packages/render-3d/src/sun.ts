import { Color, Vector3 } from 'three/webgpu';
import type { PerspectiveCamera } from 'three/webgpu';
import { DAWN_FROM, DAY_FROM, DUSK_FROM, NIGHT_FROM } from '@neon-transit/core';

/**
 * The sun by day: where it stands for the hour of the game's clock, how strongly and in what
 * colour it shines, and the box of ground its shadow map has to cover for the camera's view.
 * Three space throughout: x east, y up, north is -z.
 */

/** The short late-autumn day: the sun is up from sunrise to sunset, highest at midday. */
const SUNRISE = 6.5;
const SUNSET = 17.5;
/** Its height at midday, degrees: stylised: higher than an autumn sun really gets, so noon shadows are short and open. */
export const NOON_ELEVATION = 44;
/** Compass bearing (degrees clockwise from north) at midday: due south; it swings this far per hour. */
const NOON_AZIMUTH = 180;
const DEGREES_PER_HOUR = 17;
const HEIGHT_CURVE = 1.3;

export interface SunPosition {
  /** Radians above the horizon (negative below it). */
  readonly elevation: number;
  /** Unit vector from the ground toward the sun. */
  readonly toSun: Vector3;
}

/** Where the sun is at `hour` (0 to 24, as the game clock counts). */
export function sunAt(hour: number): SunPosition {
  // Bent so the sun climbs quickly off the horizon: morning and afternoon stay low, and the
  // stretch around noon high and short-shadowed.
  const height =
    Math.max(0, Math.sin(((hour - SUNRISE) / (SUNSET - SUNRISE)) * Math.PI)) ** HEIGHT_CURVE;
  const elevation = ((NOON_ELEVATION * Math.PI) / 180) * Math.max(0, height);
  const bearing = ((NOON_AZIMUTH + (hour - 12) * DEGREES_PER_HOUR) * Math.PI) / 180;
  const flat = Math.cos(elevation);
  const toSun = new Vector3(
    Math.sin(bearing) * flat,
    Math.sin(elevation),
    -Math.cos(bearing) * flat,
  );
  return { elevation, toSun };
}

/** The game clock's daylight for an hour: 0 night to 1 day, ramping across each twilight (core's daylightAt). */
export function daylightAtHour(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h < DAWN_FROM || h >= NIGHT_FROM) {
    return 0;
  }
  if (h < DAY_FROM) {
    return (h - DAWN_FROM) / (DAY_FROM - DAWN_FROM);
  }
  if (h < DUSK_FROM) {
    return 1;
  }
  return (NIGHT_FROM - h) / (NIGHT_FROM - DUSK_FROM);
}

/**
 * The hour to put the sun at when only the daylight is known (a pose, a slider): noon for full
 * daylight, and the evening side of the ramp below it, where dusk is.
 */
export function hourOfDaylight(daylight: number): number {
  return daylight >= 1 ? 12 : NIGHT_FROM - (NIGHT_FROM - DUSK_FROM) * daylight;
}

/**
 * How much of the sun is shining, 0 to 1: full through the day, and handing over to the moon as
 * the daylight falls through its middle (0.5), where the key light swaps.
 */
export function sunStrength(daylight: number): number {
  const x = Math.min(1, Math.max(0, (daylight - 0.5) / 0.2));
  return x * x * (3 - 2 * x);
}

const LOW_SUN = new Color(0xffa05a);
const HIGH_SUN = new Color(0xfff6ea);
/** Elevations, degrees, between which the sun goes from its low warm colour to neutral. */
const WARM_UNTIL = 6;
const NEUTRAL_FROM = 34;

/** The sun's colour at this elevation: warm and low, neutral at midday. Not its brightness. */
export function sunColor(elevation: number, out = new Color()): Color {
  const deg = (elevation * 180) / Math.PI;
  const x = Math.min(1, Math.max(0, (deg - WARM_UNTIL) / (NEUTRAL_FROM - WARM_UNTIL)));
  return out.copy(LOW_SUN).lerp(HIGH_SUN, x * x * (3 - 2 * x));
}

/** The sun's light when high and at full strength; a low sun is boosted so the ground stays bright. */
export const SUN_INTENSITY = 4;
const LOW_SUN_BOOST = 1.3;

/** Its intensity at this elevation and strength. */
export function sunIntensity(elevation: number, strength: number): number {
  const deg = (elevation * 180) / Math.PI;
  const x = Math.min(1, Math.max(0, (deg - 8) / 30));
  return SUN_INTENSITY * strength * (LOW_SUN_BOOST + (1 - LOW_SUN_BOOST) * x * x * (3 - 2 * x));
}

/** The box the sun's shadow map covers: a light camera's placing and orthographic bounds. */
export interface ShadowBox {
  readonly position: Vector3;
  /** A point the light looks at. */
  readonly target: Vector3;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly near: number;
  readonly far: number;
}

export interface ShadowFitOptions {
  /** Shadow map texels along each side. */
  readonly mapSize: number;
  /** Metres from the camera past which nothing is shadowed (the near levels of detail's reach). */
  readonly reach: number;
  /** The ground's height under the view, metres. */
  readonly groundY: number;
  /** How far above the ground a caster can reach, metres. */
  readonly casterTop: number;
}

/** The smallest box side, metres, and the ratio between the sizes a side snaps to. */
const MIN_SIDE = 24;
const SIDE_STEP = 2 ** 0.25;
/** Slack round the view: across the light, and up it for ground sloping off the plane the view is measured on. */
const SLACK_ACROSS = 10;
const SLACK_UP = 30;

/** The screen's corners, edge middles and middle: rays to find the ground the view covers. */
const NDC: readonly (readonly [number, number])[] = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [0, 0],
];

function snapSide(side: number): number {
  const steps = Math.ceil(
    Math.log(Math.max(side, MIN_SIDE) / MIN_SIDE) / Math.log(SIDE_STEP) - 1e-9,
  );
  return MIN_SIDE * SIDE_STEP ** steps;
}

/**
 * The ortho box for a sun's shadow map that covers the ground `camera` sees within `reach`,
 * or undefined when the camera is too far above it to have any. The box's sides snap to a few
 * sizes and its centre to whole texels of that size, so panning slides the map a whole texel at
 * a time and the shadows' edges don't crawl; only a change of size resamples them.
 */
export function fitShadow(
  camera: PerspectiveCamera,
  toSun: Vector3,
  { mapSize, reach, groundY, casterTop }: ShadowFitOptions,
): ShadowBox | undefined {
  const eye = camera.position;
  const height = Math.max(0, eye.y - groundY);
  if (height >= reach) {
    return undefined;
  }
  const radius = Math.sqrt(reach * reach - height * height);
  camera.updateMatrixWorld();
  const ground: Vector3[] = [];
  const ray = new Vector3();
  for (const [x, y] of NDC) {
    ray.set(x, y, 0.5).unproject(camera).sub(eye).normalize();
    // Where the ray meets the ground; a ray that never does (level, or up) goes out to the reach.
    const flat = Math.hypot(ray.x, ray.z) || 1;
    const along =
      ray.y < -1e-3 && eye.y > groundY ? Math.min(radius, (height / -ray.y) * flat) : radius;
    ground.push(
      new Vector3(eye.x + (ray.x / flat) * along, groundY, eye.z + (ray.z / flat) * along),
    );
  }
  // The light camera's axes, as it builds them looking along -toSun with y up.
  const right = new Vector3().crossVectors(new Vector3(0, 1, 0), toSun).normalize();
  const up = new Vector3().crossVectors(toSun, right);
  let a0 = Infinity;
  let a1 = -Infinity;
  let b0 = Infinity;
  let b1 = -Infinity;
  let c0 = Infinity;
  let c1 = -Infinity;
  for (const point of ground) {
    const a = point.dot(right);
    const b = point.dot(up);
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    b0 = Math.min(b0, b);
    b1 = Math.max(b1, b);
    // Casters stand between the ground and their tops, toward the sun from the view.
    for (const y of [-SLACK_UP, casterTop]) {
      const c = point.dot(toSun) + y * toSun.y;
      c0 = Math.min(c0, c);
      c1 = Math.max(c1, c);
    }
  }
  a0 -= SLACK_ACROSS;
  a1 += SLACK_ACROSS;
  b0 -= SLACK_UP;
  b1 += SLACK_UP;
  const width = snapSide(a1 - a0);
  const depth = snapSide(b1 - b0);
  const texelA = width / mapSize;
  const texelB = depth / mapSize;
  const centreA = Math.round((a0 + a1) / 2 / texelA) * texelA;
  const centreB = Math.round((b0 + b1) / 2 / texelB) * texelB;
  const top = c1 + 10;
  const position = new Vector3()
    .addScaledVector(right, centreA)
    .addScaledVector(up, centreB)
    .addScaledVector(toSun, top);
  return {
    position,
    target: position.clone().addScaledVector(toSun, -1),
    halfWidth: width / 2,
    halfHeight: depth / 2,
    near: 1,
    far: top - c0 + 10,
  };
}
