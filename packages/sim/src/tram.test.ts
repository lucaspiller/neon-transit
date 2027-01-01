import type { City } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import type { Command } from './commands.ts';
import { decodeSave, encodeSave } from './save.ts';
import { Simulation } from './simulation.ts';
import { BusMode } from './transit.ts';
import { tinyCity } from './test-city.ts';
import { BUS_TOP_SPEED, TRAM_CAPACITY, TRAM_CARS, TRAM_COST, TRAM_TOP_SPEED } from './tuning.ts';

/**
 * A 400 m square of streets, anticlockwise: edge 0 east along y = 100,
 * 1 north along x = 500, 2 west along y = 500, 3 south along x = 100.
 * Homes along the south side and a lot inside the north street big enough for a depot.
 */
function square(): City {
  return tinyCity(
    [
      [100, 100],
      [500, 100],
      [500, 500],
      [100, 500],
    ],
    [
      { from: 0, to: 1, kind: 2 },
      { from: 1, to: 2, kind: 2 },
      { from: 2, to: 3, kind: 2 },
      { from: 3, to: 0, kind: 2 },
    ],
    [
      { x: 200, y: 130, front: 0, uses: { homes: 10 } },
      { x: 300, y: 470, front: 2, uses: { homes: 10 } },
      { x: 300, y: 155, front: 0, uses: { industry: 5 }, side: 50, sideY: 60 },
    ],
  );
}

function run(sim: Simulation, commands: readonly Command[]): void {
  for (const command of commands) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.step();
}

/** The avenue's outer forward lane (Road Lab lane 3 of 4) round the square, linked at each corner. */
const LOOP: Command[] = [0, 1, 2, 3].map((e) => ({
  type: 'linkTrack',
  from: { road: e, lane: 3, t: 1 },
  to: { road: (e + 1) % 4, lane: 3, t: 0 },
}));

/** Stops on the right of travel (side 1) on the south and north streets. */
const STOPS: Command[] = [
  { type: 'placeStop', x: 200, y: 104, side: 1 },
  { type: 'placeStop', x: 300, y: 496, side: 1 },
];

function tramLine(): Simulation {
  const sim = new Simulation(square(), undefined, { population: 0 });
  run(sim, [
    ...LOOP,
    ...STOPS,
    { type: 'placeDepot', x: 300, y: 140, mode: 'tram' },
    { type: 'createLine', stops: [0, 1], mode: 'tram' },
    { type: 'buyBuses', depot: 0, count: 1 },
  ]);
  return sim;
}

