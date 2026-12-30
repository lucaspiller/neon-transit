import { describe, expect, test } from 'vitest';
import { Doorways } from './boarding.ts';
import type { BusOutput } from './bus-network.ts';
import { TRAM_CARS } from './tuning.ts';

/** One vehicle, id 7, heading east (+x) from (100, 50) and standing at a stop: a bus, or a tram whose cars run back west. */
function fleet(tram: boolean): BusOutput {
  const tramCars = new Float32Array(TRAM_CARS * 4);
  for (let car = 0; car < TRAM_CARS; car++) {
    tramCars[4 * car] = 100 - 4 - 8.6 * car;
    tramCars[4 * car + 1] = 50;
  }
  return {
    busCount: 1,
    busId: Int32Array.of(7),
    busX: Float32Array.of(100),
    busY: Float32Array.of(50),
    busHeading: Float32Array.of(0),
    busDwelling: Uint8Array.of(1),
    busTram: Uint8Array.of(tram ? 1 : 0),
    tramCars,
  } as unknown as BusOutput;
}

describe('doorways', () => {
  test('a bus lets people off through its two doors in turn, on its right', () => {
    const d = new Doorways();
    d.frame(10, fleet(false));
    const steps = [0, 1, 2].map((c) => {
      d.aboard(c, 7);
      return d.off(c);
    });
    // Heading east, its right is -y.
    expect(steps.every((s) => s !== undefined && s.y < 50 - 1)).toBe(true);
    expect(steps[0]?.x).toBeCloseTo(104.4);
    expect(steps[1]?.x).toBeCloseTo(99.4);
    expect(steps[2]?.x).toBeCloseTo(104.4);
    // Someone not on it doesn't come out of it.
    expect(d.off(5)).toBeUndefined();
  });

  test('a tram has a door in the middle of each car, and those getting on go to the nearest and step in', () => {
    const d = new Doorways();
    d.frame(10, fleet(true));
    d.aboard(0, 7);
    expect(d.off(0)?.x).toBeCloseTo(96);
    // Standing by the third car, through the door at 30 s.
    const from = { x: 100 - 4 - 8.6 * 2, y: 44 };
    const walking = d.boarding(1, 7, 30, 10, from);
    expect(walking?.x).toBeCloseTo(from.x);
    expect(walking?.y).toBeCloseTo(from.y);
    const waiting = d.boarding(1, 7, 30, 25, from);
    expect(Math.abs((waiting?.x ?? 0) - from.x)).toBeLessThan(2);
    expect(waiting?.y).toBeLessThan(50 - 1);
    const stepping = d.boarding(1, 7, 30, 29.9, from);
    expect(Math.hypot((stepping?.x ?? 0) - from.x, (stepping?.y ?? 0) - (50 - 1.625))).toBeLessThan(
      0.5,
    );
    // Through the door, they're on board and not drawn.
    expect(d.boarding(1, 7, 30, 30, from)).toBeUndefined();
  });

  test('those getting on drift closer to the door as the crowd ahead of them goes in', () => {
    const d = new Doorways();
    d.frame(10, fleet(false));
    const from = { x: 104, y: 45 };
    const door = { x: 104.4, y: 50 - 1.575 };
    const far = d.boarding(2, 7, 40, 5, from);
    const metres = (p: { x: number; y: number } | undefined): number =>
      Math.hypot((p?.x ?? 0) - door.x, (p?.y ?? 0) - door.y);
    // Walked over by 10 s; then the further ahead their turn, the further out they stand.
    expect(metres(d.boarding(2, 7, 40, 10, from))).toBeGreaterThan(
      metres(d.boarding(2, 7, 40, 35, from)),
    );
    expect(far).toBeDefined();
  });
});
