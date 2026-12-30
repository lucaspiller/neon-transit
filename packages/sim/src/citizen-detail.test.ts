import { TICKS_PER_HOUR } from '@neon-transit/core';
import { describe, expect, test } from 'vitest';
import { journeyBreakdown, journeyCosts, modeShares } from './choice.ts';
import { Job, Phase } from './citizens.ts';
import { Simulation } from './simulation.ts';
import { TEST_MAPS, testMapOptions } from './test-maps.ts';
import { boardCost } from './transit.ts';
import {
  BOARD_PENALTY,
  CAR_FIXED_COST,
  MAX_CHANGE_DISTANCE,
  RHYTHM,
  SECONDS_PER_CREDIT,
  WAIT_WEIGHT,
} from './tuning.ts';

/**
 * The grid with a line along its avenue (y = 250): east from its west end
 * to the boulevard on one kerb, back on the other, every 3 game minutes.
 */
function gridWithLine(): Simulation {
  const sim = new Simulation(TEST_MAPS.grid(), undefined, testMapOptions());
  const commands = [
    { type: 'placeStop', x: 140, y: 250, side: 1 },
    { type: 'placeStop', x: 325, y: 250, side: 1 },
    { type: 'placeStop', x: 510, y: 250, side: 1 },
    { type: 'placeStop', x: 510, y: 250, side: -1 },
    { type: 'placeStop', x: 325, y: 250, side: -1 },
    { type: 'placeStop', x: 140, y: 250, side: -1 },
    { type: 'placeDepot', x: 175, y: 250 },
    { type: 'buyBuses', depot: 0, count: 4 },
    { type: 'createLine', stops: [0, 1, 2, 3, 4, 5] },
    { type: 'setLineHeadway', line: 0, headway: 100 },
  ] as const;
  commands.forEach((command, i) => {
    sim.enqueue({ tick: 1 + i, command });
  });
  return sim;
}

// One run to rush hour, shared.
let ran: Simulation | undefined;
function atRush(): Simulation {
  if (ran === undefined) {
    ran = gridWithLine();
    ran.runUntil(Math.round(8 * TICKS_PER_HOUR));
  }
  return ran;
}

