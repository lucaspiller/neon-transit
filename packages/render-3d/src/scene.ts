import type { BuildOut } from './build-outs.ts';
import { BuildOutLayer } from './build-outs.ts';
import type { AssetBuild, AssetMaterial, MaterialName } from '@neon-transit/assets';
import { createMaterials, MATERIALS } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import { WATER_SURFACE } from '@neon-transit/core';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  PlaneGeometry,
  RGBAFormat,
} from 'three/webgpu';
import type { BuildingStats } from './buildings.ts';
import type { Pool } from './lamps.ts';
import { lampPools, lightPools, placeLamps } from './lamps.ts';
import type { PackedMesh } from './pack.ts';
import { addPools, groundLightMap, halfFloats } from './lightmap.ts';
import { RoadLayer } from './road-lod.ts';
import { buildPartsInWorkers } from './parts.ts';
import { BuildingLayer } from './building-layer.ts';
import { LodWorkers } from './lod.ts';
import { TILE_SIZE } from './buildings.ts';
import { LampLayer } from './lamp-layer.ts';
import { TerrainLayer } from './terrain-lod.ts';
import { lightBuildings, streetLight, waterMaterial } from './surfaces.ts';

/**
 * The whole city as a Three.js group: terrain, water, Road Lab's roads
 * (bridges and piers too), buildings merged by tile, instanced street lamps.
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
  /** Day: no lamp or car light on the ground and roads, daytime colours. */
  setDay(on: boolean): void;
  /** See-through buildings, to look at the roads behind them. */
  setSeeThrough(on: boolean): void;
  /** Picks each terrain chunk's, road block's, building tile's and lamp's level of detail for the camera at `eye`, city space (z up). */
  update(eye: readonly [number, number, number]): void;
  /** Every finer level the last update wanted is built (none building or waiting). */
  readonly settled: boolean;
  /** Finer levels a worker threw building: those units stay at a coarser level. */
  readonly detailFailures: number;
  /** Debug: paint each terrain chunk, road block, building tile and lamp its detail level's colour. */
  /** Wires the detail tint into the building materials: call after anything else that changes them. */
  paintDetail(materials: Readonly<Record<MaterialName, AssetMaterial>>): void;
  setDetailTint(on: boolean): void;
  /** The stops' build-outs: the pavement out over the parking strip, in the road coats' materials. */
  setBuildOuts(outs: readonly BuildOut[]): void;
  dispose(): void;
}

/** How much of a see-through building shows. */
const SEE_THROUGH = 0.18;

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
export async function createCityScene(
  city: City,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  carLight?: Node<'vec3'>,
): Promise<CityScene> {
  const started = performance.now();
  // The ground, buildings and roads take longest: other threads build them.
  const building = buildPartsInWorkers(city);
  // Meanwhile, what needs only the city: the lamps, and the light map's ground.
  const lamps = placeLamps(city);
  const lightMap = groundLightMap(city);
  const half = halfFloats(lightMap);
  const { parts, workers: built } = await building;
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
  // Each layer's finer levels, built on demand near the camera.
  // The threads that built the parts build the finer levels too.
  const workers = new LodWorkers(city, built);
  owned.push(workers);
  const terrain = new TerrainLayer(parts.terrain, lit, workers);
  root.add(terrain.root);
  owned.push(terrain);
  triangles += terrain.triangles;
  drawables += parts.terrain.length;

  const water = waterMaterial();
  owned.push(water);
  const waterSize = city.size + WATER_MARGIN * 2;
  const waterMesh = new Mesh(new PlaneGeometry(waterSize, waterSize), water);
  waterMesh.name = 'water';
  waterMesh.position.set(city.size / 2, city.size / 2, WATER_SURFACE);
  add(waterMesh, 2);

  // Roads, a level of detail per block of chunks.
  const roads = new RoadLayer(parts.roads, lit, workers);
  root.add(roads.root);
  owned.push(roads);
  triangles += roads.triangles;
  drawables += roads.drawables;

  // Stops' build-outs, over the roads: set by the game as stops change.
  const buildOuts = new BuildOutLayer(city, lit);
  root.add(buildOuts.root);
  owned.push(buildOuts);

  // Buildings, one mesh per material per tile, a level of detail per tile.
  const pools: Pool[] = [];
  const { buildings } = parts;
  // Paths and gardens in front of them: their own set, solid when the buildings are see-through.
  const frontMaterials = createMaterials();
  lightBuildings(frontMaterials, lit);
  const buildingLayer = new BuildingLayer(
    parts.tiles,
    Math.ceil(city.size / TILE_SIZE),
    materials,
    frontMaterials,
    geometryOf,
    workers,
  );
  root.add(buildingLayer.root);
  owned.push(buildingLayer);
  triangles += buildingLayer.triangles;
  drawables += buildingLayer.drawables;
  for (const tile of parts.tiles) {
    pools.push(...lightPools(tile.lights));
  }

  // Street lamps: each drawn at the level of detail for its distance.
  const lampLayer = new LampLayer(lamps, lit, (build, name) => {
    const packed = packMesh(build, name);
    return packed === undefined ? undefined : geometryOf(packed);
  });
  root.add(lampLayer.root);
  owned.push(lampLayer);
  triangles += lampLayer.triangles;
  drawables += lampLayer.draws;

  // Light pools, baked into the light map.
  pools.push(...lampPools(lamps));
  const lightStarted = performance.now();
  addPools(city, lightMap, pools, half);
  lightTexture.image = { data: half, width: lightMap.size, height: lightMap.size };
  lightTexture.needsUpdate = true;
  owned.push(lightTexture);
  const lightMapMs = Math.round(performance.now() - lightStarted);

  const stats: CitySceneStats = {
    buildings,
    tiles: parts.tiles.length,
    lamps: lamps.length,
    pools: pools.length,
    lightMapMs,
    triangles: Math.round(triangles),
    drawables,
    buildMs: Math.round(performance.now() - started),
  };
  const solid = new Map(
    MATERIALS.map((name) => {
      const { transparent, opacity, depthWrite } = materials[name].material;
      return [name, { transparent, opacity, depthWrite }];
    }),
  );
  return {
    root,
    stats,
    setDay(on) {
      lit.day.value = on ? 1 : 0;
    },
    update(eye) {
      terrain.update(eye);
      buildingLayer.update(eye);
      roads.update(eye);
      lampLayer.update(eye);
      workers.dispatch();
    },
    get settled() {
      return workers.settled;
    },
    get detailFailures() {
      return workers.failed;
    },
    paintDetail(materials) {
      buildingLayer.paintDetail(materials);
      // Frontages draw in their own set, so they stay solid when buildings don't.
      buildingLayer.paintDetail(frontMaterials);
    },
    setDetailTint(on) {
      terrain.detailTint = on;
      buildingLayer.detailTint = on;
      roads.detailTint = on;
      lampLayer.detailTint = on;
    },
    setBuildOuts(outs) {
      buildOuts.set(outs);
    },
    setSeeThrough(on) {
      for (const name of MATERIALS) {
        const { material } = materials[name];
        const own = solid.get(name);
        if (own === undefined) {
          continue;
        }
        material.transparent = on || own.transparent;
        material.opacity = on ? Math.min(own.opacity, SEE_THROUGH) : own.opacity;
        material.depthWrite = on ? false : own.depthWrite;
        material.needsUpdate = true;
      }
    },
    dispose() {
      for (const item of owned) {
        item.dispose();
      }
      root.removeFromParent();
    },
  };
}
