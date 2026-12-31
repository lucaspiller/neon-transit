import { StreetKind, cityRoads, surfaceAt, toRoadLab } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { describe, expect, test } from 'vitest';
import { streetLanes } from './lanes.ts';
import { tinyCity } from './test-city.ts';
import { TEST_MAPS } from './test-maps.ts';

/** A cross: a centre node with arms east, north, west and south, 120 m each. */
function cross(kind: StreetKind) {
  const city = tinyCity(
    [
      [300, 300],
      [420, 300],
      [300, 420],
      [180, 300],
      [300, 180],
    ],
    [
      { from: 0, to: 1, kind },
      { from: 0, to: 2, kind },
      { from: 3, to: 0, kind },
      { from: 4, to: 0, kind },
    ],
    [],
  );
  return { city, lanes: streetLanes(city) };
}

describe('street lanes', () => {
  test('keep right, inside lane nearest the middle', () => {
    const { lanes } = cross(StreetKind.avenue);
    expect(lanes.lanes(0)).toBe(2);
    expect(lanes.lanes(1)).toBe(2);
    // Eastbound on edge 0 (0 → 1): right of travel is south, y smaller.
    const inner = lanes.onLane(0, 20, lanes.right(0, 0));
    const kerb = lanes.onLane(0, 20, lanes.kerb(0));
    expect(inner.y).toBeLessThan(300);
    expect(kerb.y).toBeLessThan(inner.y);
    expect(inner.heading).toBeCloseTo(0, 5);
    // Westbound back along it: north of the centre line.
    const back = lanes.onLane(1, 20, lanes.kerb(1));
    expect(back.y).toBeGreaterThan(300);
    expect(Math.abs(back.heading)).toBeCloseTo(Math.PI, 5);
  });

  test('lanes stop short of the junction and are shorter than the street', () => {
    const { lanes } = cross(StreetKind.street);
    expect(lanes.laneLength(0)).toBeLessThan(120);
    expect(lanes.laneLength(0)).toBeGreaterThan(80);
    expect(lanes.laneStart[0]).toBeGreaterThan(0);
    const start = lanes.onLane(0, 0, 0);
    expect(start.x).toBeCloseTo(300 + (lanes.laneStart[0] ?? 0), 3);
  });

  test('connectors join one lane end to the next lane start, through the junction', () => {
    const { lanes } = cross(StreetKind.avenue);
    // South arm in (4 → 0 is edge 3 forward: 6), left onto west arm out (edge 2 backward: 5).
    const into = 6;
    const out = 5;
    expect(lanes.links(into, out).length).toBeGreaterThan(0);
    const turn = lanes.turn(into, out, 0);
    const leave = lanes.right(into, turn.leave);
    const enter = lanes.right(out, turn.enter);
    const connector = lanes.connector(into, leave, out, enter);
    expect(connector.length).toBeGreaterThan(5);
    const end = lanes.onLane(into, lanes.laneLength(into), leave);
    const start = lanes.onLane(out, 0, enter);
    const first = lanes.place(into, leave, out, enter, enter, -connector.length);
    const last = lanes.place(into, leave, out, enter, enter, -1e-9);
    expect(first.x).toBeCloseTo(end.x, 3);
    expect(first.y).toBeCloseTo(end.y, 3);
    expect(last.x).toBeCloseTo(start.x, 2);
    expect(last.y).toBeCloseTo(start.y, 2);
    // Northbound turning west: a left turn, heading from north round to west
    // (each sampled from the connector's first and last chords).
    expect(Math.abs(first.heading - Math.PI / 2)).toBeLessThan(0.15);
    expect(Math.abs(Math.abs(last.heading) - Math.PI)).toBeLessThan(0.15);
  });

  test('a stop half way along is half the street in, less the lane start', () => {
    const { lanes } = cross(StreetKind.street);
    expect(lanes.alongOf(0, 0.5)).toBeCloseTo(60 - (lanes.laneStart[0] ?? 0), 5);
    expect(lanes.alongOf(1, 0.5)).toBeCloseTo((lanes.laneEnd[0] ?? 0) - 60, 5);
    const centre = lanes.centre(0, 0.5);
    expect(centre.x).toBeCloseTo(360, 3);
    expect(centre.y).toBeCloseTo(300, 3);
  });
});

describe('heights on a hill', () => {
  test('a car through a junction is given the height of the road under it', () => {
    const city = TEST_MAPS.stops();
    const lanes = streetLanes(city);
    const { network, layout } = cityRoads(city);
    const m = city.edges.from.length;
    let worst = 0;
    let spots = 0;
    for (let d = 0; d < 2 * m; d++) {
      for (let n = 0; n < 2 * m; n++) {
        if (n === d || lanes.links(d, n).length === 0) {
          continue;
        }
        const connector = lanes.turnConnector(d, n, 0);
        for (let u = 0; u < connector.length; u += 0.5) {
          const place = lanes.place(d, 0, n, 0, 0, u - connector.length, 0, connector);
          const drawn = roadField(network, layout, place.edge).at(toRoadLab(place.x, place.y));
          const given = surfaceAt(city, place.edge, place.t, place.x, place.y);
          worst = Math.max(worst, Math.abs(given - drawn));
          spots++;
        }
      }
    }
    expect(spots).toBeGreaterThan(100);
    expect(worst).toBeLessThan(0.1);
  });
});
