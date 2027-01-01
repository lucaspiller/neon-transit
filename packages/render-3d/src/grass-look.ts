import type { Node } from 'three/webgpu';
import { cameraPosition, float, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';
import { lowSun } from './low-sun.ts';

/**
 * How grass is shaded, wherever it is. It goes through the scene's own lights, by day and night
 * alike: the sun (and the shadows it casts, so a tree's falls across a lawn), the sky's fill and,
 * by night, the moon, like everything else in the city, so a lawn and the landscape beside it are
 * lit alike. By day the far land turns blue-grey, and by night the meadow is dark.
 * The landscape's land (surroundings.ts) and the city's lawns (surfaces.ts) both call
 * `grassSurface`, and both are fogged by the scene's own fog.
 */

type Vec3Node = Node<'vec3'>;
type Float = Node<'float'>;

/** Far grass turns blue-grey by day, from this far to this far, as a share. */
const FAR_BLUE = [0x6c, 0x82, 0xa4].map((c) => (c / 255) ** 2.2);
const FAR_FROM = 2500;
const FAR_TO = 9000;
const FAR_SHARE = 0.6;
/** What a night's grass keeps of its albedo before the scene's lights: it is a dark meadow, not a pale one. */
const NIGHT_ALBEDO = [0.3, 0.34, 0.4] as const;

/** What the day's sun and sky leave of a meadow's albedo: the lit grass reads as the old flat one did. */
const DAY_ALBEDO = 1;
/**
 * A low sun is orange, and orange light on green grass reads brown-grey. As it drops (lowSun),
 * the lawn's albedo leans to green so the lit grass stays green and the shade stays green too.
 * Linear, per channel; 1 (no change) at the morning's height and above.
 */
const LOW_SUN_GRASS = [0.68, 1.1, 0.9] as const;

/** What a low sun leaves of green ground's albedo, to multiply in: the grass and the bare earth beside it lean green as it drops. */
export const lowSunGreen: Vec3Node = mix(
  vec3(1, 1, 1),
  vec3(LOW_SUN_GRASS[0], LOW_SUN_GRASS[1], LOW_SUN_GRASS[2]),
  lowSun,
);

export interface GrassSurface {
  /** The material's colour: the grass, lit by the scene. */
  readonly color: Vec3Node;
  /** The material's own light: none; grass shines only by the scene's lights. */
  readonly emissive: Vec3Node;
}

/**
 * Grass of this albedo (linear), `day` 0 at night to 1 by day. Fog is the material's: the scene's.
 */
export function grassSurface(albedo: Vec3Node, day: Float): GrassSurface {
  const far = smoothstep(
    float(FAR_FROM),
    float(FAR_TO),
    positionWorld.sub(cameraPosition).length(),
  ).mul(FAR_SHARE);
  const blue = vec3(FAR_BLUE[0] ?? 0, FAR_BLUE[1] ?? 0, FAR_BLUE[2] ?? 0);
  const night = albedo.mul(vec3(NIGHT_ALBEDO[0], NIGHT_ALBEDO[1], NIGHT_ALBEDO[2]));
  const bright = mix(albedo.mul(lowSunGreen), blue, far).mul(DAY_ALBEDO);
  return { color: mix(night, bright, day), emissive: vec3(0, 0, 0) };
}
