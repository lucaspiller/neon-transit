import { normalLocal, positionLocal } from 'three/tsl';
import type { Material } from 'three/webgpu';
import { NodeMaterial } from 'three/webgpu';

/**
 * How far the poles' shadow-only geometry is pushed out along its normals, metres each side. A
 * pole is 0.1 to 0.2 m across and a texel of the sun's shadow map about 0.2 m, so its shadow
 * rasterised in some texels and not in the next, and showed as dotted hatching along the road.
 * Pushed out by this, a pole's shadow is about 0.25 m, more than a texel, and reads as one line.
 */
const PUSH = 0.07;

/**
 * Makes `material`'s shadow a little fatter than what it draws: the visible mesh is the same, the
 * shadow pass alone moves each vertex out along its normal. It costs no draw.
 */
export function thickenShadow(material: Material): void {
  if (!(material instanceof NodeMaterial)) {
    return;
  }
  material.castShadowPositionNode = positionLocal.add(normalLocal.mul(PUSH));
}
