import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { OCC_RANGE } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { attribute, float, mix, smoothstep, step } from 'three/tsl';

/**
 * How the baked wall heights (`occ`, see bakeOcclusion) darken the sky fill:
 * a soft contact band at the foot of a wall, where it meets the ground, a
 * deck or a roof, and another under an eave or slab. Set as the materials'
 * `aoNode`, which three multiplies into the indirect light only, so the sun
 * and the night's own lights never see it. It fades out with the day
 * uniform, so night is as it was.
 */

/** Share of the sky fill a wall foot loses at the contact, and the metres the band reaches up. */
export const FOOT_SHADE = 0.65;
export const FOOT_REACH = 2.2;
/** The same under an eave or a slab. */
export const HEAD_SHADE = 0.4;
export const HEAD_REACH = 1.2;

/** Materials with walls, as made by bakeOcclusion. */
const WITH_OCC: readonly MaterialName[] = ['facade', 'roof', 'stone', 'metal'];

/** The share of sky fill left at this fragment: 1 on anything that has no baked heights. */
export function occlusionNode(day: Node<'float'>): Node<'float'> {
  // Unorm16 of height / OCC_RANGE, plus 1 metre, so 0 is none.
  const occ = attribute<'vec2'>('occ', 'vec2').mul(OCC_RANGE);
  const present = step(0.5, occ.x);
  const foot = occ.x.sub(1);
  const head = occ.y.sub(1);
  const footShade = float(FOOT_SHADE).mul(float(1).sub(smoothstep(0, FOOT_REACH, foot)));
  const headShade = float(HEAD_SHADE).mul(float(1).sub(smoothstep(0, HEAD_REACH, head)));
  const open = float(1).sub(footShade).mul(float(1).sub(headShade));
  return mix(float(1), open, present.mul(day));
}

/** Darkens the sky fill at the walls of a set of building materials: see occlusionNode. */
export function occludeBuildings(
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  day: Node<'float'>,
): void {
  const node = occlusionNode(day);
  for (const name of WITH_OCC) {
    materials[name].material.aoNode = node;
  }
}
