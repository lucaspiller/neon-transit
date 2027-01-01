import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MeshData, toGeometry } from '@neon-transit/assets';
import type { BufferGeometry, Material, MeshStandardNodeMaterial } from 'three/webgpu';
import { BufferAttribute } from 'three/webgpu';
import { mergedMaterial } from './building-merge.ts';

/**
 * The parts of a car drawn in one mesh where it has no finish: twelve models
 * at five levels drew five meshes each, the street view's biggest share of
 * draws. Glow stays apart (its own material, and the lamps are drawn for the
 * first cars only); the finished levels keep a mesh a part, as the finish
 * swaps each part's material.
 */
const SHARED: readonly MaterialName[] = ['paint', 'metal', 'glass', 'rubber'];

/** The material for SHARED, `paint` the car paint (see carPaint). */
export function carMerged(
  paint: MeshStandardNodeMaterial,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
): MeshStandardNodeMaterial {
  return mergedMaterial(
    SHARED.map((name) => (name === 'paint' ? { material: paint } : materials[name])),
  );
}

/**
 * A car's parts to draw, as geometry: SHARED as one, 'merged', with each
 * vertex's `surface`, when `merge`.
 */
export function carParts(
  parts: ReadonlyMap<MaterialName, MeshData>,
  merge: boolean,
): [MaterialName | 'merged', BufferGeometry][] {
  const all = [...parts].filter(([, mesh]) => mesh.vertexCount > 0);
  const shared = all.filter(([name]) => SHARED.includes(name));
  const apart = !merge || shared.length < 2 ? all : all.filter(([name]) => !SHARED.includes(name));
  const out: [MaterialName | 'merged', BufferGeometry][] = apart.map(([name, mesh]) => [
    name,
    toGeometry(mesh),
  ]);
  if (apart === all) {
    return out;
  }
  const mesh = new MeshData();
  const surface: number[] = [];
  for (const [name, part] of shared) {
    for (const key of ['positions', 'normals', 'uvs', 'colors', 'facade', 'windows'] as const) {
      mesh[key].push(...part[key]);
    }
    surface.push(...new Array<number>(part.vertexCount).fill(SHARED.indexOf(name)));
  }
  const geometry = toGeometry(mesh);
  geometry.setAttribute('surface', new BufferAttribute(new Float32Array(surface), 1));
  out.push(['merged', geometry]);
  return out;
}

/** The material for a part from carParts: `own` for those the cars make themselves. */
export function partMaterial(
  name: MaterialName | 'merged',
  own: { readonly glow: Material; readonly paint: Material; readonly merged: Material },
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
): Material {
  return name === 'merged' || name === 'glow' || name === 'paint'
    ? own[name]
    : materials[name].material;
}
