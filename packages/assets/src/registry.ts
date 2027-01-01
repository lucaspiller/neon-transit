import type { AssetBuild, MaterialName } from './kit/build.ts';
import { place } from './kit/build.ts';
import type { Vec3 } from './kit/mesh.ts';
import { MeshData } from './kit/mesh.ts';
import { atDetail, DETAIL_FROM, DETAILS } from './kit/detail.ts';
import { fittedGenerator } from './generators/building.ts';
import { airliner } from './generators/airliner.ts';
import { bus } from './generators/bus.ts';
import { frontage, FRONTAGE_STYLES, sampleFrontage } from './generators/frontage.ts';
import type { CarDetail, CarType } from './generators/car.ts';
import { car, CAR_DETAILS, CAR_TYPES, carPaints } from './generators/car.ts';
import { ambulance } from './generators/ambulance.ts';
import { kroner, kronerPaints } from './generators/kroner.ts';
import { kronerTaxi, kronerTaxiPaints } from './generators/kronerTaxi.ts';
import { nordwerk, nordwerkPaints } from './generators/nordwerk.ts';
import { vektorEstate, vektorEstatePaints } from './generators/vektorEstate.ts';
import { vektor, vektorPaints } from './generators/vektor.ts';
import { sferaCubo, sferaCuboPaints } from './generators/sferaCubo.ts';
import { vektorVan, vektorVanPaints } from './generators/vektorVan.ts';
import { recovery } from './generators/recovery.ts';
import { refuse } from './generators/refuse.ts';
import { policeCar } from './generators/policeCar.ts';
import { cementMixer } from './generators/cementMixer.ts';
import { reeferTruck } from './generators/reeferTruck.ts';
import { articulatedLorry } from './generators/articulatedLorry.ts';
import { utilityVan } from './generators/utilityVan.ts';
import { parcelVan } from './generators/parcelVan.ts';
import { fireEngine } from './generators/fireEngine.ts';
import { truck, TRUCK_LAYOUTS } from './generators/truck.ts';
import { BRAND_BOARD_DETAILS, brandBoard } from './generators/brandBoard.ts';
import { adBoard } from './generators/adBoard.ts';
import { sfera, sferaPaints } from './generators/sfera.ts';
import { house, sampleHouse } from './generators/house.ts';
import { sampleShed, shed } from './generators/shed.ts';
import { depot, DEPOT_MODES } from './generators/depot.ts';
import { sampleTerminal, terminal } from './generators/terminal.ts';
import { LAMP_DETAIL_FROM, LAMP_DETAILS, LAMP_STYLES, streetLamp } from './generators/lamp.ts';
import { midrise, sampleMidrise } from './generators/midrise.ts';
import { INTERIOR_RANGE } from './generators/doors.ts';
import { busStop } from './generators/stop.ts';
import { LEVEL_CROSSING_STATES, levelCrossing } from './generators/level-crossing.ts';
import { tram, tramCar } from './generators/tram.ts';
import { commuterCar, commuterTrain } from './generators/commuterTrain.ts';
import type { TreeSpecies } from './generators/tree.ts';
import { pickTree, tree, TREE_SPECIES } from './generators/tree.ts';
import { Random } from './random.ts';
import { sampleTenement, tenement } from './generators/tenement.ts';
import { sampleTower, tower } from './generators/tower.ts';

/**
 * Every generator `shot asset` can draw, by name. Kit assets are generated
 * once and instanced; fitted ones are fitted to a lot, and here get a
 * sample lot from the seed.
 */
export interface AssetGenerator {
  readonly name: string;
  readonly kind: 'kit' | 'fitted';
  readonly summary: string;
  /** Camera yaw in degrees for the default view (0 looks north at the asset's south side). */
  readonly front: number;
  /** Kinds a viewer can ask for by name (a car's body type); the seed picks one otherwise. */
  readonly variants?: readonly string[];
  /**
   * Detail levels, most detailed first, for drawing nearer or further from
   * the camera. Without them the asset has one level.
   */
  readonly details?: readonly string[];
  /** The level the city draws when it doesn't ask for one; one of `details`. */
  readonly detail?: string;
  /**
   * Metres from the camera at which each of `details` takes over, nearest
   * first: the closest each level is seen, so the distance to judge it at.
   */
  readonly detailFrom?: readonly number[];
  generate(seed: number, options?: GenerateOptions): AssetBuild;
}

