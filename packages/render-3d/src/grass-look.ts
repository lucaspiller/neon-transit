import type { Node } from 'three/webgpu';
import { cameraPosition, float, mix, positionWorld, smoothstep, vec3 } from 'three/tsl';

/**
 * How grass is shaded, wherever it is: flat and unlit. By day its albedo takes one low sun from a
 * side (so a hill reads, and a lawn is the same green whichever way it faces), and the far land
 * turns blue-grey; by night it keeps a faint blue share of its albedo. The landscape's meadow
 * (surroundings.ts) and the city's lawns (surfaces.ts) both call `grassLook`, so they match.
 */

type Vec3Node = Node<'vec3'>;
type Float = Node<'float'>;

/** The sun for relief: lower than the city's, so hills read from far off. Three space. */
const SUN = [-0.5, 1, -0.35] as const;
const NIGHT = [0.09, 0.105, 0.15] as const;
/** Far grass turns blue-grey by day, from this far to this far, as a share. */
const FAR_BLUE = [0x6c, 0x82, 0xa4].map((c) => (c / 255) ** 2.2);
const FAR_FROM = 2500;
const FAR_TO = 9000;
const FAR_SHARE = 0.6;

/**
 * The colour of grass of this albedo (linear) on a surface facing `normal` (world space), `day` 0
 * at night to 1 by day. Haze is the caller's: the land takes a share of the scene's, the city's
 * ground the scene fog.
 */
export function grassLook(albedo: Vec3Node, normal: Vec3Node, day: Float): Vec3Node {
  const sun = vec3(SUN[0], SUN[1], SUN[2]).normalize();
  const shade = float(0.5).add(float(0.75).mul(normal.dot(sun).max(0)));
  const far = smoothstep(
    float(FAR_FROM),
    float(FAR_TO),
    positionWorld.sub(cameraPosition).length(),
  ).mul(FAR_SHARE);
  const blue = vec3(FAR_BLUE[0] ?? 0, FAR_BLUE[1] ?? 0, FAR_BLUE[2] ?? 0);
  return mix(
    albedo.mul(vec3(NIGHT[0], NIGHT[1], NIGHT[2])),
    mix(albedo, blue, far).mul(shade),
    day,
  );
}
