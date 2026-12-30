// The close-up vehicle's contact shadow: the city's (render-3d's vehicle-shadow.ts), one mesh
// under the viewer's vehicle, as its viewer has no shadow maps.
import type { AssetBuild } from '@neon-transit/assets';
import { vehicleShadowShape } from '@neon-transit/render-3d';
import { Mesh } from 'three/webgpu';

export function vehicleShadow(build: AssetBuild): Mesh {
  const shape = vehicleShadowShape(build, -0.015);
  const mesh = new Mesh(shape.geometry, shape.material);
  // Three space is asset (x, z, -y).
  mesh.rotation.x = -Math.PI / 2;
  mesh.userData['contactShadow'] = true;
  return mesh;
}