export interface GenerateOptions {
  /** One of the generator's `variants`; ignored otherwise. */
  readonly variant?: string;
  /** One of the generator's `details`; ignored otherwise. */
  readonly detail?: string;
}

/** A generator's detail levels, most detailed first; `[undefined]` when it has just the one. */
export function detailsOf(generator: AssetGenerator): readonly (string | undefined)[] {
  return generator.details ?? [undefined];
}

/** A park tree from the seed, of the asked-for species if any, at the asked-for level. */
function treeBuild(seed: number, options?: GenerateOptions): AssetBuild {
  const picked = pickTree(new Random(seed), 'park');
  const species = TREE_SPECIES.find((s): s is TreeSpecies => s === options?.variant);
  const spec = species === undefined ? picked : { ...picked, species };
  return atDetail(options?.detail, () => tree(spec));
}

/**
 * The city's car of a body type: the brand drawn for it, else the generic
 * car. With `paint`, the body is that colour (the city paints white and
 * tints each car); without, the model's own seeded colour.
 */
export type CityCarType = CarType | 'sferaCubo';

const CAR_BRANDS: Partial<
  Record<
    CarType,
    {
      readonly build: (detail: VehicleDetail, seed: number, paint?: Vec3) => AssetBuild;
      readonly paints: () => readonly Vec3[];
    }
  >
> = {
  hatch: { build: vektor, paints: vektorPaints },
  saloon: { build: kroner, paints: kronerPaints },
  estate: {
    build: (detail, seed, paint) =>
      (((seed % 4) + 4) % 4 >= 2 ? vektorEstate : nordwerk)(detail, seed, paint),
    paints: () => [...nordwerkPaints(), ...vektorEstatePaints()],
  },
  pod: { build: sfera, paints: sferaPaints },
  van: { build: vektorVan, paints: vektorVanPaints },
  taxi: { build: kronerTaxi, paints: kronerTaxiPaints },
};

export function carModel(
  type: CityCarType,
  detail: VehicleDetail,
  seed: number,
  paint?: Vec3,
): AssetBuild {
  if (type === 'sferaCubo') return sferaCubo(detail, seed, paint);
  const brand = CAR_BRANDS[type];
  if (brand === undefined) {
    // The plain car has no ultra: high is its nearest.
    const plain = detail === 'ultra' ? 'high' : detail;
    return car(seed, {
      type,
      detail: plain,
      ...(paint === undefined ? {} : { paint }),
    });
  }
  return brand.build(detail, seed, paint);
}

/** The body colours the city tints a type's cars, linear RGB. */
export function carModelPaints(type: CityCarType): readonly Vec3[] {
  if (type === 'sferaCubo') return sferaCuboPaints();
  const brand = CAR_BRANDS[type];
  if (brand === undefined) {
    return carPaints(type);
  }
  return brand.paints();
}

/** A car of the asked-for body type and detail level, else the seed's type at the city's detail. */
function carBuild(seed: number, options?: GenerateOptions): AssetBuild {
  const type =
    [...CAR_TYPES, 'sferaCubo' as const].find((t) => t === options?.variant) ??
    CAR_TYPES[seed % CAR_TYPES.length] ??
    'hatch';
  return carModel(type, vehicleDetail(options), seed);
}

/**
 * Buildings: modelled in full. The city builds medium and low and picks per
 * 300 m tile by the camera's distance to it (the tile's nearest building).
 */
const CITY_BUILDING = { details: DETAILS, detail: 'medium', detailFrom: DETAIL_FROM } as const;

