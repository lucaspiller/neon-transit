import type { City } from '@neon-transit/core';
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  float,
  mix,
  normalWorld,
  positionWorld,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import type { SkyGlow } from './atmosphere.ts';
import { createLandscape } from './surroundings-field.ts';
import type { Landscape } from './surroundings-field.ts';
import { createVillages } from './surroundings-villages.ts';
import { createForest } from './surroundings-trees.ts';
import { BANDS, meshEdgeFix, ringMesh } from './surroundings-mesh.ts';
import type { TerrainChunk } from './terrain.ts';

/**
 * The country round the city: hills rising to mountains on the horizon, in rings of coarser
 * and coarser cells (surroundings-mesh.ts) over a land that starts at the city's own edge
 * (surroundings-field.ts). Where the city has a coast the sea goes on to the horizon.
 *
 * Drawn unlit, in its own light: by day a sun from one side, with aerial perspective that
 * takes the mountains blue-grey; by night near black, a silhouette against the horizon glow
 * (it takes less of the haze than the city does, so the glow stays behind it).
 */

/** The sun for relief: lower than the city's, so hills read from far off. Three space. */
const SUN = [-0.5, 1, -0.35] as const;
const NIGHT = [0.09, 0.105, 0.15] as const;
/** The share of the scene's haze the land takes, by night and by day (`hazed`). */
const HAZE_NIGHT = 0.4;
const HAZE_DAY = 1;
/** Far land turns blue-grey by day, from this far to this far, as a share. */
const FAR_BLUE = [0x6c, 0x82, 0xa4].map((c) => (c / 255) ** 2.2);

export interface Surroundings {
  readonly root: Group;
  readonly landscape: Landscape;
  /** Where the villages' lights stand. */
  readonly villages: readonly (readonly [number, number])[];
  setDay(on: boolean): void;
  dispose(): void;
  readonly stats: { readonly triangles: number; readonly draws: number; readonly trees: number };
}

/**
 * `chunks` are the city's coarsest terrain chunks (to meet their edge exactly); `sky` takes
 * the haze on the land's colour (without it the scene's own fog does).
 */
export function createSurroundings(
  city: Pick<City, 'size' | 'terrain' | 'seed'>,
  chunks: readonly TerrainChunk[],
  sky?: SkyGlow,
): Surroundings {
  const land = createLandscape(city);
  const fix = meshEdgeFix(city, chunks);
  const seed = city.seed & 0xffff;
  const size = city.size;

  const material = new MeshBasicNodeMaterial();
  material.side = DoubleSide;
  const day = uniform(0);
  const albedo = attribute('color', 'vec3');
  const sun = vec3(SUN[0], SUN[1], SUN[2]).normalize();
  const shade = float(0.5).add(float(0.75).mul(normalWorld.dot(sun).max(0)));
  const far = smoothstep(float(2500), float(9000), positionWorld.sub(cameraPosition).length()).mul(
    0.6,
  );
  const blue = vec3(FAR_BLUE[0] ?? 0, FAR_BLUE[1] ?? 0, FAR_BLUE[2] ?? 0);
  const lit = mix(
    albedo.mul(vec3(NIGHT[0], NIGHT[1], NIGHT[2])),
    mix(albedo, blue, far).mul(shade),
    day,
  );
  if (sky === undefined) {
    material.colorNode = lit;
  } else {
    material.fog = false;
    material.colorNode = sky.hazed(lit, mix(float(HAZE_NIGHT), float(HAZE_DAY), day));
  }

  const root = new Group();
  root.name = 'surroundings';
  const owned: { dispose(): void }[] = [material];
  let triangles = 0;
  let inner0 = 0;
  let inner1 = size;
  BANDS.forEach((band, k) => {
    const outer0 = -band.reach;
    const outer1 = size + band.reach;
    const ring = ringMesh(land, seed, fix, inner0, inner1, outer0, outer1, band.cell);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(ring.positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(ring.normals, 3));
    geometry.setAttribute('color', new BufferAttribute(ring.colors, 3));
    geometry.setIndex(new BufferAttribute(ring.index, 1));
    geometry.computeBoundingSphere();
    const mesh = new Mesh(geometry, material);
    mesh.name = `surroundings-${String(k)}`;
    root.add(mesh);
    owned.push(geometry);
    triangles += ring.index.length / 3;
    inner0 = outer0;
    inner1 = outer1;
  });
  const forest = createForest(land, seed, size, material);
  root.add(forest.root);
  owned.push(forest);
  const villages = createVillages(land, seed, size);
  root.add(villages.root);
  owned.push(villages);
  return {
    root,
    landscape: land,
    villages: villages.centres,
    setDay(on) {
      day.value = on ? 1 : 0;
      villages.setDay(on);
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
