import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  PointLight,
  SpotLight,
} from 'three/webgpu';
import type { AssetBuild, MaterialName } from './kit/build.ts';
import type { MeshData } from './kit/mesh.ts';
import type { AssetMaterial } from './materials.ts';

export function toGeometry(mesh: MeshData): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(mesh.normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(mesh.uvs, 2));
  geometry.setAttribute('color', new Float32BufferAttribute(mesh.colors, 3));
  geometry.setAttribute('facade', new Float32BufferAttribute(mesh.facade, 4));
  geometry.setAttribute('windows', new Float32BufferAttribute(mesh.windows, 4));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * A Three.js group for a build: one mesh per material, turned from the
 * assets' z-up space into Three's y-up (x stays east, north becomes -z).
 * With `lights`, the build's lights come along as point lights.
 */
export function toObject3D(
  build: AssetBuild,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  options: { lights?: boolean } = {},
): Group {
  const group = new Group();
  group.rotation.x = -Math.PI / 2;
  for (const [name, mesh] of build.parts) {
    if (mesh.vertexCount === 0) {
      continue;
    }
    const object = new Mesh(toGeometry(mesh), materials[name].material);
    object.name = name;
    group.add(object);
  }
  if (options.lights === true) {
    for (const spec of build.lights) {
      const [x, y, z] = spec.position;
      if (spec.area === undefined) {
        const light = new PointLight(0xffffff, spec.intensity, spec.range, 2);
        light.color.setRGB(spec.color[0], spec.color[1], spec.color[2]);
        light.position.set(x, y, z);
        group.add(light);
        continue;
      }
      // A lit face: a wide spot from its centre, so nothing behind it is lit.
      const [nx, ny, nz] = spec.area.normal;
      const light = new SpotLight(0xffffff, spec.intensity, spec.range, Math.PI * 0.45, 0.6, 2);
      light.color.setRGB(spec.color[0], spec.color[1], spec.color[2]);
      light.position.set(x + nx * 0.05, y + ny * 0.05, z + nz * 0.05);
      light.target.position.set(x + nx, y + ny, z + nz);
      group.add(light, light.target);
    }
  }
  return group;
}
