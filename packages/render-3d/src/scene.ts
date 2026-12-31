import type { BuildOut } from './build-outs.ts';
import { LAWN_MASK_SIZE, MEADOW_MAP_SIZE, lawnMask, meadowMap } from './lawn-mask.ts';
import { BuildOutLayer } from './build-outs.ts';
import type { AssetBuild, AssetMaterial, MaterialName } from '@neon-transit/assets';
import { createMaterials, MATERIALS } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import { heightAt, WATER_SURFACE } from '@neon-transit/core';
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  Group,
  HalfFloatType,
  LinearFilter,
  Mesh,
  PlaneGeometry,
  RedFormat,
  RGBAFormat,
  UnsignedByteType,
} from 'three/webgpu';
import type { BuildingStats } from './buildings.ts';
import type { Pool } from './lamps.ts';
import { lampPools, lightPools, placeLamps, signSources } from './lamps.ts';
import type { PackedMesh } from './pack.ts';
import { addPools, groundLightMap, halfFloats } from './lightmap.ts';
import { RoadLayer } from './road-lod.ts';
import { buildPartsInWorkers } from './parts.ts';
import { BuildingLayer } from './building-layer.ts';
import { LodWorkers } from './lod.ts';
import { TILE_SIZE } from './buildings.ts';
import { LampLayer } from './lamp-layer.ts';
import { CafeCrowd } from './street-life/sitters.ts';
import { TerrainLayer } from './terrain-lod.ts';
import type { SkyGlow } from './atmosphere.ts';
import { createSurroundings } from './surroundings.ts';
import { lightBuildings, streetLight, waterMaterial } from './surfaces.ts';
import type { MovingHighlights } from './wet.ts';
import { WetRoads } from './wet.ts';
import { lampSources, signReflections } from './reflect-sources.ts';
import { TrafficLightLayer } from './traffic-lights/layer.ts';
import type { RailTrack } from './rails.ts';
import { placeTrafficLights } from './traffic-lights/placement.ts';
import { signalColors, signalSources } from './traffic-lights/reflect.ts';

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
  /** Traffic light heads (lanes on overhead frames each have their own). */
  readonly trafficLights: number;
  readonly pools: number;
  readonly lightMapMs: number;
  /** Static lights the wet roads reflect (lamp heads and signs). */
  readonly reflectSources: number;
  readonly triangles: number;
  readonly drawables: number;
  readonly buildMs: number;
}

export interface CityScene {
  readonly root: Group;
  readonly stats: CitySceneStats;
  /** Day: no lamp or car light on the ground and roads, daytime colours. */
  setDay(on: boolean): void;
  /**
   * How wet the roads are, 0 dry to 1 soaked; undefined goes back to wet by
   * night and dry by day.
   */
  setWetness(wetness: number | undefined): void;
  /** Reflected highlights of signs, lamps and cars on wet roads. */
  setReflections(on: boolean): void;
  /** Sets the traffic lights to `seconds` into the simulation (its tick times SECONDS_PER_TICK). */
  setSignalTime(seconds: number): void;
  /** The laid tram track: its junctions get lights and its lanes tram heads. Cheap when unchanged. */
  setTrack(track: RailTrack | undefined): void;
  /** Just the cars' reflected lights. */
  setMovingHighlights(on: boolean): void;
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
  /** Lots a depot has cleared: their cafés' sitters go with the terrace. */
  setClearedLots(lots: readonly number[]): void;
  dispose(): void;
}

export interface CitySceneOptions {
  /** Signs light the pavement in front of them (baked with the lamps). On by default. */
  readonly signSpill?: boolean;
  /** The car list for moving reflections (CarLights' highlights), filled by the agent layer. */
  readonly highlights?: MovingHighlights;
  /** The sky's glow: the land round the city takes its haze from it. */
  readonly sky?: SkyGlow;
}

/** How much of a see-through building shows. */
const SEE_THROUGH = 0.18;

