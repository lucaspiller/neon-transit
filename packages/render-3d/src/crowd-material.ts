import type { AssetMaterial } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import {
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  MeshStandardNodeMaterial,
} from 'three/webgpu';
import {
  abs,
  asin,
  attribute,
  cameraPosition,
  cos,
  distance,
  exp2,
  float,
  floor,
  Fn,
  max,
  min,
  mix,
  mod,
  modelWorldMatrix,
  normalGeometry,
  normalLocal,
  positionGeometry,
  sin,
  step,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import { markGlow } from './agents-paint.ts';
import { PERSON_LEVEL_FROM } from './person-tags.ts';
import { carLit } from './surfaces.ts';

/**
 * How the people are posed and painted, on the GPU. One material draws every
 * person type (and, for the walkers, level): each instance carries (as `crowdPlace`, `crowdWalk`, `crowdCoat`,
 * `crowdAccent` and `crowdShade`, see PersonSlots) where they stand, how far
 * they have walked, how they are dressed and whether they are marked. The vertex
 * shader keeps the level of detail for the person's distance and the parts
 * their flags show, scissors the legs and swings the arms from the metres
 * walked (so a planted foot sweeps back at walking pace and doesn't slide), and
 * bobs the upper body at each step. The fragment side tints coat and accent.
 */

/** Floats per vec4 slot, and the instance data per person, in order. */
export const SLOT = 4;
export const PERSON_ATTRIBUTES = [
  'crowdPlace',
  'crowdWalk',
  'crowdCoat',
  'crowdAccent',
  'crowdShade',
] as const;
export const PERSON_FLOATS = PERSON_ATTRIBUTES.length * SLOT;

/**
 * The instance layout, each four floats:
 * place (x, y, z, heading); walk (metres walked, gait 0 to 1, swing at a walk
 * in radians, swing stood still); coat (linear RGB, scale); accent (RGB,
 * flags); shade (skin, hair, metres a full step cycle, 1 if marked).
 */
export const SLOTS = { place: 0, walk: 1, coat: 2, accent: 3, shade: 4 } as const;

/** How far a walker's upper body rises and falls each step, metres. */
const BOB = 0.018;
/** Debug paint per level, as the cars': green near, yellow mid, magenta far. */
const LEVEL_TINT = [vec3(0.1, 1, 0.1), vec3(1, 0.9, 0.1), vec3(1, 0.1, 0.9)] as const;

/** 1 where `a` is `b` (both whole numbers), else 0. */
const is = (a: Node<'float'>, b: number): Node<'float'> => float(1).sub(min(abs(a.sub(b)), 1));

/** The geometry for a person mesh's instances: `base`'s attributes and a fresh interleaved buffer of `capacity` people. */
export function crowdGeometry(
  base: {
    getAttribute(name: string): unknown;
  },
  capacity: number,
): { geometry: InstancedBufferGeometry; data: Float32Array; buffer: InstancedInterleavedBuffer } {
  const geometry = new InstancedBufferGeometry();
  for (const name of ['position', 'normal', 'color', 'facade', 'windows', 'uv']) {
    const attribute = base.getAttribute(name);
    if (attribute !== undefined) {
      geometry.setAttribute(name, attribute as never);
    }
  }
  // One interleaved buffer for all of a person's data: WebGPU allows 8 vertex buffers.
  const data = new Float32Array(capacity * PERSON_FLOATS);
  const buffer = new InstancedInterleavedBuffer(data, PERSON_FLOATS);
  PERSON_ATTRIBUTES.forEach((name, k) => {
    geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, SLOT, k * SLOT));
  });
  return { geometry, data, buffer };
}

/**
 * The people's paint: the kit's paint, tinted per person, moved and posed per
 * person. `cars` is the headlight light map (they light the people as they do
 * everything else), `tint` the debug switch that paints each level its colour.
 * With `byDistance` (the default) the level is picked here from the distance to
 * the camera, for a mesh holding every level. Without, the mesh holds one
 * level (the walkers', bucketed by the CPU) and its vertices' own tag is the level.
 */
