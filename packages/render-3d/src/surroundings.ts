import type { City } from '@neon-transit/core';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
} from 'three/webgpu';
import { attribute, float, mix, positionWorld, smoothstep, uniform } from 'three/tsl';
import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { litCheaplyAtNight } from '@neon-transit/assets';
import { grassSurface } from './grass-look.ts';
import { earthSurface } from './surfaces.ts';
import { createLandscape } from './surroundings-field.ts';
import type { Landscape } from './surroundings-field.ts';
import { createVillages } from './surroundings-villages.ts';
import { createForest } from './surroundings-trees.ts';
import { BANDS, borderFix, ringMesh } from './surroundings-mesh.ts';
import { RIM_FADE, RIM_MEADOW } from './surfaces.ts';
import { drawnEdge, drawnGround } from './terrain.ts';

/**
 * The country round the city: hills rising to mountains on the horizon, in rings of coarser
 * and coarser cells (surroundings-mesh.ts) over a land that starts at the city's own edge
 * (surroundings-field.ts). Where the city has a coast the sea goes on to the horizon.
 *
 * Lit as the city is: the ground goes through the same grass shading as the city's lawns
 * (grass-look.ts; by day flat with a sun from one side, by night the scene's moon and fill), the
 * shelf under shallow water is the city's own earth, the trees are the shared library's in the
 * city's own materials, and the scene's fog takes all of it by distance from the camera.
 */

export interface Surroundings {
  readonly root: Group;
  readonly landscape: Landscape;
  /** Where the villages' lights stand. */
  readonly villages: readonly (readonly [number, number])[];
  /** 0 night to 1 day: the grass blends, the villages' lights show below 0.3, with the lamps. */
  setDaylight(amount: number): void;
  dispose(): void;
  readonly stats: { readonly triangles: number; readonly draws: number; readonly trees: number };
}

/**
 * The first ring starts from the city terrain mesh's own border vertices (`drawnEdge`) so the two
 * meet exactly; `materials` are the city's, for its trees.
 */
export function createSurroundings(
  city: City,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
): Surroundings {
  const land = createLandscape(city);
  const border = drawnEdge(city);
  const ground = drawnGround(city);
  const fix = borderFix(land, border);
  const seed = city.seed & 0xffff;
  const size = city.size;

  const material = litCheaplyAtNight(new MeshStandardNodeMaterial());
  material.side = DoubleSide;
  const day = uniform(0);
  const grass = grassSurface(attribute('color', 'vec3'), day);
  // Under shallow water the ground is the city's earth, but along the border it is meadow, as the
  // city's ground is there (surfaces.ts: RIM_MEADOW, RIM_FADE).
  const out = positionWorld.x
    .negate()
    .max(positionWorld.x.sub(city.size))
    .max(positionWorld.z)
    .max(positionWorld.z.negate().sub(city.size));
  const bed = smoothstep(float(0.5), float(-0.5), positionWorld.y).mul(
    smoothstep(float(RIM_MEADOW), float(RIM_FADE), out),
  );
  const earth = earthSurface(day);
  material.colorNode = mix(grass.color, earth.color, bed);
  material.emissiveNode = grass.emissive.mul(float(1).sub(bed));
  material.roughnessNode = float(1);
  material.metalnessNode = float(0);

  const root = new Group();
  root.name = 'surroundings';
  const owned: { dispose(): void }[] = [material];
  let triangles = 0;
  let inner0 = 0;
  let inner1 = size;
  BANDS.forEach((band, k) => {
    const outer0 = -band.reach;
    const outer1 = size + band.reach;
    const ring = ringMesh(
      land,
      seed,
      fix,
      border,
      ground,
      inner0,
      inner1,
      outer0,
      outer1,
      band.cell,
    );
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(ring.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(ring.normals, 3));
    geometry.setAttribute('color', new BufferAttribute(ring.colors, 3));
    geometry.setIndex(new BufferAttribute(ring.index, 1));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, material);
    mesh.name = `surroundings-${String(k)}`;
    mesh.receiveShadow = true;
    root.add(mesh);
    owned.push(geometry);
    triangles += ring.index.length / 3;
    inner0 = outer0;
    inner1 = outer1;
  });
  const forest = createForest(land, seed, size, materials.roof.material);
  root.add(forest.root);
  owned.push(forest);
  const villages = createVillages(land, seed, size);
  root.add(villages.root);
  owned.push(villages);
  return {
    root,
    landscape: land,
    villages: villages.centres,
    setDaylight(amount) {
      day.value = amount;
      villages.setDay(amount >= 0.3);
    },
    dispose() {
      for (const o of owned) {
        o.dispose();
      }
    },
    stats: {
      triangles: Math.round(triangles) + forest.stats.triangles + villages.stats.triangles,
      draws: BANDS.length + forest.stats.draws + villages.stats.draws,
      trees: forest.stats.trees,
    },
  };
}