/** Extra water beyond the city edge, so the overview doesn't end in a cliff. */
const WATER_MARGIN = 12_000;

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
  options: CitySceneOptions = {},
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
  const wet = new WetRoads(options.highlights);
  const lawns = new DataTexture(
    lawnMask(city),
    LAWN_MASK_SIZE,
    LAWN_MASK_SIZE,
    RedFormat,
    UnsignedByteType,
  );
  lawns.magFilter = LinearFilter;
  lawns.minFilter = LinearFilter;
  lawns.needsUpdate = true;
  const meadows = new DataTexture(
    Uint16Array.from(meadowMap(city), (v) => DataUtils.toHalfFloat(v)),
    MEADOW_MAP_SIZE,
    MEADOW_MAP_SIZE,
    RGBAFormat,
    HalfFloatType,
  );
  meadows.magFilter = LinearFilter;
  meadows.minFilter = LinearFilter;
  meadows.needsUpdate = true;
  const lit = streetLight(lightTexture, city.size, carLight, wet, lawns, meadows);
  lightBuildings(materials, lit);
  const root = new Group();
  root.name = 'city';
  root.rotation.x = -Math.PI / 2;
  const owned: { dispose(): void }[] = [lawns, meadows];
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

  // The country round the city, to the horizon.
  const surroundings = createSurroundings(city, parts.terrain, options.sky);
  root.add(surroundings.root);
  owned.push(surroundings);
  triangles += surroundings.stats.triangles;
  drawables += surroundings.stats.draws;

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
  const tileLights = parts.tiles.flatMap((tile) => tile.lights);
  pools.push(...lightPools(tileLights, { signs: options.signSpill ?? true }));

  // Street lamps: each drawn at the level of detail for its distance.
  const lampLayer = new LampLayer(lamps, lit, (build, name) => {
    const packed = packMesh(build, name);
    return packed === undefined ? undefined : geometryOf(packed);
  });
  root.add(lampLayer.root);
  owned.push(lampLayer);
  triangles += lampLayer.triangles;
  drawables += lampLayer.draws;

  // Traffic lights, at the junctions Road Lab signals; their lenses follow the sim's clock.
  // Laid tram track signals more junctions and adds tram heads: setTrack builds them again.
  const signalsWith = (track?: RailTrack): TrafficLightLayer =>
    new TrafficLightLayer(placeTrafficLights(city, track), lit, (build, name) => {
      const packed = packMesh(build, name);
      return packed === undefined ? undefined : geometryOf(packed);
    });
  let signals = signalsWith();
  root.add(signals.root);
  owned.push({
    dispose: () => {
      signals.dispose();
    },
  });
  triangles += signals.triangles;
  drawables += signals.draws;

  // People sat at the café terraces: one draw, its levels picked in the shader.
  const sitters = new CafeCrowd(city, TILE_SIZE, frontMaterials, carLight);
  root.add(sitters.root);
  owned.push(sitters);
  triangles += sitters.stats.nearTriangles;
  drawables += sitters.stats.draws;

  // Light pools, baked into the light map.
  pools.push(...lampPools(lamps));
  const lightStarted = performance.now();
  addPools(city, lightMap, pools, half);
  lightTexture.image = { data: half, width: lightMap.size, height: lightMap.size };
  lightTexture.needsUpdate = true;
  owned.push(lightTexture);
  const lightMapMs = Math.round(performance.now() - lightStarted);
  // What the wet roads reflect: lamp heads and signs, binned by cell.
  const fixedSources = [
    ...lampSources(lamps),
    ...signReflections(signSources(tileLights), (x, y) => heightAt(city, x, y)),
  ];
  // The lenses go last, so their colours are one run the wet roads rewrite on a change of lights.
  let lensColors = new Float32Array(0);
  const setSources = (): void => {
    lensColors = new Float32Array(signals.lights.heads.length * 3);
    wet.setSources([...fixedSources, ...signalSources(signals.lights)], city.size);
  };
  setSources();
  let signalSeconds = 0;
  let signalEye: readonly [number, number, number] | undefined;
  let trackKey = '';
  const setSignalTime = (seconds: number): void => {
    signalSeconds = seconds;
    const shown = signals.setTime(seconds);
    if (shown !== undefined && signalColors(signals.lights, shown, lensColors)) {
      wet.recolor(fixedSources.length, lensColors);
    }
  };
  setSignalTime(0);
  owned.push(wet);

  const stats: CitySceneStats = {
    buildings,
    tiles: parts.tiles.length,
    lamps: lamps.length,
    trafficLights: signals.lights.heads.length,
    pools: pools.length,
    lightMapMs,
    reflectSources: wet.sources,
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
  let wetness: number | undefined;
  const applyWet = (): void => {
    const day = lit.day.value > 0;
    wet.wetness.value = wetness ?? (day ? 0 : 1);
    wet.night.value = day ? 0 : 1;
  };
  return {
    root,
    stats,
    setDay(on) {
      lit.day.value = on ? 1 : 0;
      surroundings.setDay(on);
      applyWet();
    },
    setWetness(w) {
      wetness = w === undefined ? undefined : Math.min(1, Math.max(0, w));
      applyWet();
    },
    setReflections(on) {
      wet.reflect.value = on ? 1 : 0;
    },
    setSignalTime,
    setTrack(track) {
      const laid = track !== undefined && track.lanes.length > 0 ? track : undefined;
      const key = laid === undefined ? '' : JSON.stringify([laid.lanes, laid.links]);
      if (key === trackKey) {
        return;
      }
      trackKey = key;
      signals.root.removeFromParent();
      signals.dispose();
      signals = signalsWith(laid);
      root.add(signals.root);
      setSources();
      Object.assign(stats, { trafficLights: signals.lights.heads.length });
      setSignalTime(signalSeconds);
      if (signalEye !== undefined) {
        signals.update(signalEye);
      }
    },
    setMovingHighlights(on) {
      wet.moving.on.value = on ? 1 : 0;
    },
    update(eye) {
      terrain.update(eye);
      buildingLayer.update(eye);
      roads.update(eye);
      lampLayer.update(eye);
      signalEye = [eye[0], eye[1], eye[2]];
      signals.update(eye);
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
    setClearedLots(lots) {
      sitters.setCleared(lots);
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
