import type { AssetBuild, AssetMaterial, LampStyle, MaterialName } from '@neon-transit/assets';
import { HEX, light, streetLamp, withLowDetail } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import { SEA_LEVEL } from '@neon-transit/core';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  Group,
  HalfFloatType,
  InstancedMesh,
  LinearFilter,
  Matrix4,
  Mesh,
  PlaneGeometry,
  Quaternion,
  RGBAFormat,
  Vector3,
} from 'three/webgpu';
import type { BuildingStats } from './buildings.ts';
import { buildTiles } from './buildings.ts';
import type { Lamp, Pool } from './lamps.ts';
import { lampPools, lightPools, placeLamps } from './lamps.ts';
import type { PackedMesh } from './pack.ts';
import { buildLightMap } from './lightmap.ts';
import { buildBridges, buildStreets } from './streets.ts';
import {
  groundMaterial,
  lightBuildings,
  streetLight,
  streetMaterial,
  waterMaterial,
} from './surfaces.ts';
import { buildTerrain } from './terrain.ts';

/**
 * The whole city as a Three.js group: terrain, water, streets, bridges,
 * buildings merged by tile, instanced street lamps.
 * Lamp light is baked into a light map the ground, streets and walls read.
 * Built in city space (z up) under one group turned into Three's y-up, the
 * same turn toObject3D does: x stays east, north becomes -z.
 */

export interface CitySceneStats {
  readonly buildings: BuildingStats;
  readonly tiles: number;
  readonly lamps: number;
  readonly pools: number;
  readonly lightMapMs: number;
  readonly triangles: number;
  readonly drawables: number;
  readonly buildMs: number;
}

export interface CityScene {
  readonly root: Group;
  readonly stats: CitySceneStats;
  dispose(): void;
}

/** Extra water beyond the city edge, so the overview doesn't end in a cliff. */
const WATER_MARGIN = 4000;

function geometryOf(packed: PackedMesh): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(packed.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(packed.normals, 3));
  geometry.setAttribute('uv', new BufferAttribute(packed.uvs, 2));
  geometry.setAttribute('color', new BufferAttribute(packed.colors, 3));
  // Every mesh in the city's materials has one, since the overlay reads it.
  const vertices = packed.positions.length / 3;
  geometry.setAttribute('lot', new BufferAttribute(packed.lots ?? new Float32Array(vertices), 1));
  if (packed.facade !== undefined && packed.windows !== undefined) {
    geometry.setAttribute('facade', new BufferAttribute(packed.facade, 4));
    geometry.setAttribute('windows', new BufferAttribute(packed.windows, 4));
  }
  geometry.computeBoundingSphere();
  return geometry;
}

/** Plain triangles in one colour, for the bridge stonework. */
function solidGeometry(
  positions: Float32Array,
  normals: Float32Array,
  color: number,
): BufferGeometry {
  const n = positions.length / 3;
  const colors = new Float32Array(n * 3);
  const [r, g, b] = light(color, 1);
  for (let i = 0; i < n; i++) {
    colors.set([r, g, b], i * 3);
  }
  return geometryOf({ positions, normals, uvs: new Float32Array(n * 2), colors });
}

function countTriangles(geometry: BufferGeometry, instances = 1): number {
  const index = geometry.getIndex();
  const vertices = index === null ? geometry.getAttribute('position').count : index.count;
  return (vertices / 3) * instances;
}

/** A lamp of one style and colour, its glass recoloured so one model serves every seed. */
function lampModel(style: LampStyle, sodium: boolean): AssetBuild {
  const build = withLowDetail(() => streetLamp(style === 'lantern' ? 3 : 7, style));
  const glow = build.parts.get('glow');
  if (glow !== undefined) {
    const target = light(sodium ? HEX.sodium : HEX.led, 1);
    const colors = glow.colors;
    for (let i = 0; i < colors.length; i += 3) {
      // Capped: a city has thousands, and full-strength heads turn the overview to glitter.
      const k = Math.min(
        sodium ? 2.2 : 1.5,
        Math.max(colors[i] ?? 0, colors[i + 1] ?? 0, colors[i + 2] ?? 0),
      );
      colors[i] = target[0] * k;
      colors[i + 1] = target[1] * k;
      colors[i + 2] = target[2] * k;
    }
  }
  return build;
}

