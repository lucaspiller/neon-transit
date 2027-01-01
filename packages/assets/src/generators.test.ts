import { describe, expect, test } from 'vitest';
import type { AssetBuild } from './kit/build.ts';
import { triangleCount } from './kit/build.ts';
import type { AssetGenerator } from './registry.ts';
import { carModel, detailsOf, findGenerator, GENERATORS, VEHICLE_DETAILS } from './registry.ts';
import { nordwerk } from './generators/nordwerk.ts';
import { vektorEstate } from './generators/vektorEstate.ts';
import { boundsOf, hashBuild } from './summary.ts';
import { solidTube } from './generators/vehicle-tube.ts';

function height(build: AssetBuild): number {
  return boundsOf(build).max[2];
}

/** Triangle ceilings: well above today's worst seed, low enough to catch a runaway loop. */
const BUDGET: Record<string, number> = {
  tenement: 2000,
  midrise: 3000,
  tower: 3000,
  house: 1000,
  shed: 2000,
  terminal: 2500,
  // The depot's levels are held to these in the city (see depot-shed.test.ts): ultra under 6k, with
  // its paving, kerbs and yard furniture; standard has the paving cut to the terrain mesh too.
  depot: 6000,
  'depot-medium': 2500,
  'depot-low': 300,
  'depot-lowest': 400,
  // In front of every building near the camera, and only there.
  frontage: 1200,
  'frontage-full': 2500,
  // Buses, trams and trains, every level: about 10% over the worst of seeds
  // 1-20, open doors included. High adds the interior seen through open doors;
  // low and lowest are for 200 m and 300 m out.
  'bus-ultra': 3350,
  'bus-high': 1950,
  bus: 1600,
  'bus-low': 175,
  'bus-lowest': 66,
  'tram-ultra': 8400,
  'tram-high': 3300,
  tram: 2550,
  'tram-low': 480,
  'tram-lowest': 170,
  // One 8 m front car, for close-ups.
  'tramCab-ultra': 2300,
  'tramCab-high': 920,
  tramCab: 740,
  'tramCab-low': 156,
  'tramCab-lowest': 58,
  // A whole 4-car set.
  'commuterTrain-ultra': 14800,
  'commuterTrain-high': 6800,
  commuterTrain: 4100,
  'commuterTrain-low': 730,
  'commuterTrain-lowest': 255,
  // One close-up car each: plain names are ultra.
  commuterCab: 3800,
  'commuterCab-high': 1900,
  'commuterCab-standard': 1120,
  'commuterCab-low': 210,
  'commuterCab-lowest': 70,
  commuterMiddle: 3450,
  'commuterMiddle-high': 1400,
  'commuterMiddle-standard': 860,
  'commuterMiddle-low': 140,
  'commuterMiddle-lowest': 48,
  // Drawn thousands of times: a few hundred at most, and far less far away.
  car: 300,
  // Under 20 m: about 10% over the worst of seeds 1-20 and every body type.
  'car-ultra': 2200,
  'car-high': 1500,
  'car-low': 60,
  'car-lowest': 40,
  recovery: 450,
  'recovery-ultra': 4001,
  'recovery-high': 1000,
  'recovery-low': 100,
  'recovery-lowest': 55,
  refuse: 450,
  'refuse-ultra': 4001,
  'refuse-high': 1000,
  'refuse-low': 100,
  'refuse-lowest': 55,
  ambulance: 250,
  'ambulance-ultra': 2501,
  'ambulance-high': 550,
  'ambulance-low': 65,
  'ambulance-lowest': 41,
  kroner: 240,
  'kroner-ultra': 2001,
  'kroner-high': 500,
  'kroner-low': 60,
  'kroner-lowest': 40,
  policeCar: 240,
  'policeCar-ultra': 2001,
  'policeCar-high': 500,
  'policeCar-low': 60,
  'policeCar-lowest': 40,
  cementMixer: 450,
  'cementMixer-ultra': 4001,
  'cementMixer-high': 1000,
  'cementMixer-low': 100,
  'cementMixer-lowest': 60,
  reeferTruck: 450,
  'reeferTruck-ultra': 4001,
  'reeferTruck-high': 1000,
  'reeferTruck-low': 100,
  'reeferTruck-lowest': 60,
  utilityVan: 250,
  'utilityVan-ultra': 2501,
  'utilityVan-high': 550,
  'utilityVan-low': 65,
  'utilityVan-lowest': 41,
  parcelVan: 250,
  'parcelVan-ultra': 2501,
  'parcelVan-high': 550,
  'parcelVan-low': 65,
  'parcelVan-lowest': 41,
  fireEngine: 450,
  'fireEngine-ultra': 4001,
  'fireEngine-high': 1000,
  'fireEngine-low': 100,
  'fireEngine-lowest': 55,
  articulatedLorry: 550,
  'articulatedLorry-ultra': 5001,
  'articulatedLorry-high': 1200,
  'articulatedLorry-low': 120,
  'articulatedLorry-lowest': 65,
  // The bare rigid 6x4; TRUCK_LAYOUT_BUDGET has the layouts that need more.
  truck: 240,
  'truck-ultra': 2501,
  'truck-high': 500,
  'truck-low': 60,
  'truck-lowest': 40,
  brandBoard: 3400,
  'brandBoard-ultra': 3900,
  'brandBoard-standard': 1900,
  'brandBoard-low': 1000,
  'brandBoard-lowest': 850,
  adBoard: 4000,
  'kroner-taxi': 240,
  'kroner-taxi-ultra': 2001,
  'kroner-taxi-high': 500,
  'kroner-taxi-low': 60,
  'kroner-taxi-lowest': 40,
  vektorVan: 240,
  'vektorVan-ultra': 2001,
  'vektorVan-high': 500,
  'vektorVan-low': 60,
  'vektorVan-lowest': 40,
  sfera: 240,
  'sfera-ultra': 2001,
  'sfera-high': 500,
  'sfera-low': 60,
  'sfera-lowest': 40,
  sferaCubo: 300,
  'sferaCubo-ultra': 2001,
  'sferaCubo-high': 450,
  'sferaCubo-low': 60,
  'sferaCubo-lowest': 40,
  vektor: 240,
  'vektor-ultra': 2001,
  'vektor-high': 500,
  'vektor-low': 60,
  'vektor-lowest': 40,
  vektorEstate: 300,
  'vektorEstate-ultra': 2200,
  'vektorEstate-high': 1500,
  'vektorEstate-low': 60,
  'vektorEstate-lowest': 40,
  nordwerk: 240,
  'nordwerk-ultra': 2001,
  'nordwerk-high': 500,
  'nordwerk-low': 60,
  'nordwerk-lowest': 40,
  // The city's far buildings: the main masses only.
  'tenement-lowest': 100,
  'midrise-lowest': 150,
  'tower-lowest': 250,
  'house-lowest': 60,
  'shed-lowest': 150,
  'terminal-lowest': 200,
  airliner: 400,
  'airliner-full': 1200,
  'airliner-medium': 900,
  'airliner-lowest': 130,
  stop: 1000,
  'level-crossing': 1200,
  lamp: 1500,
  // Hundreds per park and thousands citywide, merged into the building tiles.
  tree: 700,
  'tree-medium': 130,
  'tree-low': 25,
  'tree-lowest': 9,
};