/** Buses and trams: doors shut or open, and `high` adds the interior seen through open doors. */
const VEHICLE_DOORS = {
  variants: ['shut', 'open'],
  details: ['high', 'standard'],
  detail: 'standard',
  detailFrom: [0, INTERIOR_RANGE],
} as const;

function doorOptions(options?: GenerateOptions): {
  open: number;
  detail: 'high' | 'standard';
} {
  return {
    open: options?.variant === 'open' ? 1 : 0,
    detail: options?.detail === 'high' ? 'high' : 'standard',
  };
}

/** Every vehicle's levels, as the trucks have them, and where each takes over. */
export const VEHICLE_DETAILS = ['ultra', 'high', 'standard', 'low', 'lowest'] as const;
const VEHICLE_DETAIL_FROM = [0, 50, 100, 200, 300];
export type VehicleDetail = (typeof VEHICLE_DETAILS)[number];

/** One of VEHICLE_DETAILS, else standard. */
function vehicleDetail(options?: GenerateOptions): VehicleDetail {
  return VEHICLE_DETAILS.find((d) => d === options?.detail) ?? 'standard';
}

/** The bus and tram: their doors and every vehicle level. */
function ultraOptions(options?: GenerateOptions): { open: number; detail: VehicleDetail } {
  return { ...doorOptions(options), detail: vehicleDetail(options) };
}

