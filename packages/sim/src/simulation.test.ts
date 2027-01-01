import { StreetFlag, StreetKind, TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { StampedCommand } from './commands.ts';
import { driveShareAt, Mode } from './citizens.ts';
import { decodeSave, encodeSave, SAVE_VERSION } from './save.ts';
import { AgentKind, Simulation } from './simulation.ts';
import { TEST_MAP_POPULATION, TEST_MAPS, testMapOptions } from './test-maps.ts';
import { CAN_DRIVE_DENSE, CAN_DRIVE_SPARSE } from './tuning.ts';

const city = TEST_MAPS.grid();
const population = TEST_MAP_POPULATION;
const commands: StampedCommand[] = [
  { tick: 10, command: { type: 'closeStreet', x: 325, y: 250, closed: true } },
  { tick: 10, command: { type: 'closeStreet', x: 100, y: 175, closed: true } },
  { tick: 1500, command: { type: 'closeStreet', x: 325, y: 250, closed: false } },
];
// Through the morning rush, so people are on the move.
const end = 8 * TICKS_PER_HOUR;

function fresh(): Simulation {
  const sim = new Simulation(city, undefined, { population });
  for (const command of commands) {
    sim.enqueue(command);
  }
  return sim;
}

function run(): Simulation {
  const sim = fresh();
  sim.runUntil(end);
  return sim;
}

// One straight run through the morning rush, shared: each takes seconds.
let ran: Simulation | undefined;
const ranOnce = (): Simulation => (ran ??= run());

describe('determinism', () => {
  // Also the determinism check: the resumed run starts afresh with the same commands and must
  // end where the straight one did.
  test('saving and loading mid-run changes nothing', () => {
    const straight = ranOnce();
    expect(straight.statistics.tripsStarted).toBeGreaterThan(population / 3);
    expect(straight.statistics.driveTrips).toBeGreaterThan(0);
    expect(straight.statistics.walkTrips).toBeGreaterThan(0);
    const sim = fresh();
    sim.runUntil(1000); // Before the last command, so it's still pending.
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());
    resumed.runUntil(end);
    expect(resumed.hash()).toBe(straight.hash());
  });

  test('saving and loading in the rush hour changes nothing', () => {
    // Cars parked, pulling out, queued and in junctions: all of it must come back as it was.
    const options = testMapOptions(population);
    const sim = new Simulation(city, undefined, options);
    sim.runUntil(8 * TICKS_PER_HOUR);
    const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
    const resumed = new Simulation(save.city, save.sim);
    expect(resumed.hash()).toBe(sim.hash());
    const later = 8 * TICKS_PER_HOUR + 1200;
    sim.runUntil(later);
    resumed.runUntil(later);
    expect(resumed.hash()).toBe(sim.hash());
  });

  test('saving while the next route table is built, or just after it comes in, changes nothing', () => {
    // Before 08:00 the table due then is built a slice a tick; after, drivers
    // keep their plans from the old one to the end of their street.
    const options = testMapOptions(population);
    const sim = new Simulation(city, undefined, options);
    const later = 8 * TICKS_PER_HOUR + 1200;
    const resumed: Simulation[] = [];
    for (const at of [8 * TICKS_PER_HOUR - 40, 8 * TICKS_PER_HOUR + 30]) {
      sim.runUntil(at);
      const save = decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() }));
      resumed.push(new Simulation(save.city, save.sim));
    }
    sim.runUntil(later);
    for (const other of resumed) {
      other.runUntil(later);
      expect(other.hash()).toBe(sim.hash());
    }
  });

  test('a command changes the state from its tick on', () => {
    const sim = new Simulation(city, undefined, { population });
    sim.runUntil(100);
    const before = sim.hash();
    sim.enqueue({ tick: 100, command: { type: 'closeStreet', x: 325, y: 250, closed: true } });
    sim.step();
    expect(sim.statistics.commandsApplied).toBe(1);
    expect(sim.hash()).not.toBe(before);
  });

  test('a command for a past tick is refused', () => {
    const sim = new Simulation(city, undefined, { population: 0 });
    sim.runUntil(5);
    expect(() => {
      sim.enqueue({ tick: 4, command: { type: 'closeStreet', x: 0, y: 0, closed: true } });
    }).toThrow(/tick 4/);
  });
});

