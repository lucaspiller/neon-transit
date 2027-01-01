import type { City } from '@neon-transit/core';
import { TICKS_PER_HOUR, polygonRange } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Citizens } from './citizens.ts';
import type { DepotJunction } from './depot-junction.ts';
import { depotJunction } from './depot-junction.ts';
import { decodeSave, encodeSave } from './save.ts';
import { AgentKind, Simulation } from './simulation.ts';
import { setUpTestMap, TEST_MAP_POPULATION, TEST_MAPS, testMapOptions } from './test-maps.ts';
import type { TestMapName } from './test-maps.ts';

/** A busy morning on a test map, with its stops, lines and buses. */
function morning(name: TestMapName, hour = 8): Simulation {
  const sim = setUpTestMap(
    new Simulation(TEST_MAPS[name](), undefined, testMapOptions(TEST_MAP_POPULATION, name)),
    name,
  );
  sim.runUntil(hour * TICKS_PER_HOUR);
  return sim;
}

/** The depot junctions the city's lots allow, one per street edge, in lot order. */
function junctions(city: City, limit: number): { city: City; junction: DepotJunction }[] {
  const found: { city: City; junction: DepotJunction }[] = [];
  const split = new Set<number>();
  for (let lot = 0; lot < city.lots.block.length && found.length < limit; lot++) {
    const [begin, end] = polygonRange(city.lots.polygons, lot);
    let x = 0;
    let y = 0;
    for (let v = begin; v < end; v++) {
      x += city.lots.polygons.x[v] ?? 0;
      y += city.lots.polygons.y[v] ?? 0;
    }
    const result = depotJunction(city, x / (end - begin), y / (end - begin));
    if ('reason' in result || split.has(result.junction.split)) {
      continue;
    }
    split.add(result.junction.split);
    found.push(result);
  }
  return found;
}

/** Where everyone is drawn: per citizen and bus id, x and y. */
function drawn(sim: Simulation): Map<string, [number, number]> {
  const out = sim.output();
  const at = new Map<string, [number, number]>();
  for (let k = 0; k < out.agentCount; k++) {
    // Parked cars are numbered by their space, which an edit renumbers: left out.
    if (out.agentKind[k] !== AgentKind.parkedCar) {
      at.set(`c${String(out.agentId[k])}`, [out.agentX[k] ?? 0, out.agentY[k] ?? 0]);
    }
  }
  for (let k = 0; k < out.busCount; k++) {
    at.set(`b${String(out.busId[k])}`, [out.busX[k] ?? 0, out.busY[k] ?? 0]);
  }
  return at;
}

/** How many things drawn both before and after moved more than `limit` metres, and the farthest. */
function moved(
  before: Map<string, [number, number]>,
  after: Map<string, [number, number]>,
  limit: number,
): { over: number; far: number; total: number } {
  const result = { over: 0, far: 0, total: 0 };
  for (const [id, [x, y]] of before) {
    const now = after.get(id);
    if (now !== undefined) {
      const away = Math.hypot(now[0] - x, now[1] - y);
      result.total++;
      result.far = Math.max(result.far, away);
      result.over += away > limit ? 1 : 0;
    }
  }
  return result;
}

const maps: TestMapName[] = ['grid', 'townLines'];

describe.each(maps)('editing the city of %s under way', (name) => {
  // The map as set up: its depots already cut their streets.
  const sites = junctions(morning(name, 0).city, 4);

  test('there are streets to cut', () => {
    expect(sites.length).toBeGreaterThan(0);
  });

  test.each(sites.map((site, k) => [k, site] as const))(
    'cut %i keeps everyone, nobody jumps, and the run goes on an hour',
    (_k, { city, junction }) => {
      const sim = morning(name);
      const people = sim.population;
      const buses = sim.transit.snapshot().buses.count;
      const before = drawn(sim);
      // Whoever was in, or on the way to, a lot the edit takes goes to another one: that is a jump.
      const { citizens } = sim as unknown as { citizens: Citizens };
      const taken = new Set(junction.takenLots);
      for (let c = 0; c < citizens.count; c++) {
        if (taken.has(citizens.lot[c] ?? -1) || taken.has(citizens.dest[c] ?? -1)) {
          before.delete(`c${String(c)}`);
        }
      }
      sim.editCity(city, junction);
      const after = drawn(sim);
      // The edit's city, but for the lots it takes (see removeLots).
      expect(sim.city.edges).toBe(city.edges);
      expect(sim.population).toBe(people);
      expect(sim.transit.snapshot().buses.count).toBe(buses);
      // Only a few move, by up to about the junction's width: those who stood where it now is,
      // and walkers whose way round a node is drawn longer or shorter now.
      const shift = moved(before, after, 8);
      expect(shift.far).toBeLessThan(40);
      expect(shift.over).toBeLessThan(shift.total / 10);
      sim.runUntil(sim.tick + TICKS_PER_HOUR);
      expect(sim.population).toBe(people);
      expect(sim.transit.snapshot().buses.count).toBe(buses);
      expect(sim.counts().driving + sim.counts().walking).toBeGreaterThan(0);
    },
  );

  test('the same edit at the same moment gives the same simulation', () => {
    const site = sites[0];
    if (site === undefined) {
      throw new Error('no street to cut');
    }
    const hashes = [0, 1].map(() => {
      const sim = morning(name);
      sim.editCity(site.city, site.junction);
      sim.runUntil(sim.tick + TICKS_PER_HOUR / 2);
      return sim.hash();
    });
    expect(hashes[0]).toBe(hashes[1]);
  });

  test('an edited simulation saves and loads', () => {
    const site = sites[0];
    if (site === undefined) {
      throw new Error('no street to cut');
    }
    const sim = morning(name);
    sim.editCity(site.city, site.junction);
    sim.runUntil(sim.tick + TICKS_PER_HOUR / 4);
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const loaded = new Simulation(save.city, save.sim);
    expect(loaded.hash()).toBe(sim.hash());
    sim.runUntil(sim.tick + TICKS_PER_HOUR / 4);
    loaded.runUntil(loaded.tick + TICKS_PER_HOUR / 4);
    expect(loaded.hash()).toBe(sim.hash());
  });
});