describe('journey breakdown', () => {
  test('its parts add up to the costs the choice uses, and its chances are the choice’s', () => {
    const sim = atRush();
    const table = sim.routeTable;
    const zones = sim.zones;
    let withBus = 0;
    const lots = zones.lotZone.length;
    for (let a = 0; a < lots; a += 3) {
      for (let b = 1; b < lots; b += 5) {
        const costs = journeyCosts(table, zones, a, b, 2.75);
        const parts = journeyBreakdown(table, zones, a, b, 2.75);
        expect(parts.shares).toEqual(modeShares(costs));
        for (const shape of ['walk', 'drive', 'bus'] as const) {
          const p = parts[shape];
          if (costs[shape] === Infinity) {
            expect(p.total).toBe(Infinity);
            continue;
          }
          expect(p.total).toBeCloseTo(costs[shape], 1);
          expect(p.walking + p.waiting + p.moving + p.fixed + p.fare + p.parking).toBeCloseTo(
            p.total,
            6,
          );
        }
        if (parts.drive.total !== Infinity) {
          expect(parts.drive.fixed).toBe(CAR_FIXED_COST);
        }
        if (parts.bus.total !== Infinity) {
          withBus++;
          const n = parts.rides.length;
          expect(n).toBeGreaterThan(0);
          expect(parts.bus.fixed).toBeCloseTo(n * BOARD_PENALTY, 6);
          expect(parts.bus.fare).toBeCloseTo(n * 2 * SECONDS_PER_CREDIT, 6);
          expect(parts.bus.moving).toBeGreaterThan(0);
          // Each ride is on the line, from where the last one got off or a stop a short walk away.
          const stops = sim.output().transit.stops;
          const at = (id: number | undefined) => stops.find((s) => s.id === id);
          for (let k = 0; k < n; k++) {
            expect(parts.rides[k]?.line).toBe(0);
            if (k > 0) {
              const a = at(parts.rides[k]?.from);
              const b = at(parts.rides[k - 1]?.to);
              expect(a !== undefined && b !== undefined).toBe(true);
              expect(
                Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.y ?? 0) - (b?.y ?? 0)),
              ).toBeLessThanOrEqual(MAX_CHANGE_DISTANCE);
            }
          }
        }
      }
    }
    expect(withBus).toBeGreaterThan(0);
  });

  test('the wait is half the headway, weighted, and boarding costs what boardCost says', () => {
    const sim = atRush();
    const table = sim.routeTable;
    const line = table.transit.lines[0];
    expect(line).toBeDefined();
    if (line === undefined) {
      return;
    }
    const zones = sim.zones;
    for (let a = 0; a < zones.lotZone.length; a++) {
      for (let b = 0; b < zones.lotZone.length; b++) {
        const parts = journeyBreakdown(table, zones, a, b, 2.75);
        if (parts.rides.length === 1) {
          expect(parts.bus.waiting).toBeCloseTo(WAIT_WEIGHT * (line.headway / 2), 4);
          expect(parts.bus.waiting + parts.bus.fare + parts.bus.fixed).toBeCloseTo(
            boardCost(line),
            4,
          );
          return;
        }
      }
    }
    throw new Error('no journey with one ride');
  });

  test('within one zone it is a walk straight there', () => {
    const sim = atRush();
    const zones = sim.zones;
    let a = 0;
    let b = 1;
    while (zones.lotZone[a] !== zones.lotZone[b]) {
      b++;
      if (b >= zones.lotZone.length) {
        a++;
        b = a + 1;
      }
    }
    const parts = journeyBreakdown(sim.routeTable, zones, a, b);
    expect(parts.direct).toBe(true);
    expect(parts.shares).toEqual([1, 0, 0]);
    expect(parts.drive.total).toBe(Infinity);
    expect(parts.walk.total).toBe(parts.walk.walking);
  });
});

describe('citizen detail', () => {
  test('reads where someone lives, works and is going, and prices their trip', () => {
    const sim = atRush();
    const seen = new Set<number>();
    for (let c = 0; c < sim.population; c++) {
      const d = sim.citizenDetail(c);
      expect(d).toBeDefined();
      if (d === undefined) {
        continue;
      }
      seen.add(d.phase);
      expect(d.citizen).toBe(c);
      expect(d.today).toBe(0);
      if (d.work >= 0 && d.job === Job.office) {
        expect(d.hours).toEqual({ start: RHYTHM.officeIn, end: RHYTHM.officeOut });
      }
      if (d.work < 0) {
        expect(d.hours).toBeNull();
      }
      if (d.lot === d.dest) {
        expect(d.journey).toBeNull();
      } else {
        expect(d.journey?.shares.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 6);
      }
      if (d.phase === Phase.wait) {
        expect(d.line).toBe(0);
        expect(d.stop).toBeGreaterThanOrEqual(0);
      }
      if (d.phase === Phase.ride) {
        expect(sim.ridersOn(d.bus).some((r) => r.citizen === c)).toBe(true);
      }
    }
    // The morning has people at home or work, walking and driving.
    expect(seen.has(Phase.at)).toBe(true);
    expect(seen.has(Phase.drive)).toBe(true);
    expect(sim.citizenDetail(-1)).toBeUndefined();
    expect(sim.citizenDetail(sim.population)).toBeUndefined();
  });

  test('asking changes nothing', () => {
    const a = gridWithLine();
    const b = gridWithLine();
    a.runUntil(Math.round(7.5 * TICKS_PER_HOUR));
    b.runUntil(Math.round(7.5 * TICKS_PER_HOUR));
    for (let c = 0; c < a.population; c += 7) {
      a.citizenDetail(c);
    }
    expect(a.hash()).toBe(b.hash());
  });
});