/** Overall heights in metres, from the style bible's archetypes. */
const HEIGHT: Record<string, [number, number]> = {
  tenement: [14, 36],
  midrise: [16, 45],
  tower: [50, 230],
  house: [4, 15],
  shed: [7, 40],
  terminal: [30, 55],
  depot: [6, 25],
  bus: [3, 3.6],
  // Low and lowest drop the roof gear.
  tram: [3.2, 4],
  tramCab: [3.2, 4],
  commuterTrain: [4.2, 4.8],
  commuterCab: [4.1, 4.8],
  commuterMiddle: [4.2, 4.8],
  car: [1.3, 2.1],
  kroner: [1.1, 2.1],
  sferaCubo: [1.1, 2.1],
  vektor: [1.1, 2.1],
  nordwerk: [1.1, 2.1],
  vektorEstate: [1.1, 2.1],
  sfera: [1.1, 2.1],
  // About 1.97 m; the ultra ladder rack reaches 2.07.
  vektorVan: [1.1, 2.1],
  'kroner-taxi': [1.1, 2.1],
  // The light bar takes it to 2.0 m.
  policeCar: [1.1, 2.1],
  cementMixer: [3, 4.5],
  articulatedLorry: [3, 4.5],
  fireEngine: [2.5, 4],
  utilityVan: [1.5, 2.5],
  parcelVan: [2.5, 3.2],
  reeferTruck: [3, 4.5],
  truck: [2.5, 3.5],
  brandBoard: [28, 34],
  adBoard: [40, 45],
  recovery: [2.7, 4.4],
  refuse: [3, 3.7],
  ambulance: [2.5, 3.1],
  airliner: [8, 9.5],
  stop: [2.5, 3.5],
  'level-crossing': [3.3, 7.5],
  lamp: [4, 12],
  // A park's trees, the registry's sample setting.
  tree: [5.5, 14.5],
  // From the skirt under the paving to the top of a garden tree.
  frontage: [0.5, 10],
};

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