describe('tram track', () => {
  test('is laid one lane at a time, and links join lanes through a junction', () => {
    const sim = new Simulation(square(), undefined, { population: 0 });
    const before = sim.output().economy.money;
    run(sim, [{ type: 'layTrack', road: 0, lane: 3 }]);
    let track = sim.output().transit.track;
    expect(track.lanes).toEqual([{ road: 0, lane: 3 }]);
    expect(track.links).toEqual([]);
    expect(sim.output().economy.money).toBeLessThan(before);
    run(sim, LOOP);
    expect(sim.output().notices).toEqual([]);
    track = sim.output().transit.track;
    expect(track.lanes).toHaveLength(4);
    expect(track.links).toHaveLength(4);
  });

  test('a link that turns back into its own street is refused', () => {
    const sim = new Simulation(square(), undefined, { population: 0 });
    run(sim, [
      { type: 'linkTrack', from: { road: 0, lane: 3, t: 1 }, to: { road: 0, lane: 0, t: 1 } },
    ]);
    expect(sim.output().notices).toHaveLength(1);
    expect(sim.output().transit.track.links).toEqual([]);
  });

  test('a tram line needs linked track joining its stops, and a tram depot on the track', () => {
    const sim = new Simulation(square(), undefined, { population: 0 });
    run(sim, [...STOPS, { type: 'createLine', stops: [0, 1], mode: 'tram' }]);
    expect(sim.output().transit.lines).toEqual([]);
    run(sim, [...LOOP, { type: 'createLine', stops: [0, 1], mode: 'tram' }]);
    expect(sim.output().transit.lines[0]?.mode).toBe('tram');
    expect(sim.output().transit.lines[0]?.depot).toBe(-1);
    run(sim, [{ type: 'placeDepot', x: 300, y: 140, mode: 'tram' }]);
    expect(sim.output().transit.lines[0]?.depot).toBe(0);
    // Its road has track of its own, linked to the street's.
    const road = sim.output().transit.depots[0]?.road;
    expect(sim.output().transit.track.lanes.filter((l) => l.road === road)).toHaveLength(2);
  });

  test('a tram depot on a street with no track lays its middle lane each way, and charges for it', () => {
    const sim = new Simulation(square(), undefined, { population: 0 });
    const money = sim.output().economy.money;
    run(sim, [{ type: 'placeDepot', x: 300, y: 140, mode: 'tram' }]);
    const { depots, track } = sim.output().transit;
    expect(depots).toHaveLength(1);
    const road = depots[0]?.road;
    // The avenue's middle two (lanes 1 and 2 of 4), split in two by the junction, and the road's two.
    expect(
      track.lanes
        .filter((l) => l.road !== road)
        .map((l) => l.lane)
        .sort((a, b) => a - b),
    ).toEqual([1, 1, 2, 2]);
    expect(track.lanes.filter((l) => l.road === road)).toHaveLength(2);
    // Dearer than the same depot where the track is laid already.
    const laid = new Simulation(square(), undefined, { population: 0 });
    run(laid, [...LOOP]);
    const before = laid.output().economy.money;
    run(laid, [{ type: 'placeDepot', x: 300, y: 140, mode: 'tram' }]);
    expect(money - sim.output().economy.money).toBeGreaterThan(
      before - laid.output().economy.money,
    );
  });

  test("a bus depot won't do for a tram line", () => {
    const sim = new Simulation(square(), undefined, { population: 0 });
    run(sim, [...LOOP, ...STOPS, { type: 'createLine', stops: [0, 1], mode: 'tram' }]);
    run(sim, [{ type: 'placeDepot', x: 300, y: 140 }]);
    expect(sim.output().transit.depots).toHaveLength(1);
    expect(sim.output().transit.lines[0]?.depot).toBe(-1);
  });

  test('track a tram line runs on cannot be taken up', () => {
    const sim = tramLine();
    run(sim, [{ type: 'removeTrack', road: 1, lane: 3 }]);
    // The four of the loop (one split in two by the depot's junction) and the depot road's two.
    expect(sim.output().transit.track.lanes).toHaveLength(7);
  });
});

