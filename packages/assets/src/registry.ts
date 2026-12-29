import type { AssetBuild } from './kit/build.ts';
import { fittedGenerator } from './generators/building.ts';
import { bus } from './generators/bus.ts';
import { car } from './generators/car.ts';
import { house, sampleHouse } from './generators/house.ts';
import { sampleShed, shed } from './generators/shed.ts';
import { streetLamp } from './generators/lamp.ts';
import { midrise, sampleMidrise } from './generators/midrise.ts';
import { busStop } from './generators/stop.ts';
import { tram } from './generators/tram.ts';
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
  generate(seed: number): AssetBuild;
}

export const GENERATORS: readonly AssetGenerator[] = [
  {
    name: 'tenement',
    kind: 'fitted',
    summary: 'Old-core tenement: narrow, mansard roof, shop below',
    front: 25,
    generate: fittedGenerator(sampleTenement, tenement),
  },
  {
    name: 'midrise',
    kind: 'fitted',
    summary: 'Later-quarter mid-rise: concrete, balconies, roof plant',
    front: 25,
    generate: fittedGenerator(sampleMidrise, midrise),
  },
  {
    name: 'tower',
    kind: 'fitted',
    summary: 'Business-district tower: curtain wall, set-backs, lit crown',
    front: 25,
    generate: fittedGenerator(sampleTower, tower),
  },
  {
    name: 'house',
    kind: 'fitted',
    summary: 'Outskirts house: 1 to 3 floors, hipped roof, porch lamp',
    front: 25,
    generate: fittedGenerator(sampleHouse, house),
  },
  {
    name: 'shed',
    kind: 'fitted',
    summary: 'Industrial shed: high windows, loading doors, skylights',
    front: 25,
    generate: fittedGenerator(sampleShed, shed),
  },
  {
    name: 'bus',
    kind: 'kit',
    summary: 'Standard 12 m city bus',
    front: 50,
    generate: (seed) => bus({ seed }),
  },
  {
    name: 'tram',
    kind: 'kit',
    summary: 'Articulated 4-car low-floor tram, 34 m',
    front: 50,
    generate: (seed) => tram({ seed }),
  },
  {
    name: 'car',
    kind: 'kit',
    summary: 'Small city car: dark body, white headlights, red tail lights',
    front: 50,
    generate: car,
  },
  {
    name: 'stop',
    kind: 'kit',
    summary: 'Bus stop shelter with pole and roundel',
    front: 155,
    generate: busStop,
  },
  {
    name: 'lamp',
    kind: 'kit',
    summary: 'Street lamp: lantern, single or double arm',
    front: 70,
    generate: streetLamp,
  },
];

export function findGenerator(name: string): AssetGenerator | undefined {
  return GENERATORS.find((g) => g.name === name);
}