/**
 * Every generator at every detail level, named `car-low` for a level that
 * isn't the default and plain `car` for the default.
 */
const LEVELS = GENERATORS.flatMap((g) =>
  detailsOf(g).map((detail) => {
    const name = detail === undefined || detail === g.detail ? g.name : `${g.name}-${detail}`;
    const generate = (seed: number) => g.generate(seed, detail === undefined ? {} : { detail });
    return [name, generate, g] as const;
  }),
);

describe.each(LEVELS)('%s', (name, generate, generator: AssetGenerator) => {
  test('same seed, same asset; different seeds differ', () => {
    const hashes = SEEDS.map((seed) => hashBuild(generate(seed)));
    expect(SEEDS.map((seed) => hashBuild(generate(seed)))).toEqual(hashes);
    // A review sheet: the seed only picks the two brands on its billboard and fascia.
    if (generator.name !== 'brandBoard') {
      expect(new Set(hashes).size).toBeGreaterThan(SEEDS.length * 0.9);
    }
  });

  test('stays within its triangle budget and height range', () => {
    const [low, high] = HEIGHT[generator.name] ?? [0, 0];
    for (const seed of SEEDS) {
      const build = generate(seed);
      expect(triangleCount(build)).toBeLessThan(BUDGET[name] ?? BUDGET[generator.name] ?? 0);
      expect(height(build)).toBeGreaterThan(low);
      expect(height(build)).toBeLessThan(high);
    }
  });

  test('has no NaN vertices', () => {
    for (const seed of SEEDS) {
      for (const mesh of generate(seed).parts.values()) {
        expect(mesh.positions.every(Number.isFinite)).toBe(true);
        expect(mesh.normals.every(Number.isFinite)).toBe(true);
      }
    }
  });
});

test('city estate variants retain their model at every detail level', () => {
  for (const detail of VEHICLE_DETAILS) {
    expect(hashBuild(carModel('estate', detail, 5))).toBe(hashBuild(nordwerk(detail, 5)));
    expect(hashBuild(carModel('estate', detail, 11))).toBe(hashBuild(vektorEstate(detail, 11)));
  }
});

/**
 * How much of an asset is see-through above `floor` metres: looking down at it from all round
 * (three pitches, twelve headings), the 2 cm cells whose nearest face is a back face, summed.
 * Back faces are culled, so in those cells the road shows through a hole in the shell.
 */