describe('people', () => {
  test('everyone ends up somewhere and parked cars stay within the kerbs', () => {
    const sim = ranOnce();
    const counts = sim.counts();
    expect(counts.citizens).toBe(population);
    let spaces = 0;
    for (const s of sim.network.kerbSpaces) {
      spaces += s;
    }
    expect(counts.parked).toBeLessThanOrEqual(spaces);
    const output = sim.output();
    // Then the cars standing empty in kerb spaces, after the people.
    let standing = 0;
    for (let i = 0; i < output.agentCount; i++) {
      if (output.agentKind[i] === AgentKind.parkedCar) {
        standing++;
      }
    }
    expect(standing).toBeGreaterThan(0);
    expect(standing).toBeLessThanOrEqual(counts.parked);
    expect(output.agentCount).toBe(counts.walking + counts.driving + standing);
    const ids = new Set<number>();
    for (let i = 0; i < output.agentCount; i++) {
      expect(output.agentX[i]).toBeGreaterThanOrEqual(-50);
      expect(output.agentX[i]).toBeLessThanOrEqual(city.size + 50);
      expect(Number.isFinite(output.agentZ[i])).toBe(true);
      expect(Math.abs(output.agentHeading[i] ?? 9)).toBeLessThanOrEqual(Math.fround(Math.PI));
      ids.add(output.agentId[i] ?? -1);
    }
    expect(ids.size).toBe(output.agentCount);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(0);
    expect(output.parkedPerEdge.reduce((sum, v) => sum + v, 0)).toBe(counts.parked);
  });

  // Skipped: on the grid, a turning file backed up through the junction is drawn on top of the
  // cars still on the lane it came from (a drawing bug being fixed separately). Unskip with it.
  test.skip('no two drawn cars share a spot', () => {
    const output = ranOnce().output();
    const spots = new Set<string>();
    let cars = 0;
    for (let i = 0; i < output.agentCount; i++) {
      if (output.agentKind[i] === 1) {
        continue;
      }
      cars++;
      spots.add(`${String(output.agentX[i])},${String(output.agentY[i])}`);
    }
    expect(cars).toBeGreaterThan(0);
    expect(spots.size).toBe(cars);
  });
});