describe('trams', () => {
  test('cost more than buses, carry more, and run faster', () => {
    expect(TRAM_TOP_SPEED).toBeGreaterThan(BUS_TOP_SPEED);
    const sim = new Simulation(square(), undefined, { population: 0 });
    run(sim, [...LOOP, { type: 'placeDepot', x: 300, y: 140, mode: 'tram' }]);
    const before = sim.output().economy.money;
    run(sim, [{ type: 'buyBuses', depot: 0, count: 1 }]);
    expect(before - sim.output().economy.money).toBeCloseTo(TRAM_COST, -1);
    expect(sim.output().fleetTram[0]).toBe(1);
  });

  test('run round the loop on their track, four cars bending at the corners', () => {
    const sim = tramLine();
    expect(sim.output().notices).toEqual([]);
    const corners = new Set<string>();
    let bent = 0;
    for (let i = 0; i < 4000; i++) {
      sim.step();
      const out = sim.output();
      if (out.busX.length === 0 || out.busTram[0] !== 1) {
        continue;
      }
      expect(out.busCapacity[0]).toBe(TRAM_CAPACITY);
      const x = out.busX[0] ?? 0;
      const y = out.busY[0] ?? 0;
      corners.add(`${x > 300 ? 'e' : 'w'}${y > 300 ? 'n' : 's'}`);
      const headings = Array.from({ length: TRAM_CARS }, (_, c) => out.tramCars[4 * c + 3] ?? 0);
      const turn = Math.abs(Math.sin((headings[0] ?? 0) - (headings[TRAM_CARS - 1] ?? 0)));
      if (turn > 0.3) {
        bent++;
      }
      // Cars stay coupled: the middles of neighbours about a car apart.
      for (let c = 1; c < TRAM_CARS; c++) {
        const gap = Math.hypot(
          (out.tramCars[4 * c] ?? 0) - (out.tramCars[4 * (c - 1)] ?? 0),
          (out.tramCars[4 * c + 1] ?? 0) - (out.tramCars[4 * (c - 1) + 1] ?? 0),
        );
        expect(gap).toBeLessThan(9.5);
      }
    }
    expect(corners.size).toBe(4);
    expect(bent).toBeGreaterThan(0);
  });

  test('leave their shed car by car, the cars still inside it not drawn', () => {
    const sim = tramLine();
    let seen = 0;
    let first = 0;
    let last = 0;
    for (let i = 0; i < 1200; i++) {
      sim.step();
      const out = sim.output();
      if (out.busCount === 0) {
        continue;
      }
      const hidden = out.tramInShed[0] ?? 0;
      first ||= hidden;
      last = hidden;
      seen++;
    }
    expect(seen).toBeGreaterThan(0);
    expect(first).not.toBe(0);
    expect(last).toBe(0);
  });

  test('pulling out onto the line, the back cars follow the depot road, never jumping onto the line', () => {
    // The first stop just past the depot's junction: the tram joins its line as its nose comes
    // onto the street, with the rest of it still on the depot's road.
    const sim = new Simulation(square(), undefined, { population: 0 });
    run(sim, [
      ...LOOP,
      { type: 'placeStop', x: 420, y: 104, side: 1 },
      { type: 'placeStop', x: 300, y: 496, side: 1 },
      { type: 'placeDepot', x: 300, y: 140, mode: 'tram' },
      { type: 'createLine', stops: [0, 1], mode: 'tram' },
      { type: 'buyBuses', depot: 0, count: 1 },
    ]);
    let before: Float32Array | undefined;
    let joined = false;
    let worst = 0;
    for (let i = 0; i < 1200; i++) {
      sim.step();
      const out = sim.output();
      if (out.busCount === 0) {
        continue;
      }
      joined ||= out.busMode[0] === BusMode.line;
      const cars = out.tramCars.slice(0, 4 * TRAM_CARS);
      for (let c = 0; before !== undefined && c < TRAM_CARS; c++) {
        // Cars still in the shed aren't drawn: where they'd be doesn't count.
        if (((out.tramInShed[0] ?? 0) & (1 << c)) !== 0) {
          continue;
        }
        const moved = Math.hypot(
          (cars[4 * c] ?? 0) - (before[4 * c] ?? 0),
          (cars[4 * c + 1] ?? 0) - (before[4 * c + 1] ?? 0),
        );
        worst = Math.max(worst, moved);
      }
      before = cars;
    }
    expect(joined).toBe(true);
    // A tick is 1/20 s: nothing on rails moves a metre in that.
    expect(worst).toBeLessThan(1);
  });

  test('saving and loading with a tram out changes nothing', () => {
    const sim = tramLine();
    sim.runUntil(sim.tick + 600);
    const copy = new Simulation(
      sim.city,
      decodeSave(encodeSave({ city: sim.city, sim: sim.snapshot() })).sim,
      { population: 0 },
    );
    expect(copy.output().transit.track).toEqual(sim.output().transit.track);
    sim.runUntil(sim.tick + 600);
    copy.runUntil(copy.tick + 600);
    expect(copy.hash()).toBe(sim.hash());
  });
});