function seeThrough(build: AssetBuild, floor: number): number {
  const p: number[] = [];
  for (const [material, mesh] of build.parts) if (material !== 'clear') p.push(...mesh.positions);
  const cell = 0.02,
    n = 300;
  let holes = 0;
  for (const pitch of [20, 45, 70])
    for (let k = 0; k < 12; k++) {
      const yaw = (k * Math.PI) / 6,
        up = (pitch * Math.PI) / 180;
      // Looking along d; a and b are the screen's right and up.
      const d = [-Math.cos(up) * Math.cos(yaw), -Math.cos(up) * Math.sin(yaw), -Math.sin(up)];
      const a = [-Math.sin(yaw), Math.cos(yaw), 0];
      const [a0 = 0, a1 = 0] = a,
        [d0 = 0, d1 = 0, d2 = 0] = d;
      const b = [a1 * d2, -a0 * d2, a0 * d1 - a1 * d0];
      const depth = new Float64Array(n * n).fill(Infinity);
      const hole = new Uint8Array(n * n);
      const at = (i: number): number[] => {
        const x = p[i] ?? 0,
          y = p[i + 1] ?? 0,
          z = p[i + 2] ?? 0;
        const dot = (v: number[]): number => x * (v[0] ?? 0) + y * (v[1] ?? 0) + z * (v[2] ?? 0);
        return [dot(a) / cell + n / 2, dot(b) / cell + n / 2, dot(d), z];
      };
      for (let i = 0; i < p.length; i += 9) {
        const [x0 = 0, y0 = 0, d0 = 0, z0 = 0] = at(i);
        const [x1 = 0, y1 = 0, d1 = 0, z1 = 0] = at(i + 3);
        const [x2 = 0, y2 = 0, d2 = 0, z2 = 0] = at(i + 6);
        const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
        if (Math.abs(area) < 1e-9) continue;
        const top = Math.min(n - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
        const right = Math.min(n - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
        for (let yy = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5)); yy <= top; yy++)
          for (let xx = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5)); xx <= right; xx++) {
            const l1 = ((xx + 0.5 - x0) * (y2 - y0) - (x2 - x0) * (yy + 0.5 - y0)) / area;
            const l2 = ((x1 - x0) * (yy + 0.5 - y0) - (xx + 0.5 - x0) * (y1 - y0)) / area;
            const l0 = 1 - l1 - l2;
            const c = yy * n + xx;
            const dd = l0 * d0 + l1 * d1 + l2 * d2;
            if (l0 < 0 || l1 < 0 || l2 < 0 || dd >= (depth[c] ?? Infinity)) continue;
            depth[c] = dd;
            // Front faces wind clockwise on this screen.
            hole[c] = area < 0 && l0 * z0 + l1 * z1 + l2 * z2 > floor ? 1 : 0;
          }
      }
      for (const h of hole) holes += h;
    }
  return holes;
}

test('the Vektor Estate cabin is closed: no road through the roof, glass ends or pillars', () => {
  // Bare glass once left its frame's margins open (about 600 to 2300 cells); what is left is
  // slivers at creases, under 200, as on the cars that draw fine.
  for (const detail of VEHICLE_DETAILS) {
    expect(seeThrough(vektorEstate(detail, 1), 0.85), detail).toBeLessThan(300);
  }
});

test('default car seeds reach both estates', () => {
  const generator = findGenerator('car');
  if (generator === undefined) throw new Error('Missing car generator');
  for (const [seed, model] of [
    [2, vektorEstate],
    [8, nordwerk],
  ] as const) {
    expect(hashBuild(generator.generate(seed))).toBe(hashBuild(model('standard', seed)));
  }
});

test('vehicle tube triangles face their outward normals', () => {
  const mesh = solidTube(
    [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0.3, 0],
    ],
    0.1,
    { color: [1, 1, 1] },
    8,
  );
  for (let i = 0; i < mesh.positions.length; i += 9) {
    const [ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0, cx = 0, cy = 0, cz = 0] =
      mesh.positions.slice(i, i + 9);
    const ux = bx - ax,
      uy = by - ay,
      uz = bz - az;
    const vx = cx - ax,
      vy = cy - ay,
      vz = cz - az;
    const dot =
      (uy * vz - uz * vy) * (mesh.normals[i] ?? 0) +
      (uz * vx - ux * vz) * (mesh.normals[i + 1] ?? 0) +
      (ux * vy - uy * vx) * (mesh.normals[i + 2] ?? 0);
    expect(dot).toBeGreaterThan(0);
  }
});

const ULTRA = GENERATORS.filter((g) => g.details?.includes('ultra') === true);

/** Triangles whose normals aren't unit length or point against their winding. */
function badNormals(build: AssetBuild): string[] {
  const bad: string[] = [];
  for (const [material, mesh] of build.parts) {
    const p = mesh.positions;
    const n = mesh.normals;
    for (let i = 0; i < p.length; i += 9) {
      const at = (k: number): number => p[i + k] ?? NaN;
      const ux = at(3) - at(0),
        uy = at(4) - at(1),
        uz = at(5) - at(2);
      const vx = at(6) - at(0),
        vy = at(7) - at(1),
        vz = at(8) - at(2);
      const fx = uy * vz - uz * vy,
        fy = uz * vx - ux * vz,
        fz = ux * vy - uy * vx;
      // Slivers under about a square millimetre have no reliable winding.
      const face = Math.hypot(fx, fy, fz) > 2e-6;
      for (let v = 0; v < 9; v += 3) {
        const [x = NaN, y = NaN, z = NaN] = n.slice(i + v, i + v + 3);
        const unit = Math.abs(Math.hypot(x, y, z) - 1) < 1e-3;
        if (!unit || (face && fx * x + fy * y + fz * z <= 0)) {
          bad.push(`${material} triangle ${String(i / 9)}`);
          break;
        }
      }
    }
  }
  return bad.slice(0, 10);
}