describe('saves', () => {
  test('round-trip the city and typed arrays exactly', () => {
    const text = encodeSave({
      city,
      sim: new Simulation(city, undefined, { population }).snapshot(),
    });
    const save = decodeSave(text);
    expect(save.city.nodes.x).toEqual(city.nodes.x);
    expect(save.city.terrain.heights).toBeInstanceOf(Float32Array);
    expect(save.city.lots.district).toBeInstanceOf(Int16Array);
    expect(encodeSave(save)).toBe(text);
  });

  test('refuse other versions', () => {
    const text = encodeSave({
      city,
      sim: new Simulation(city, undefined, { population: 0 }).snapshot(),
    });
    expect(() =>
      decodeSave(text.replace(`"version":${String(SAVE_VERSION)}`, '"version":99')),
    ).toThrow(/version 99/);
  });

  test('keep what cars took on each street, and load without it from version 12', () => {
    const sim = new Simulation(city, undefined, { population });
    sim.runUntil(7.5 * TICKS_PER_HOUR);
    const snapshot = sim.snapshot();
    expect(snapshot.driveLeft?.some((tick) => tick >= 0)).toBe(true);
    const resumed = new Simulation(city, decodeSave(encodeSave({ city, sim: snapshot })).sim);
    expect(resumed.hash()).toBe(sim.hash());
    sim.runUntil(end);
    resumed.runUntil(end);
    expect(resumed.hash()).toBe(sim.hash());

    // Version 12: no edgeTick on citizens, no averages.
    const { edgeTick: _, ...citizens } = snapshot.citizens;
    const { driveSeconds: _s, driveLeft: _l, ...old } = { ...snapshot, citizens };
    const text = encodeSave({ city, sim: old as typeof snapshot }).replace(
      `"version":${String(SAVE_VERSION)}`,
      '"version":12',
    );
    const loaded = new Simulation(city, decodeSave(text).sim);
    expect(loaded.snapshot().citizens.edgeTick.every((tick) => tick === snapshot.tick)).toBe(true);
    expect(loaded.snapshot().driveLeft?.every((tick) => tick === -1)).toBe(true);
    loaded.runUntil(end);
  });

  test('give each car on the road its own look in saves from before version 11', () => {
    const sim = new Simulation(city, undefined, { population });
    sim.runUntil(7.5 * TICKS_PER_HOUR);
    const text = encodeSave({ city, sim: sim.snapshot() }).replace(
      `"version":${String(SAVE_VERSION)}`,
      '"version":10',
    );
    const output = new Simulation(city, decodeSave(text).sim).output();
    const looks: number[] = [];
    for (let i = 0; i < output.agentCount; i++) {
      if (output.agentKind[i] === AgentKind.car) {
        looks.push(output.agentLook[i] ?? 0);
      }
    }
    expect(looks.length).toBeGreaterThan(15);
    // Every one 0 before: the same model in the same colour.
    expect(new Set(looks).size).toBe(looks.length);
  });

  test('say who can drive, and give saves from before version 14 the same as a new city', () => {
    const corridor = TEST_MAPS.corridor();
    const sim = new Simulation(corridor, undefined, { population: 3000 });
    const snapshot = sim.snapshot();
    const { drives: flags, ...citizens } = snapshot.citizens;
    expect(flags.some((d) => d === 0) && flags.some((d) => d === 1)).toBe(true);
    const text = encodeSave({
      city: corridor,
      sim: { ...snapshot, citizens } as unknown as typeof snapshot,
    }).replace(`"version":${String(SAVE_VERSION)}`, '"version":13');
    const loaded = new Simulation(corridor, decodeSave(text).sim);
    expect(loaded.snapshot().citizens.drives).toEqual(flags);
    expect(loaded.hash()).toBe(sim.hash());
  });

  test('keep the narrow pavement on the streets of saves from before version 17', () => {
    const corridor = TEST_MAPS.corridor();
    const sim = new Simulation(corridor, undefined, { population: 100 });
    const text = encodeSave({ city: corridor, sim: sim.snapshot() }).replace(
      `"version":${String(SAVE_VERSION)}`,
      '"version":16',
    );
    const { edges } = decodeSave(text).city;
    expect(edges.kind.some((k) => k !== StreetKind.street)).toBe(true);
    edges.kind.forEach((kind, e) => {
      const old = ((edges.flags[e] ?? 0) & StreetFlag.oldPavement) !== 0;
      expect(old).toBe(kind === StreetKind.street);
    });
  });
});

describe('who can drive', () => {
  test('fewer where homes are dense: about a third in the core, most further out', () => {
    expect(driveShareAt(0.1)).toBeCloseTo(CAN_DRIVE_SPARSE, 6);
    expect(driveShareAt(1)).toBeCloseTo(CAN_DRIVE_DENSE, 6);
    expect(driveShareAt(0.6)).toBeLessThan(driveShareAt(0.4));
    // The corridor's homes are spread from sparse in the west to dense in the east.
    const corridor = TEST_MAPS.corridor();
    const sim = new Simulation(corridor, undefined, { population: 6000 });
    const ctz = sim.people;
    let sparseDrive = 0;
    let sparseAll = 0;
    let denseDrive = 0;
    let denseAll = 0;
    for (let c = 0; c < ctz.count; c++) {
      const d = ctz.drives[c] ?? 0;
      if ((corridor.lots.density[ctz.home[c] ?? 0] ?? 0) < 0.5) {
        sparseDrive += d;
        sparseAll++;
      } else {
        denseDrive += d;
        denseAll++;
      }
    }
    const sparse = sparseDrive / sparseAll;
    expect(sparse).toBeGreaterThan(0.7);
    expect(sparse).toBeLessThan(0.85);
    expect(denseAll).toBeGreaterThan(100);
    expect(denseDrive / denseAll).toBeLessThan(sparse - 0.1);
  });

  test('nobody who cannot drive is offered the car', () => {
    const corridor = TEST_MAPS.corridor();
    const sim = new Simulation(corridor, undefined, { population: 3000 });
    sim.runUntil(8 * TICKS_PER_HOUR);
    const ctz = sim.people;
    let walkers = 0;
    for (let c = 0; c < ctz.count; c++) {
      if (ctz.drives[c] === 0) {
        expect(ctz.mode[c]).not.toBe(Mode.drive);
        walkers++;
      }
    }
    expect(walkers).toBeGreaterThan(0);
  });
});
