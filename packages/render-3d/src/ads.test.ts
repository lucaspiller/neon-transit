import { adKey } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { describe, expect, test } from 'vitest';
import { adPlanOf, fitLot, signPlanOf } from './fit.ts';

describe('the ads of seed 42', () => {
  const city = testCity(42);
  const count = city.lots.density.length;

  interface Placed {
    readonly key: string;
    readonly x: number;
    readonly y: number;
    readonly kind: 'poster' | 'billboard';
    readonly character: string;
  }
  const ads: Placed[] = [];
  for (let lot = 0; lot < count; lot++) {
    const fitted = fitLot(city, lot);
    const plan = adPlanOf(city, lot);
    if (fitted === undefined || plan === undefined) {
      continue;
    }
    const character = signPlanOf(city, lot)?.character ?? 'none';
    for (const kind of ['poster', 'billboard'] as const) {
      const spec = plan[kind];
      if (spec !== undefined) {
        ads.push({ key: adKey(spec), x: fitted.x, y: fitted.y, kind, character });
      }
    }
  }

  test('there are far fewer than one per building, but not none', () => {
    expect(ads.length).toBeGreaterThan(150);
    expect(ads.length).toBeLessThan(count * 0.12);
  });

  test('no artwork or brand repeats within 250 m', () => {
    let nearest = Infinity;
    for (let i = 0; i < ads.length; i++) {
      for (let j = i + 1; j < ads.length; j++) {
        const a = ads[i];
        const b = ads[j];
        if (a === undefined || b === undefined) {
          continue;
        }
        if (a.key === b.key) {
          nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.y - b.y));
        }
      }
    }
    expect(nearest).toBeGreaterThanOrEqual(250);
  });

  test('no design carries the city', () => {
    const byKey = new Map<string, number>();
    for (const ad of ads) {
      byKey.set(ad.key, (byKey.get(ad.key) ?? 0) + 1);
    }
    expect(byKey.size).toBeGreaterThan(20);
    expect(Math.max(...byKey.values())).toBeLessThan(ads.length * 0.12);
  });

  test('they gather on high streets and nightlife and are rare among homes', () => {
    const share = (character: string): number =>
      ads.filter((ad) => ad.character === character).length;
    expect(share('high') + share('nightlife')).toBeGreaterThan(ads.length * 0.7);
    expect(share('homes')).toBeLessThan(ads.length * 0.08);
  });

  test('a lot keeps the same plan however often it is asked', () => {
    for (let lot = 0; lot < count; lot += 37) {
      expect(adPlanOf(city, lot)).toBe(adPlanOf(city, lot));
    }
  });
});
