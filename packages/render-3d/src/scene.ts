import type { AssetBuild, AssetMaterial, LampStyle, MaterialName } from '@neon-transit/assets';
import {
  createMaterials,
  HEX,
  light,
  MATERIALS,
  streetLamp,
  withLowDetail,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import { WATER_SURFACE } from '@neon-transit/core';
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
import type { Lamp, Pool } from './lamps.ts';
import { lampPools, lightPools, placeLamps } from './lamps.ts';
import type { PackedMesh } from './pack.ts';
import { buildLightMap } from './lightmap.ts';
import type { RoadPiece } from './roads.ts';
import { ROAD_CHUNK, roadNormals } from './roads.ts';
import { buildPartsInWorkers } from './parts.ts';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  groundMaterial,
  lightBuildings,
  roadMaterial,
  streetLight,
  waterMaterial,
} from './surfaces.ts';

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
  dispose(): void;
}

/** Road chunks drawn together, per side: see roads.ts's ROAD_CHUNK. */
const ROAD_BLOCK = 2;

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
export async function createCityScene(
  city: City,
  materials: Readonly<Record<MaterialName, AssetMaterial>>,
  carLight?: Node<'vec3'>,
): Promise<CityScene> {
  const started = performance.now();
  // The ground, buildings and roads take longest: other threads build them.
  const parts = await buildPartsInWorkers(city);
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
  const { terrain } = parts;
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
  waterMesh.position.set(city.size / 2, city.size / 2, WATER_SURFACE);
  add(waterMesh, 2);

  // Roads: one mesh per Road Lab coat per block of chunks. Built in small
  // chunks (quick), drawn in bigger blocks (fewer draws over the whole city).
  const roadMaterials = new Map<string, MeshStandardNodeMaterial>();
  const blocks = new Map<string, RoadPiece[]>();
  const side = Math.ceil(city.size / ROAD_CHUNK);
  for (const piece of parts.roads) {
    const i = Math.floor((piece.chunk % side) / ROAD_BLOCK);
    const j = Math.floor(Math.floor(piece.chunk / side) / ROAD_BLOCK);
    const key = `${piece.coat}-${String(i)}-${String(j)}`;
    const list = blocks.get(key);
    if (list === undefined) {
      blocks.set(key, [piece]);
    } else {
      list.push(piece);
    }
  }
  for (const [key, list] of blocks) {
    const coat = list[0]?.coat ?? 'pavement';
    const positions = new Float32Array(list.reduce((n, p) => n + p.positions.length, 0));
    const shades = new Float32Array(positions.length / 3);
    let at = 0;
    for (const piece of list) {
      positions.set(piece.positions, at * 3);
      shades.set(piece.shades, at);
      at += piece.shades.length;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('shade', new BufferAttribute(shades, 1));
    geometry.setAttribute('normal', new BufferAttribute(roadNormals(positions), 3));
    geometry.computeBoundingSphere();
    let material = roadMaterials.get(coat);
    if (material === undefined) {
      material = roadMaterial(lit, coat);
      roadMaterials.set(coat, material);
      owned.push(material);
    }
    const mesh = new Mesh(geometry, material);
    mesh.name = `road-${key}`;
    add(mesh, countTriangles(geometry));
  }

  // Buildings, one mesh per material per tile.
  const pools: Pool[] = [];
  const { buildings } = parts;
  for (const tile of parts.tiles) {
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
  }

  // Street lamps: one instanced mesh per style, colour and material. Their
  // own materials, so they stay solid when the buildings go see-through.
  const lampMaterials = createMaterials();
  lightBuildings(lampMaterials, lit);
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
      const mesh = new InstancedMesh(geometry, lampMaterials[name].material, list.length);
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
      for (const name of MATERIALS) {
        lampMaterials[name].material.dispose();
      }
      for (const item of owned) {
        item.dispose();
      }
      root.removeFromParent();
    },
  };
}
