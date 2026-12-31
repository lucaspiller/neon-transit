import type { DepotView, LineView } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { gameMinutes } from '@neon-transit/core';
import {
  fleetText,
  formatHeadway,
  HEADWAY_LADDER,
  nextDepot,
  stepBaseHeadway,
  stepPeriodHeadway,
  stepProfile,
  toggleOwnPeriods,
} from './service.ts';

function line(over: Partial<LineView> = {}): LineView {
  return {
    id: 3,
    colour: 0xff00ff,
    mode: 'bus',
    stops: [0, 1],
    fare: 2,
    buses: 4,
    needs: 4,
    depot: 0,
    baseHeadway: 180,
    periods: null,
    targetHeadway: 180,
    headway: 180,
    roundTrip: 720,
    condition: 0.8,
    points: new Float32Array(0),
    edges: new Int32Array(0),
    lanes: new Float32Array(0),
    peakNeeds: 0,
    length: 0,
    visits: [],
    depotTimes: [],
    ...over,
  };
}

function depot(id: number, spares = 0): DepotView {
  return {
    id,
    lot: id,
    lots: [id],
    shed: { x: 0, y: 0, dx: 0, dy: 1, width: 30, depth: 20 },
    mode: 'bus',
    x: 0,
    y: 0,
    z: 0,
    road: 0,
    gateX: 0,
    gateY: 0,
    doorX: 0,
    doorY: 0,
    spaces: 20,
    buses: 6,
    inDepot: spares,
    spares,
    lines: [3],
  };
}

describe('headways', () => {
  const min = gameMinutes;

  test('read as game time, with 0 off', () => {
    expect(formatHeadway(min(90))).toBe('1 h 30 min');
    expect(formatHeadway(min(12))).toBe('12 min');
    expect(formatHeadway(0)).toBe('off');
    expect(formatHeadway(Infinity)).toBe('--');
  });

  test('every rung reads as the game time it was set from', () => {
    expect(HEADWAY_LADDER.map(formatHeadway)).toEqual([
      '10 min',
      '12 min',
      '15 min',
      '20 min',
      '30 min',
      '45 min',
      '1 h',
      '1 h 30 min',
      '2 h',
      '3 h',
      '4 h',
    ]);
  });

  test('the base steps along the ladder and stops at its ends', () => {
    expect(stepBaseHeadway(line({ baseHeadway: min(90) }), -1)).toEqual({
      type: 'setLineHeadway',
      line: 3,
      headway: min(60),
      periods: null,
    });
    expect(stepBaseHeadway(line({ baseHeadway: min(90) }), 2)).toMatchObject({
      headway: min(180),
    });
    expect(stepBaseHeadway(line({ baseHeadway: min(10) }), -1)).toMatchObject({
      headway: min(10),
    });
    expect(stepBaseHeadway(line({ baseHeadway: min(240) }), 1)).toMatchObject({
      headway: min(240),
    });
  });

  test('a wait between rungs snaps to the next rung the way it is stepped', () => {
    // 100 game minutes sits between 1 h 30 and 2 h.
    expect(stepBaseHeadway(line({ baseHeadway: min(100) }), 1)).toMatchObject({
      headway: min(120),
    });
    expect(stepBaseHeadway(line({ baseHeadway: min(100) }), -1)).toMatchObject({
      headway: min(90),
    });
    expect(stepBaseHeadway(line({ baseHeadway: min(500) }), -1)).toMatchObject({
      headway: min(240),
    });
  });

  test('own periods turn off below the shortest and start at it from off', () => {
    const own = line({ periods: [min(10), min(30), 0, 0] });
    expect(stepPeriodHeadway(own, 0, -1)).toMatchObject({ periods: [0, min(30), 0, 0] });
    expect(stepPeriodHeadway(own, 2, 1)).toMatchObject({ periods: [min(10), min(30), min(10), 0] });
    expect(stepPeriodHeadway(own, 1, 1)).toMatchObject({ periods: [min(10), min(45), 0, 0] });
  });

  test('going own keeps the service the profile gave, and back drops the periods', () => {
    expect(toggleOwnPeriods(line(), [1, 1.5, 2, 0])).toMatchObject({
      periods: [180, 270, 360, 0],
    });
    expect(toggleOwnPeriods(line({ periods: [1, 2, 3, 4] }), [1, 1, 1, 1])).toMatchObject({
      periods: null,
    });
  });
});

describe('depots and the profile', () => {
  test('the home depot cycles by id', () => {
    const depots = [depot(5), depot(0), depot(2)];
    expect(nextDepot(line({ depot: 0 }), depots)).toEqual({
      type: 'setLineDepot',
      line: 3,
      depot: 2,
    });
    expect(nextDepot(line({ depot: 5 }), depots)).toMatchObject({ depot: 0 });
    expect(nextDepot(line({ depot: 0 }), [depot(0)])).toBeUndefined();
  });

  test('profile factors step by a quarter, never below off', () => {
    expect(stepProfile([1, 1.5, 2, 3], 3, 1)).toEqual({
      type: 'setServiceProfile',
      factors: [1, 1.5, 2, 3.25],
    });
    expect(stepProfile([0, 1.5, 2, 3], 0, -1)).toMatchObject({ factors: [0, 1.5, 2, 3] });
  });

  test('the fleet line says when the depot is short', () => {
    expect(fleetText(line({ depot: -1 }), undefined)).toMatch(/No depot/);
    expect(fleetText(line({ needs: 6, buses: 4 }), depot(0))).toMatch(/short of buses/);
    expect(fleetText(line({ needs: 6, buses: 4 }), depot(0, 2))).toMatch(/2 spare coming/);
    expect(fleetText(line({ needs: 4, buses: 5 }), depot(0))).toBe('Needs 4, has 5, 1 extra');
  });
});
