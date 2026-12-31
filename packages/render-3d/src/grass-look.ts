import type { Node } from 'three/webgpu';
import { cameraPosition, float, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';

/**
 * How grass is shaded, wherever it is. By day it is flat and unlit: its albedo takes one low sun
 * from a side (so a hill reads, and a lawn is the same green whichever way it faces) and the far
 * land turns blue-grey. By night it goes through the scene's own lights, the moon and the sky's
 * fill, like everything else in the city, so a lawn and the landscape beside it are lit alike.
 * The landscape's land (surroundings.ts) and the city's lawns (surfaces.ts) both call
 * `grassSurface`, and both are fogged by the scene's own fog.
 */

type Vec3Node = Node<'vec3'>;
type Float = Node<'float'>;

/** The sun for relief: lower than the city's, so hills read from far off. Three space. */
const SUN = [-0.5, 1, -0.35] as const;
/** Far grass turns blue-grey by day, from this far to this far, as a share. */
const FAR_BLUE = [0x6c, 0x82, 0xa4].map((c) => (c / 255) ** 2.2);
const FAR_FROM = 2500;
const FAR_TO = 9000;
const FAR_SHARE = 0.6;
/** What a night's grass keeps of its albedo before the scene's lights: it is a dark meadow, not a pale one. */
const NIGHT_ALBEDO = [0.3, 0.34, 0.4] as const;

export interface GrassSurface {
  /** The material's colour: grass at night, lit by the scene (black by day). */
  readonly color: Vec3Node;
  /** The material's own light: grass by day, flat (black at night). */
  readonly emissive: Vec3Node;
}

/**
 * Grass of this albedo (linear) on a surface facing `normal` (world space), `day` 0 at night to 1
 * by day. Fog is the material's: the scene's.
 */
export function grassSurface(albedo: Vec3Node, normal: Vec3Node, day: Float): GrassSurface {
  const sun = vec3(SUN[0], SUN[1], SUN[2]).normalize();
  const shade = float(0.5).add(float(0.75).mul(normal.dot(sun).max(0)));
  const far = smoothstep(
    float(FAR_FROM),
    float(FAR_TO),
    positionWorld.sub(cameraPosition).length(),
  ).mul(FAR_SHARE);
  const blue = vec3(FAR_BLUE[0] ?? 0, FAR_BLUE[1] ?? 0, FAR_BLUE[2] ?? 0);
  const night = float(1).sub(day);
  return {
    color: albedo.mul(vec3(NIGHT_ALBEDO[0], NIGHT_ALBEDO[1], NIGHT_ALBEDO[2])).mul(night),
    emissive: mix(albedo, blue, far).mul(shade).mul(day),
  };
}
