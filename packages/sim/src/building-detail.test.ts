import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { Activity, Phase } from './citizens.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAP_POPULATION, TEST_MAPS } from './test-maps.ts';

describe('buildingDetail', () => {
  test('counts a building’s residents, workers and who’s in, as the citizens have them', () => {
    const sim = new Simulation(TEST_MAPS.grid(), undefined, { population: TEST_MAP_POPULATION });
    sim.runUntil(Math.round(10 * TICKS_PER_HOUR));
    const snap = sim.snapshot().citizens;
    const lots = sim.city.lots.block.length;
    let residents = 0;
    let workers = 0;
    let inside = 0;
    for (let lot = 0; lot < lots; lot++) {
      const d = sim.buildingDetail(lot);
      expect(d).toBeDefined();
      if (d === undefined) {
        continue;
      }
      residents += d.residents;
      workers += d.workers;
      inside += d.inside.reduce((a, b) => a + b, 0);
      expect(d.employed + d.pupils).toBeLessThanOrEqual(d.residents);
      expect(d.drivers).toBeLessThanOrEqual(d.residents);
      expect(d.someResidents.length).toBe(Math.min(d.residents, 12));
      for (const p of d.someResidents) {
        expect(snap.home[p.citizen]).toBe(lot);
      }
      for (const p of d.someInside) {
        expect(snap.lot[p.citizen]).toBe(lot);
        expect(p.phase).toBe(Phase.at);
      }
      // Each commute mix adds up to the people in it.
      const sum = (m: readonly number[]) => m.reduce((a, b) => a + b, 0);
      expect(sum(d.residentCommute)).toBeCloseTo(d.employed + d.pupils, 6);
      expect(sum(d.workerCommute)).toBeCloseTo(d.workers, 6);
    }
    let atLots = 0;
    let working = 0;
    for (let c = 0; c < snap.count; c++) {
      if (snap.phase[c] === Phase.at) {
        atLots++;
      }
      if ((snap.work[c] ?? -1) >= 0) {
        working++;
      }
    }
    expect(residents).toBe(snap.count);
    expect(workers).toBe(working);
    expect(inside).toBe(atLots);
    // Mid-morning, someone is at work.
    const atWork = Array.from(
      { length: lots },
      (_, l) => sim.buildingDetail(l)?.inside[Activity.work] ?? 0,
    );
    expect(atWork.some((n) => n > 0)).toBe(true);
    expect(sim.buildingDetail(-1)).toBeUndefined();
    expect(sim.buildingDetail(lots)).toBeUndefined();
  });
});
