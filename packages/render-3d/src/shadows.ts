import type { InstancedBufferAttribute } from 'three/webgpu';
import { blobKeep } from './sun-shadow.ts';
import { InstancedMesh, MeshBasicNodeMaterial, PlaneGeometry } from 'three/webgpu';
import { abs, float, length, max, min, smoothstep, uv, vec2, vec3 } from 'three/tsl';

/**
 * By day, a soft dark blob under every car, walker, bus and tram car: no
 * shadow map, one flat quad each, drawn with the owner's own matrices.
 */

/** What a blob keeps of its darkness where the sun's own shadow shows: a small contact patch. */
const SUN_KEEP = 0.55;
/** Darkness out to the body's edge, 0 to 1. */
const SHADOW_DARKNESS = 0.55;
/** Metres above a vehicle's base: drawn level, a vehicle on a slope mustn't bury its own. */
export const VEHICLE_SHADOW_LIFT = 0.15;

/** A blob's quad and its material, made for one size of body. */
export interface Blob {
  readonly geometry: PlaneGeometry;
  readonly material: MeshBasicNodeMaterial;
}

/**
 * A blob for a body `long` by `wide` metres: dark out to the body's edge, then
 * fading to nothing `spread` metres past it, with rounded corners. Measured
 * in metres, so a bus's fades as quickly as a car's.
 */
export function blob(long: number, wide: number, spread: number, lift: number): Blob {
  const size = vec2(long + 2 * spread, wide + 2 * spread);
  const round = Math.min(wide / 2, spread);
  const half = vec2(long / 2 - round, wide / 2 - round);
  // Signed distance from the body's rounded outline, metres: negative inside.
  const p = abs(uv().sub(0.5).mul(size));
  const q = p.sub(half);
  const outside = length(max(q, 0))
    .add(min(max(q.x, q.y), 0))
    .sub(round);
  const material = new MeshBasicNodeMaterial();
  material.colorNode = vec3(0, 0, 0);
  material.opacityNode = float(1)
    .sub(smoothstep(-0.2 * spread, spread, outside))
    .mul(SHADOW_DARKNESS)
    .mul(blobKeep(SUN_KEEP));
  material.transparent = true;
  material.depthWrite = false;
  // Pulled nearer than a line's route band (which pulls itself over the road)
  // so it darkens the band too.
  material.polygonOffset = true;
  material.polygonOffsetFactor = -4;
  material.polygonOffsetUnits = -8;
  const geometry = new PlaneGeometry(long + 2 * spread, wide + 2 * spread).translate(0, 0, lift);
  return { geometry, material };
}

/** Shadows sharing `matrices`: draw as many as the owner's meshes. Hidden until the owner shows them. */
export function shadowMesh(
  shape: Blob,
  matrices: InstancedBufferAttribute | undefined,
  capacity: number,
): InstancedMesh {
  const mesh = new InstancedMesh(shape.geometry, shape.material, capacity);
  if (matrices !== undefined) {
    mesh.instanceMatrix = matrices;
  }
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.visible = false;
  // After the road's see-through coats, which would paint over it.
  mesh.renderOrder = 1;
  return mesh;
}