export function crowdMaterial(
  paint: AssetMaterial,
  cars?: Node<'vec3'>,
  tint?: Node<'float'>,
  byDistance = true,
): MeshStandardNodeMaterial {
  const where = attribute('crowdPlace', 'vec4');
  const walk = attribute('crowdWalk', 'vec4');
  const coat = attribute('crowdCoat', 'vec4');
  const accent = attribute('crowdAccent', 'vec4');
  const shade = attribute('crowdShade', 'vec4');
  const tags = attribute('windows', 'vec4');
  const joint = attribute('facade', 'vec4');

  const origin = vec3(where.x, where.y, where.z);
  const heading = where.w;
  // The level for this distance, from the camera to the person's feet.
  const seen = distance(modelWorldMatrix.mul(vec4(origin, 1)).xyz, cameraPosition);
  const level = byDistance
    ? step(PERSON_LEVEL_FROM[1] ?? 70, seen).add(step(PERSON_LEVEL_FROM[2] ?? 240, seen))
    : tags.w;

  const material = new MeshStandardNodeMaterial();
  material.positionNode = Fn(() => {
    // Legs scissor about the hips and arms swing against them, on a near-linear swing so the
    // planted foot sweeps back at walking pace; a swung leg lengthens (1 / cos) so its foot
    // stays on the ground, and the body above the hips bobs as the legs pass.
    const phase = walk.x.div(shade.z).mul(Math.PI * 2);
    const reach = mix(walk.w, walk.z, walk.y);
    const swing = asin(sin(phase).mul(0.97)).div(Math.asin(0.97)).mul(reach);
    const limb = tags.y;
    const leg = is(abs(limb), 1);
    const k = mix(limb, limb.mul(-0.3), step(1.5, abs(limb)));
    const a = swing.mul(k);
    const p = positionGeometry;
    const ca = cos(a);
    const sa = sin(a);
    const dx = p.x.sub(joint.x);
    const dz = p.z.sub(joint.y).mul(mix(float(1), float(1).div(ca), leg));
    const bob = abs(cos(phase)).mul(BOB).mul(walk.y).mul(float(1).sub(leg));
    const posed = vec3(
      joint.x.add(dx.mul(ca)).sub(dz.mul(sa)),
      p.y,
      joint.y.add(dx.mul(sa)).add(dz.mul(ca)).add(bob),
    ).mul(coat.w);
    // The parts this person shows at this level.
    const feature = tags.z;
    const flag = mod(floor(accent.w.div(exp2(max(feature.sub(1), 0)))), 2);
    const shown = max(step(feature, 0.5), flag).mul(
      is(tags.w, 0)
        .mul(is(level, 0))
        .add(is(tags.w, 1).mul(is(level, 1)))
        .add(is(tags.w, 2).mul(is(level, 2))),
    );
    const c = cos(heading);
    const sn = sin(heading);
    const n = normalGeometry;
    normalLocal.assign(vec3(n.x.mul(c).sub(n.y.mul(sn)), n.x.mul(sn).add(n.y.mul(c)), n.z));
    const turned = vec3(
      posed.x.mul(c).sub(posed.y.mul(sn)),
      posed.x.mul(sn).add(posed.y.mul(c)),
      posed.z,
    );
    // Parts not shown fold to one point and draw nothing.
    return origin.add(turned).mul(shown);
  })();

  const tone = tags.x;
  const dressed = vec3(1, 1, 1)
    .mul(is(tone, 0))
    .add(coat.xyz.mul(is(tone, 1)))
    .add(accent.xyz.mul(is(tone, 2)))
    .add(vec3(shade.x).mul(is(tone, 3)))
    .add(vec3(shade.y).mul(is(tone, 4)));
  const marked = shade.w;
  const vertexColor = attribute('color', 'vec3');
  // The marked person is painted in the neon and glows it, like a lit building.
  const color = mix(paint.nodes.color.mul(dressed), vec3(0.05, 0.4, 0.5), marked);
  material.colorNode = color;
  // A satin finish, as painted die-cast figures have.
  material.roughnessNode = float(0.5);
  material.metalnessNode = float(0.1);
  const own = paint.nodes.emissive.mul(dressed).add(vertexColor.mul(joint.z));
  const lit = cars === undefined ? own : carLit(own, color, cars);
  const levelColour = varying(
    mix(mix(LEVEL_TINT[0], LEVEL_TINT[1], is(level, 1)), LEVEL_TINT[2], is(level, 2)),
  );
  const shown = tint === undefined ? lit : mix(lit, levelColour.mul(0.6), tint);
  material.emissiveNode = shown.add(markGlow().mul(marked));
  return material;
}
