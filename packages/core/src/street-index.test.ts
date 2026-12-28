import { describe, expect, it } from 'vitest';
import type { City } from './city.ts';
import { LANE_CHANGE, laneAt, StreetIndex, stopDirected, stopSide } from './street-index.ts';

/** A 3-edge city: a horizontal street, a vertical one and a long diagonal. */
const city: Pick<City, 'size' | 'nodes' | 'edges'> = {
  size: 1000,
  nodes: {
    x: Float64Array.from([100, 400, 400, 900, 120]),
    y: Float64Array.from([100, 100, 500, 980, 900]),
    z: new Float64Array(5),
  },
  edges: {
    from: Int32Array.from([0, 1, 4]),
    to: Int32Array.from([1, 2, 3]),
    kind: new Uint8Array(3),
    flags: new Uint8Array(3),
  },
};

/** Every edge, the slow way, for comparison. */
function brute(px: number, py: number): { edge: number; distance: number } {
  let best = { edge: -1, distance: Infinity };
  for (let e = 0; e < 3; e++) {
    const a = city.edges.from[e] ?? 0;
    const b = city.edges.to[e] ?? 0;
    const ax = city.nodes.x[a] ?? 0;
    const ay = city.nodes.y[a] ?? 0;
    const dx = (city.nodes.x[b] ?? 0) - ax;
    const dy = (city.nodes.y[b] ?? 0) - ay;
    const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    const distance = Math.hypot(px - ax - dx * t, py - ay - dy * t);
    if (distance < best.distance) {
      best = { edge: e, distance };
    }
  }
  return best;
}

describe('StreetIndex', () => {
  const index = new StreetIndex(city);

  it('finds the nearest point on the nearest street', () => {
    const hit = index.nearest(250, 110, 30);
    expect(hit?.edge).toBe(0);
    expect(hit?.t).toBeCloseTo(0.5);
    expect(hit?.y).toBeCloseTo(100);
    expect(hit?.distance).toBeCloseTo(10);
  });

  it('returns nothing beyond the radius', () => {
    expect(index.nearest(250, 160, 30)).toBeUndefined();
  });

  it('agrees with checking every edge, anywhere in the city', () => {
    for (let i = 0; i < 2000; i++) {
      const px = (i * 7919) % 1000;
      const py = (i * 104729) % 1000;
      const want = brute(px, py);
      const hit = index.nearest(px, py, 120);
      if (want.distance > 120) {
        expect(hit).toBeUndefined();
      } else {
        expect(hit?.distance).toBeCloseTo(want.distance, 6);
      }
    }
  });

  it('skips edges the filter rejects', () => {
    expect(index.nearest(400, 110, 30, (e) => e !== 0)?.edge).toBe(1);
  });
});

describe('stopSide', () => {
  // One street from (0, 0) east to (100, 0); y points north.
  const street = {
    nodes: { x: new Float64Array([0, 100]), y: new Float64Array([0, 0]) },
    edges: { from: new Int32Array([0]), to: new Int32Array([1]) },
  } as unknown as Pick<City, 'nodes' | 'edges'>;

  it('south of an eastbound street is its right kerb, north its left, the line itself left', () => {
    expect(stopSide(street, 0, 50, -5)).toBe(1);
    expect(stopSide(street, 0, 50, 5)).toBe(-1);
    expect(stopSide(street, 0, 50, 0)).toBe(-1);
    expect(stopDirected(0, 1)).toBe(0);
    expect(stopDirected(0, -1)).toBe(1);
  });
});

describe('laneAt', () => {
  it('keeps the entry lane, then moves to the exit lane over the last stretch', () => {
    expect(laneAt(4.6, 1.8, 0, 200)).toBe(4.6);
    expect(laneAt(4.6, 1.8, 200 - LANE_CHANGE, 200)).toBe(4.6);
    expect(laneAt(4.6, 1.8, 200 - LANE_CHANGE / 2, 200)).toBeCloseTo(3.2, 5);
    expect(laneAt(4.6, 1.8, 200, 200)).toBeCloseTo(1.8, 5);
    // Shorter than the stretch: across the whole edge.
    expect(laneAt(4, 2, 10, 20)).toBeCloseTo(3, 5);
  });
});
