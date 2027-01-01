import type { City } from '@neon-transit/core';
import { StreetFlag } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { decodeSave, encodeSave, SAVE_VERSION } from './save.ts';
import type { SimSnapshot } from './simulation.ts';
import { Simulation } from './simulation.ts';
import { tinyCity } from './test-city.ts';
import { BusMode, allocateBuses } from './transit.ts';
import { BUS_COST, BUS_RESALE } from './tuning.ts';

/** A straight street east along y = 60 in six 150 m blocks, with two yards big enough for a depot (each two lots side by side), and a small lot that isn't. */
function street(): City {
  const nodes: [number, number, number][] = Array.from({ length: 7 }, (_, i) => [
    75 + 150 * i,
    60,
    0,
  ]);
  return tinyCity(
    nodes,
    Array.from({ length: 6 }, (_, i) => ({ from: i, to: i + 1 })),
    [
      { x: 435, y: 10, front: 2, uses: { industry: 5 }, side: 30, sideY: 70 },
      { x: 250, y: 30, front: 1, uses: { industry: 5 }, side: 12 },
      { x: 735, y: 10, front: 4, uses: { industry: 5 }, side: 30, sideY: 70 },
      // The neighbours the two yards take with them now.
      { x: 465, y: 10, front: 2, uses: { industry: 5 }, side: 30, sideY: 70 },
      { x: 765, y: 10, front: 4, uses: { industry: 5 }, side: 30, sideY: 70 },
    ],
  );
}

/**
 * A save as version 15 wrote it: depots on lots 0 (three buses: one parked, one driving out,
 * one in the yard), 1 (too small now: two parked buses, and the line's home) and 2, a line
 * between two stops.
 */
function oldSave(): { text: string; city: City; money: number } {
  const city = street();
  const sim = new Simulation(city, undefined, { population: 0 });
  for (const command of [
    { type: 'placeStop', x: 150, y: 62, side: -1 },
    { type: 'placeStop', x: 900, y: 62, side: -1 },
    { type: 'createLine', stops: [0, 1] },
  ] as const) {
    sim.enqueue({ tick: sim.tick, command });
  }
  sim.step();
  const snapshot: SimSnapshot = sim.snapshot();
  const buses = allocateBuses(5);
  const owners = [0, 0, 0, 1, 1];
  const modes = [BusMode.depot, BusMode.out, BusMode.back, BusMode.depot, BusMode.depot];
  owners.forEach((depot, i) => {
    buses.id[i] = i;
    buses.depot[i] = depot;
    buses.mode[i] = modes[i] ?? BusMode.depot;
    buses.line[i] = i === 1 ? 0 : -1;
    buses.condition[i] = 1;
  });
  buses.count = 5;
  const fronts = [2, 1, 4];
  const old = {
    ...snapshot,
    transit: {
      ...snapshot.transit,
      buses,
      nextBusId: 5,
      nextDepotId: 3,
      lines: snapshot.transit.lines.map((l) => ({ ...l, depot: 1 })),
      depots: [0, 1, 2].map((id) => ({ id, lot: id, edge: fronts[id], spaces: 20 })),
    },
  } as unknown as SimSnapshot;
  const text = encodeSave({ city, sim: old }).replace(
    `"version":${String(SAVE_VERSION)}`,
    '"version":15',
  );
  return { text, city, money: snapshot.transit.money };
}

describe('saves from before depots had roads', () => {
  test('each depot gets its road, one after the other', () => {
    const { text, city } = oldSave();
    const save = decodeSave(text);
    const depots = save.sim.transit.depots;
    expect(depots.map((d) => d.id)).toEqual([0, 2]);
    // Two depots, each a junction and an access road: two nodes and two edges.
    expect(save.city.nodes.x.length).toBe(city.nodes.x.length + 4);
    expect(save.city.edges.from.length).toBe(city.edges.from.length + 4);
    for (const d of depots) {
      expect((save.city.edges.flags[d.road] ?? 0) & StreetFlag.depot).toBe(StreetFlag.depot);
    }
  });

  test('buses out or in the yard are parked in their depots', () => {
    const { buses, trips } = decodeSave(oldSave().text).sim.transit;
    expect(trips).toEqual([]);
    expect(buses.count).toBe(3);
    for (let i = 0; i < buses.count; i++) {
      expect(buses.depot[i]).toBe(0);
      expect(buses.mode[i]).toBe(BusMode.depot);
      expect(buses.line[i]).toBe(-1);
    }
  });

  test("a depot that doesn't fit is closed: its buses sold, its lines moved", () => {
    const { text, money } = oldSave();
    const { sim } = decodeSave(text);
    expect(sim.transit.money).toBe(money + 2 * BUS_COST * BUS_RESALE);
    expect(sim.transit.lines.map((l) => l.depot)).toEqual([0]);
  });

  test('the migrated save runs, and sends buses out along the roads', () => {
    const save = decodeSave(oldSave().text);
    const sim = new Simulation(save.city, save.sim);
    sim.runUntil(sim.tick + 20 * 60 * 10);
    const out = sim.output();
    expect(out.transit.depots.map((d) => d.id)).toEqual([0, 2]);
    expect(out.busCount).toBeGreaterThan(0);
  });
});