function packMesh(build: AssetBuild, material: MaterialName): PackedMesh | undefined {
  const mesh = build.parts.get(material);
  if (mesh === undefined || mesh.vertexCount === 0) {
    return undefined;
  }
  return {
    positions: new Float32Array(mesh.positions),
    normals: new Float32Array(mesh.normals),
    uvs: new Float32Array(mesh.uvs),
    colors: new Float32Array(mesh.colors),
    facade: new Float32Array(mesh.facade),
    windows: new Float32Array(mesh.windows),
  };
}

/**
 * Builds the scene. The materials are changed to read the city's light map,
 * so pass a set made for this city with createMaterials(). `carLight` is
 * CarLights' node, for headlights on the road and walls.
 */
export function createCityScene(
  city: City,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  carLight?: Node<'vec3'>,
): CityScene {
  const started = performance.now();
  // Filled in once the lamps and buildings are placed; materials read it from the start.
  const lightTexture = new DataTexture(null, 1, 1, RGBAFormat, HalfFloatType);
  lightTexture.magFilter = LinearFilter;
  lightTexture.minFilter = LinearFilter;
  const lit = streetLight(lightTexture, city.size, carLight);
  lightBuildings(materials, lit);
  const root = new Group();
  root.name = 'city';
  root.rotation.x = -Math.PI / 2;
  const owned: { dispose(): void }[] = [];
  let triangles = 0;
  let drawables = 0;
  const add = (object: Mesh, tris: number): void => {
    root.add(object);
    owned.push(object.geometry);
    triangles += tris;
    drawables++;
  };

  // Ground and water.
  const terrain = buildTerrain(city);
  const terrainGeometry = new BufferGeometry();
  terrainGeometry.setAttribute('position', new BufferAttribute(terrain.positions, 3));
  terrainGeometry.setAttribute('normal', new BufferAttribute(terrain.normals, 3));
  terrainGeometry.setAttribute('uv', new BufferAttribute(terrain.uvs, 2));
  terrainGeometry.setIndex(new BufferAttribute(terrain.index, 1));
  terrainGeometry.computeBoundingSphere();
  const ground = groundMaterial(lit);
  owned.push(ground);
  const terrainMesh = new Mesh(terrainGeometry, ground);
  terrainMesh.name = 'terrain';
  add(terrainMesh, countTriangles(terrainGeometry));

  const water = waterMaterial();
  owned.push(water);
  const waterSize = city.size + WATER_MARGIN * 2;
  const waterMesh = new Mesh(new PlaneGeometry(waterSize, waterSize), water);
  waterMesh.name = 'water';
  waterMesh.position.set(city.size / 2, city.size / 2, SEA_LEVEL - 0.15);
  add(waterMesh, 2);

  // Streets and bridges.
  const streets = buildStreets(city);
  const streetGeometry = new BufferGeometry();
  streetGeometry.setAttribute('position', new BufferAttribute(streets.positions, 3));
  streetGeometry.setAttribute('uv', new BufferAttribute(streets.uvs, 2));
  streetGeometry.setAttribute('street', new BufferAttribute(streets.street, 3));
  streetGeometry.setIndex(new BufferAttribute(streets.index, 1));
  streetGeometry.computeVertexNormals();
  streetGeometry.computeBoundingSphere();
  const road = streetMaterial(lit);
  owned.push(road);
  const streetMesh = new Mesh(streetGeometry, road);
  streetMesh.name = 'streets';
  add(streetMesh, countTriangles(streetGeometry));

  const bridges = buildBridges(city);
  if (bridges.positions.length > 0) {
    const geometry = solidGeometry(bridges.positions, bridges.normals, 0x2a2826);
    const mesh = new Mesh(geometry, materials.stone.material);
    mesh.name = 'bridges';
    add(mesh, countTriangles(geometry));
    const n = bridges.glow.length / 3;
    const glowGeometry = solidGeometry(bridges.glow, new Float32Array(n * 3).fill(0), 0xffffff);
    const colors = glowGeometry.getAttribute('color');
    const [r, g, b] = light(HEX.led, 2.5);
    for (let i = 0; i < n; i++) {
      colors.setXYZ(i, r, g, b);
    }
    const glowMesh = new Mesh(glowGeometry, materials.glow.material);
    glowMesh.name = 'bridge-lights';
    add(glowMesh, countTriangles(glowGeometry));
  }

  // Buildings, one mesh per material per tile.
  const pools: Pool[] = [];
  let tiles = 0;
  const buildings = buildTiles(city, (tile) => {
    tiles++;
    const group = new Group();
    group.name = `tile-${String(tile.ix)}-${String(tile.iy)}`;
    for (const [name, packed] of tile.meshes) {
      const geometry = geometryOf(packed);
      const mesh = new Mesh(geometry, materials[name].material);
      mesh.name = name;
      group.add(mesh);
      owned.push(geometry);
      triangles += packed.positions.length / 9;
      drawables++;
    }
    root.add(group);
    pools.push(...lightPools(tile.lights));
  });

  // Street lamps: one instanced mesh per style, colour and material.
  const lamps = placeLamps(city);
  const groups = new Map<string, Lamp[]>();
  for (const lamp of lamps) {
    const key = `${lamp.style}:${lamp.sodium ? 'sodium' : 'led'}`;
    let list = groups.get(key);
    if (list === undefined) {
      list = [];
      groups.set(key, list);
    }
    list.push(lamp);
  }
  const matrix = new Matrix4();
  const turn = new Quaternion();
  const zAxis = new Vector3(0, 0, 1);
  const one = new Vector3(1, 1, 1);
  const at = new Vector3();
  for (const [key, list] of groups) {
    const first = list[0];
    if (first === undefined) {
      continue;
    }
    const model = lampModel(first.style, first.sodium);
    for (const name of model.parts.keys()) {
      const packed = packMesh(model, name);
      if (packed === undefined) {
        continue;
      }
      const geometry = geometryOf(packed);
      const mesh = new InstancedMesh(geometry, materials[name].material, list.length);
      mesh.name = `lamp-${key}-${name}`;
      list.forEach((lamp, i) => {
        turn.setFromAxisAngle(zAxis, lamp.rotation);
        matrix.compose(at.set(lamp.x, lamp.y, lamp.z), turn, one);
        mesh.setMatrixAt(i, matrix);
      });
      mesh.computeBoundingSphere();
      add(mesh, countTriangles(geometry, list.length));
    }
  }

  // Light pools, baked into the light map.
  pools.push(...lampPools(lamps));
  const lightStarted = performance.now();
  const map = buildLightMap(city, pools);
  const half = new Uint16Array(map.data.length);
  for (let i = 0; i < half.length; i++) {
    half[i] = DataUtils.toHalfFloat(map.data[i] ?? 0);
  }
  lightTexture.image = { data: half, width: map.size, height: map.size };
  lightTexture.needsUpdate = true;
  owned.push(lightTexture);
  const lightMapMs = Math.round(performance.now() - lightStarted);

  const stats: CitySceneStats = {
    buildings,
    tiles,
    lamps: lamps.length,
    pools: pools.length,
    lightMapMs,
    triangles: Math.round(triangles),
    drawables,
    buildMs: Math.round(performance.now() - started),
  };
  return {
    root,
    stats,
    dispose() {
      for (const item of owned) {
        item.dispose();
      }
      root.removeFromParent();
    },
  };
}
