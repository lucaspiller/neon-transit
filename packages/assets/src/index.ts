export type { AssetBuild, LightArea, LightSpec, MaterialName } from './kit/build.ts';
export { AssetBuilder, edgeFrame, MATERIALS, place, triangleCount } from './kit/build.ts';
export type { Paint, Vec3, Vec4 } from './kit/mesh.ts';
export { MeshData } from './kit/mesh.ts';
export { bakeOcclusion, NO_DECK, OCC_RANGE, packOcclusion } from './kit/occlusion.ts';
export type { Polygon, Vec2 } from './kit/polygon.ts';
export * as polygon from './kit/polygon.ts';
export * as shapes from './kit/shapes.ts';
export type { BuildingInput } from './generators/building.ts';
export { backEdge } from './generators/building.ts';
export type { FocalSign, SignLot, SignPlan, SignRole, StreetCharacter } from './signage.ts';
export {
  FOCAL_SIGNS,
  planSigns,
  shopPlan,
  shopRoles,
  SIGN_ROLES,
  soloPlan,
  STREET_CHARACTERS,
  streetCharacters,
  vitality,
} from './signage.ts';
export { coolOf, neonOfQuarter } from './quarter-neon.ts';
export type { AdArt, AdPlan, AdSite, AdSpec } from './ads.ts';
export {
  AD_ARTS,
  AD_ART_DESIGNS,
  AD_PULL,
  AD_RADIUS,
  AD_SPACING,
  adKey,
  planAds,
  soloAd,
} from './ads.ts';
export { midrise } from './generators/midrise.ts';
export { tenement } from './generators/tenement.ts';
export { tower } from './generators/tower.ts';
export { house } from './generators/house.ts';
export { garden } from './generators/garden.ts';
export type { GardenInput } from './generators/garden.ts';
export { shed } from './generators/shed.ts';
export type {
  Rgb as DepotRgb,
  Triangles as ShedTriangles,
  ShedClock,
  ShedFit,
  ShedLook,
  ShedMesh,
  ShedParts,
  ShedPlace,
} from './generators/depot-shed.ts';
export {
  buildShed,
  clockMatrix,
  clockTurns,
  DOOR_IDLE,
  SHED_HEIGHT,
  SHED_LEVEL_FROM,
  SHED_LEVELS,
} from './generators/depot-shed.ts';
export type { YardInput } from './generators/depot-yard.ts';
export { buildYard } from './generators/depot-yard.ts';
export { airliner, AIRLINER_LENGTH, AIRLINER_SPAN } from './generators/airliner.ts';
export { terminal } from './generators/terminal.ts';
export type { FrontageFlight, FrontageInput, FrontageStyle } from './generators/frontage.ts';
export {
  forecourtPaving,
  forecourtTop,
  frontage,
  frontageFlight,
  FRONTAGE_STEP,
  FRONTAGE_STYLES,
  frontageLean,
  hasForecourt,
} from './generators/frontage.ts';
export { doorSteps, doorStepCount, doorStepsReach } from './generators/door-steps.ts';
export type { DoorStepsInput } from './generators/door-steps.ts';
export { bus, busHazards, busModel } from './generators/bus.ts';
export type { Doorway, VehicleModel } from './generators/doors.ts';
export { doorLeafMatrix, INTERIOR_RANGE } from './generators/doors.ts';
export { HAZARD_OFF } from './generators/hazards.ts';
export {
  tram,
  tramCar,
  tramCarModel,
  tramHazards,
  tramJoint,
  tramTailLamps,
} from './generators/tram.ts';
export type { TramEnd } from './generators/tram.ts';
export type { CarDetail, CarOptions, CarType } from './generators/car.ts';
export { car, CAR_DETAILS, CAR_TYPES, CarLamp, carPaints } from './generators/car.ts';
export { ambulance } from './generators/ambulance.ts';
export { kroner } from './generators/kroner.ts';
export { nordwerk } from './generators/nordwerk.ts';
export { sferaCubo } from './generators/sferaCubo.ts';
export { vektor } from './generators/vektor.ts';
export { vektorEstate } from './generators/vektorEstate.ts';
export { vektorVan } from './generators/vektorVan.ts';
export { kronerTaxi } from './generators/kronerTaxi.ts';
export { recovery } from './generators/recovery.ts';
export { refuse } from './generators/refuse.ts';
export { sfera } from './generators/sfera.ts';
export { busStop } from './generators/stop.ts';
export type { LampStyle } from './generators/lamp.ts';
export type {
  PlantedTree,
  TreeSetting,
  TreeSize,
  TreeSpec,
  TreeSpecies,
} from './generators/tree.ts';
export {
  pickTree,
  plantTrees,
  tree,
  TREE_LIMITS,
  TREE_REACH,
  TREE_SETTINGS,
  TREE_SPECIES,
  treeSize,
} from './generators/tree.ts';
export { LAMP_DETAIL_FROM, LAMP_DETAILS, LAMP_STYLES, streetLamp } from './generators/lamp.ts';
export type { AssetGenerator, CityCarType, GenerateOptions, VehicleDetail } from './registry.ts';
export {
  carModel,
  carModelPaints,
  detailsOf,
  findGenerator,
  GENERATORS,
  VEHICLE_DETAILS,
} from './registry.ts';
export type { AssetMaterial, MaterialNodes } from './materials.ts';
export {
  carPaint,
  carReflectionLevel,
  createMaterials,
  nightPaint,
  setCarBody,
  setFlatBody,
} from './materials.ts';
export { faceLight, SIGN_INTENSITY, SIGN_LIT_SHARE } from './components.ts';
export { toGeometry, toObject3D } from './object.ts';
export { Random } from './random.ts';
export { GLYPHS, glyphRects } from './brand-livery.ts';
export { boundsOf, hashBuild, sizeOf, summariseBuild } from './summary.ts';
export { HEX, light, scale, srgb, USE_HEX } from './palette.ts';
export type { Detail } from './kit/detail.ts';
export {
  atDetail,
  DETAIL_FROM,
  DETAILS,
  isReducedDetail,
  shows,
  showsGlow,
  showsLine,
  smallestShown,
  visibleUntil,
} from './kit/detail.ts';
export { flatNoise, flatNoise2, noiseTexture } from './flat-noise.ts';
export { litCheaplyAtNight, setNightLighting } from './night-lighting.ts';
