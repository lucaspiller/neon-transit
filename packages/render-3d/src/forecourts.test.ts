import { forecourtTop, hasForecourt } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { describe, expect, test } from 'vitest';
import { cityFits, lotFloor } from './floors.ts';
import { fitFrontage } from './frontage.ts';
import { drawnGround } from './terrain.ts';

describe('forecourts', () => {
  const city = testCity(42);
  const ground = drawnGround(city);

  test('the drawn ground never shows above the paving of a forecourt', () => {
    let forecourts = 0;
    for (const fit of cityFits(city)) {
      const front = fit === undefined ? undefined : fitFrontage(city, fit, lotFloor(city, fit));
      if (front === undefined || !hasForecourt(front.input)) {
        continue;
      }
      forecourts++;
      const { length, room } = front.input;
      const top = forecourtTop(front.input);
      const cos = Math.cos(front.rotation);
      const sin = Math.sin(front.rotation);
      for (let y = 0.5; y < length - 0.3; y += 0.5) {
        for (let x = -room[0] + 0.2; x < room[1] - 0.2; x += 0.5) {
          const gx = front.x + x * cos - y * sin;
          const gy = front.y + x * sin + y * cos;
          // Not within the door's steps, which stand over the ground.
          if (y < 2.5 && Math.abs(x) < 1.5) {
            continue;
          }
          expect(
            ground(gx, gy),
            `lot ${String(fit?.lot)} at ${String(x)}, ${String(y)}`,
          ).toBeLessThan(front.z + top(x, y) + 0.1);
        }
      }
    }
    expect(forecourts).toBeGreaterThan(20);
  });
});