test.each(ULTRA)('$name ultra normals are unit length and agree with face winding', (g) => {
  expect(badNormals(g.generate(1, { detail: 'ultra' }))).toEqual([]);
});

/** The truck layouts' budgets where they differ from the bare rigid 6x4's: the third axle costs. */
const TRUCK_LAYOUT_BUDGET: Record<string, number> = {
  'rigid8x4-ultra': 2801,
  'tractor6x2-ultra': 2801,
  'tractor6x2-standard': 300,
  'rigid8x4-standard': 260,
  'rigid8x4-low': 65,
  'tractor4x2-low': 65,
  'tractor6x2-low': 80,
};
const TRUCK = GENERATORS.find((g) => g.name === 'truck');

test.each(TRUCK?.variants ?? [])('truck %s holds up at every level', (variant) => {
  const truck = TRUCK;
  if (truck === undefined) {
    throw new Error('no truck generator');
  }
  const [low, high] = HEIGHT['truck'] ?? [0, 0];
  for (const detail of detailsOf(truck)) {
    const budget =
      TRUCK_LAYOUT_BUDGET[`${variant}-${String(detail)}`] ??
      BUDGET[detail === truck.detail ? 'truck' : `truck-${String(detail)}`] ??
      0;
    const builds = SEEDS.map((seed) =>
      truck.generate(seed, detail === undefined ? { variant } : { variant, detail }),
    );
    expect(new Set(builds.map(hashBuild)).size).toBeGreaterThan(SEEDS.length * 0.9);
    for (const build of builds) {
      expect(triangleCount(build), `${variant} ${String(detail)}`).toBeLessThan(budget);
      expect(height(build)).toBeGreaterThan(low);
      expect(height(build)).toBeLessThan(high);
    }
  }
  expect(badNormals(truck.generate(1, { variant, detail: 'ultra' }))).toEqual([]);
});

test('detail levels take over further and further away', () => {
  for (const g of GENERATORS.filter((generator) => generator.detailFrom !== undefined)) {
    const from = g.detailFrom ?? [];
    expect(from).toHaveLength(g.details?.length ?? 0);
    expect(from.every((d, i) => i === 0 || d > (from[i - 1] ?? 0))).toBe(true);
  }
});

test('each level has fewer triangles than the one nearer, on average', () => {
  for (const g of GENERATORS.filter((generator) => generator.details !== undefined)) {
    const means = detailsOf(g).map(
      (detail) =>
        SEEDS.reduce(
          (sum, seed) =>
            sum + triangleCount(g.generate(seed, detail === undefined ? {} : { detail })),
          0,
        ) / SEEDS.length,
    );
    for (let i = 1; i < means.length; i++) {
      expect(means[i], `${g.name} level ${String(i)}`).toBeLessThan(means[i - 1] ?? 0);
    }
  }
});

test('generator output is pinned, so an accidental change shows up', () => {
  const pinned = Object.fromEntries(
    LEVELS.map(([name, generate]) => [name, hashBuild(generate(1))]),
  );
  expect(pinned).toMatchSnapshot();
});

test('Sfera Cubo is selectable as a city car with separate paint and glass', () => {
  const cityCar = GENERATORS.find((g) => g.name === 'car');
  expect(cityCar?.variants).toContain('sferaCubo');
  if (!cityCar) throw new Error('Missing city car generator');
  for (const detail of ['ultra', 'high', 'standard', 'low', 'lowest']) {
    const build = cityCar.generate(1, { variant: 'sferaCubo', detail });
    expect(build.parts.get('paint')?.vertexCount).toBeGreaterThan(0);
    expect(build.parts.get('glass')?.vertexCount).toBeGreaterThan(0);
    expect(build.parts.get('glow')?.vertexCount).toBeGreaterThan(0);
  }
});
