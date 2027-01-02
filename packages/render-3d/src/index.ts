export type { BuildingStats, BuildingTile } from './buildings.ts';
export { buildTiles, TILE_SIZE } from './buildings.ts';
export type { Archetype, FittedLot } from './fit.ts';
export { ARCHETYPES, buildLot, chooseArchetype, fitLot, lotSeed } from './fit.ts';
export type { Lamp, Pool } from './lamps.ts';
export { lampPools, placeLamps } from './lamps.ts';
export type { CityScene, CitySceneOptions, CitySceneStats } from './scene.ts';
export { createCityScene } from './scene.ts';
export { sameLand } from './city-change.ts';
export { startSceneWorkers } from './parts.ts';
export type { BuildOut } from './build-outs.ts';
export { buildOutMeshes } from './build-outs.ts';
export { addSkyGlow } from './atmosphere.ts';
export type { SkyGlow } from './atmosphere.ts';
export type { AgentFrame, AgentStats } from './agents.ts';
export { AgentKind, AgentLayer } from './agents.ts';
export { groundTop, rayToGround } from './pick.ts';
export { buildRoads, roadSurface, ROAD_CHUNK } from './roads.ts';
export type { RoadPiece } from './roads.ts';
export { halfWidth, STREET_LIFT, surfaceAt } from './streets.ts';
export { FakeTraffic } from './fake-traffic.ts';
export type { CityOverlayName, OverlayNodes, OverlayState } from './overlay.ts';
export { CITY_OVERLAYS, CityOverlay, tintBuildings } from './overlay.ts';
export type {
  DepotGhost,
  StopGhost,
  TrackGhost,
  TransitDraft,
  TransitFrame,
  TransitRoute,
  TransitSelection,
} from './transit.ts';
export { TransitLayer } from './transit.ts';
export { HiddenLots, MAX_HIDDEN_LOTS } from './hidden-lots.ts';
export type { PersonMarkState } from './person-marks.ts';
export { buildingMiddle, lotMiddle, PersonMarks } from './person-marks.ts';
export type { Footprint } from './marker.ts';
export { CarLights, CAR_LIGHT_SIZE } from './carlight.ts';
export { tyreContacts, vehicleShadowShape } from './vehicle-shadow.ts';
export { lightVehicles } from './surfaces.ts';
export { MovingHighlights, WetRoads } from './wet.ts';
export type { ElevatedLine, ElevatedOptions, ElevatedStats } from './elevated.ts';
export { createElevatedLine } from './elevated.ts';
export type { Approach, Plaza } from './elevated-plazas.ts';
export { createSkyline } from './skyline.ts';
export type { Skyline } from './skyline.ts';
export { Centreline, trainAt } from './elevated-path.ts';
export type { Timetable, TrainState } from './elevated-path.ts';
export { Crowd } from './crowd.ts';
export type { PersonType } from './person-tags.ts';
export { PERSON_TYPES } from './person-tags.ts';
export { sceneMemory } from './scene-memory.ts';
export type { SceneMemoryRow } from './scene-memory.ts';
export {
  daylightAtHour,
  hourOfDaylight,
  sunAt,
  sunColor,
  sunIntensity,
  sunStrength,
  NOON_ELEVATION,
} from './sun.ts';
export { SunShadow, setShadowTaps } from './sun-shadow.ts';
export { setAo } from './occlusion-look.ts';
export type { CasterKind, ShadowMode } from './perf-knobs.ts';
export {
  CASTER_KINDS,
  PCF_TAPS,
  SHADOW_MAPS,
  SHADOW_MODES,
  knobs,
  setCaster,
} from './perf-knobs.ts';
export { debugWeather } from './weather.ts';
export type { Weather } from './weather.ts';
export { warmEdit } from './edit-warm.ts';