export const GENERATORS: readonly AssetGenerator[] = [
  {
    name: 'tenement',
    kind: 'fitted',
    summary: 'Old-core tenement: narrow, mansard roof, shop below',
    front: 25,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleTenement, tenement),
  },
  {
    name: 'midrise',
    kind: 'fitted',
    summary: 'Later-quarter mid-rise: concrete, balconies, roof plant',
    front: 25,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleMidrise, midrise),
  },
  {
    name: 'tower',
    kind: 'fitted',
    summary: 'Business-district tower: curtain wall, set-backs, lit crown',
    front: 25,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleTower, tower),
  },
  {
    name: 'house',
    kind: 'fitted',
    summary: 'Outskirts house: 1 to 3 floors, hipped roof, porch lamp',
    front: 25,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleHouse, house),
  },
  {
    name: 'shed',
    kind: 'fitted',
    summary: 'Industrial shed: high windows, loading doors, skylights',
    front: 25,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleShed, shed),
  },
  {
    name: 'depot',
    kind: 'kit',
    summary: 'Bus or tram depot: brick shed, saw-tooth roof, lettered gable, floodlit yard',
    front: 20,
    variants: DEPOT_MODES,
    ...CITY_BUILDING,
    detail: 'full',
    generate: (seed, options) => depot(seed, options?.variant, options?.detail),
  },
  {
    name: 'terminal',
    kind: 'fitted',
    summary: 'Airport terminal: glass hall, sloping roof, canopy, control tower',
    front: 60,
    ...CITY_BUILDING,
    generate: fittedGenerator(sampleTerminal, terminal),
  },
  {
    name: 'frontage',
    kind: 'fitted',
    summary: 'Path from a front door to the pavement, and the garden or forecourt round it',
    front: 200,
    variants: FRONTAGE_STYLES,
    // The city draws frontages only on its nearer two levels.
    details: ['full', 'medium'],
    detail: 'medium',
    detailFrom: DETAIL_FROM.slice(0, 2),
    generate: (seed: number, options?: GenerateOptions): AssetBuild => {
      const input = sampleFrontage(
        seed,
        FRONTAGE_STYLES.find((style) => style === options?.variant),
      );
      // Up onto the viewer's floor where the door is up steps.
      return lifted(
        atDetail(options?.detail, () => frontage(input)),
        -Math.min(0, ...input.ground),
      );
    },
  },
  {
    name: 'airliner',
    kind: 'kit',
    summary: 'Parked regional jet, 30 m: lit windows, nav lights, gear',
    front: 50,
    ...CITY_BUILDING,
    detail: 'low',
    generate: (seed, options) => airliner(seed, options?.detail),
  },
  {
    name: 'bus',
    kind: 'kit',
    summary: 'Standard 12 m city bus',
    front: 50,
    ...VEHICLE_DOORS,
    details: VEHICLE_DETAILS,
    // Ultra for the close-up, under BUS_ULTRA_RANGE in the city.
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: (seed, options) => bus({ seed, ...ultraOptions(options) }),
  },
  {
    name: 'tram',
    kind: 'kit',
    summary: 'Articulated 4-car low-floor tram, 34 m',
    front: 50,
    ...VEHICLE_DOORS,
    details: VEHICLE_DETAILS,
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: (seed, options) => tram({ seed, ...ultraOptions(options) }),
  },
  {
    name: 'tramCab',
    kind: 'kit',
    summary: 'Tram front car, 8 m, for close-ups',
    front: 50,
    ...VEHICLE_DOORS,
    details: VEHICLE_DETAILS,
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: (seed, options) =>
      tramCar({ seed, end: 'front', length: 8, ...ultraOptions(options) }),
  },
  {
    name: 'commuterTrain',
    kind: 'kit',
    summary: 'Commuter train: a 4-car electric set',
    front: 50,
    details: VEHICLE_DETAILS,
    detail: 'standard',
    detailFrom: VEHICLE_DETAIL_FROM,
    variants: ['shut', 'open'],
    generate: (seed, options) =>
      commuterTrain({
        seed,
        open: options?.variant === 'open' ? 1 : 0,
        detail: vehicleDetail(options),
      }),
  },
  {
    name: 'commuterCab',
    kind: 'kit',
    summary: 'Commuter train cab car, close-up',
    front: 50,
    // Ultra unless asked: these are the close-up cars.
    details: VEHICLE_DETAILS,
    detail: 'ultra',
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: (seed, options) =>
      commuterCar({
        seed,
        end: 'cab',
        detail: options?.detail === undefined ? 'ultra' : vehicleDetail(options),
        pantograph: false,
      }),
  },
  {
    name: 'commuterMiddle',
    kind: 'kit',
    summary: 'Commuter train middle car with pantograph, close-up',
    front: 50,
    variants: ['shut', 'open'],
    details: VEHICLE_DETAILS,
    detail: 'ultra',
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: (seed, options) =>
      commuterCar({
        seed,
        end: 'middle',
        detail: options?.detail === undefined ? 'ultra' : vehicleDetail(options),
        pantograph: true,
        open: options?.variant === 'open' ? 1 : 0,
      }),
  },
  {
    name: 'car',
    kind: 'kit',
    summary: 'City car: hatch, saloon, estate, van, taxi or pod',
    front: 50,
    variants: [...CAR_TYPES, 'sferaCubo'],
    // Every level, as the buses and trucks have them: ultra under 20 m.
    details: VEHICLE_DETAILS,
    detail: 'standard',
    detailFrom: VEHICLE_DETAIL_FROM,
    generate: carBuild,
  },
  ...(
    [
      ['recovery', 'Recovery truck', recovery],
      ['refuse', 'Refuse truck', refuse],
      ['ambulance', 'Ambulance', ambulance],
      ['kroner', 'Burgundy executive saloon', kroner],
      ['vektor', 'Muted family hatchback', vektor],
      ['sferaCubo', 'Sfera Cubo: older boxy city car', sferaCubo],
      ['nordwerk', 'Square Nordic estate', nordwerk],
      ['vektorEstate', 'Vektor Estate', vektorEstate],
      ['sfera', 'Compact electric hatch', sfera],
      ['vektorVan', 'Vektor panel van', vektorVan],
      ['kroner-taxi', 'City taxi saloon', kronerTaxi],
      ['policeCar', 'Police car', policeCar],
      ['cementMixer', 'Cement mixer', cementMixer],
      ['reeferTruck', 'Refrigerated truck', reeferTruck],
      ['articulatedLorry', 'Articulated lorry', articulatedLorry],
      ['utilityVan', 'Utility van', utilityVan],
      ['parcelVan', 'Parcel van', parcelVan],
      ['fireEngine', 'Fire engine', fireEngine],
    ] as const satisfies readonly (readonly [
      string,
      string,
      (detail: CarDetail | 'ultra', seed: number) => AssetBuild,
    ])[]
  ).map(([name, summary, generate]): AssetGenerator => ({
    name,
    kind: 'kit',
    summary,
    front: 40,
    details: ['ultra', ...CAR_DETAILS],
    detail: 'standard',
    detailFrom: [0, 20, 80, 200, 300],
    generate: (seed, options) =>
      generate(
        options?.detail === 'ultra'
          ? 'ultra'
          : (CAR_DETAILS.find((detail) => detail === options?.detail) ?? 'standard'),
        seed,
      ),
  })),
  {
    // For checking cab and chassis layouts; no city vehicle uses it bare.
    name: 'truck',
    kind: 'kit',
    summary: 'Shared truck cab and chassis',
    front: 40,
    variants: Object.keys(TRUCK_LAYOUTS),
    details: ['ultra', ...CAR_DETAILS],
    detail: 'standard',
    generate: (seed, options) =>
      truck(
        options?.detail === 'ultra'
          ? 'ultra'
          : (CAR_DETAILS.find((detail) => detail === options?.detail) ?? 'standard'),
        0x8a8f94,
        seed,
        Object.entries(TRUCK_LAYOUTS).find(([name]) => name === options?.variant)?.[1] ?? {},
      ).build(),
  },
  {
    name: 'brandBoard',
    kind: 'kit',
    summary: 'Review sheet of every brand',
    front: 0,
    details: BRAND_BOARD_DETAILS,
    detail: 'high',
    generate: (seed, options) => brandBoard(options?.detail, seed),
  },
  {
    name: 'adBoard',
    kind: 'kit',
    summary: 'Review sheet of the city ads: every poster design and advertiser, wall and rooftop',
    front: 0,
    generate: (seed) => adBoard(seed),
  },
  {
    name: 'stop',
    kind: 'kit',
    summary: 'Bus stop shelter with pole and roundel',
    front: 155,
    generate: busStop,
  },
  {
    // Not in the city yet: it has no street-level rail.
    name: 'level-crossing',
    kind: 'kit',
    summary: "Railway level crossing: barrier, twin red lights, St Andrew's cross",
    front: 200,
    variants: LEVEL_CROSSING_STATES,
    generate: (seed, options) =>
      levelCrossing(
        seed,
        LEVEL_CROSSING_STATES.find((state) => state === options?.variant),
      ),
  },
  {
    name: 'lamp',
    kind: 'kit',
    summary: 'Street lamp: lantern, single or double arm',
    front: 70,
    variants: LAMP_STYLES,
    details: LAMP_DETAILS,
    detail: 'medium',
    detailFrom: LAMP_DETAIL_FROM,
    generate: (seed, options) =>
      atDetail(
        options?.detail,
        () =>
          streetLamp(
            seed,
            LAMP_STYLES.find((style) => style === options?.variant),
            options?.detail === 'low',
          ),
        LAMP_DETAIL_FROM,
      ),
  },
  {
    name: 'tree',
    kind: 'kit',
    summary: 'Northern European tree: birch, pine, spruce, oak, linden, maple, alder, rowan',
    front: 0,
    variants: TREE_SPECIES,
    details: DETAILS,
    detail: 'full',
    detailFrom: DETAIL_FROM,
    generate: treeBuild,
  },
];

/** A build moved up by z metres. */
function lifted(build: AssetBuild, z: number): AssetBuild {
  if (z === 0) {
    return build;
  }
  const parts = new Map<MaterialName, MeshData>();
  for (const [material, mesh] of build.parts) {
    const copy = new MeshData();
    copy.append(mesh, place(0, 0, z));
    parts.set(material, copy);
  }
  return { ...build, parts };
}

export function findGenerator(name: string): AssetGenerator | undefined {
  return GENERATORS.find((g) => g.name === name);
}
