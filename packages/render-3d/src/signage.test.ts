import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { describe, expect, test } from 'vitest';
import { cityFits } from './floors.ts';
import { signPlanOf } from './fit.ts';

describe('the signs of seed 42', () => {
  const city = testCity(42);
  const count = city.lots.density.length;

  /** Lots by block, with their plans. */
  const blocks = new Map<number, { shops: number; roles: Record<string, number> }>();
  for (let lot = 0; lot < count; lot++) {
    const plan = signPlanOf(city, lot);
    if (plan === undefined) {
      continue;
    }
    const block = city.lots.block[lot] ?? 0;
    const entry = blocks.get(block) ?? { shops: 0, roles: {} };
    entry.roles[plan.role] = (entry.roles[plan.role] ?? 0) + 1;
    if ((city.lots.uses.retail[lot] ?? 0) > 0) {
      entry.shops++;
    }
    blocks.set(block, entry);
  }
  const typical = [...blocks.values()].filter(
    (b) =>
      b.shops >= 3 &&
      Object.values(b.roles).reduce((a, n) => a + n, 0) >= 6 &&
      Object.values(b.roles).reduce((a, n) => a + n, 0) <= 8,
  );
  const mean = (role: string): number =>
    typical.reduce((a, b) => a + (b.roles[role] ?? 0), 0) / typical.length;

  test('a typical mixed block has about one blade', () => {
    expect(typical.length).toBeGreaterThan(50);
    expect(mean('blade')).toBeGreaterThan(0.6);
    expect(mean('blade')).toBeLessThan(1.5);
  });

  test('under half the frontages carry a bright sign or blade', () => {
    const bright = mean('blade') + mean('fascia');
    const all = typical.reduce((a, b) => a + Object.values(b.roles).reduce((x, n) => x + n, 0), 0);
    expect(bright / (all / typical.length)).toBeLessThan(0.5);
    expect(mean('shuttered')).toBeGreaterThan(0.2);
    expect(mean('shuttered')).toBeLessThan(0.7);
    expect(mean('warm')).toBeGreaterThan(0.8);
  });

  test('a block without shops has none', () => {
    let homes = 0;
    for (const [, b] of blocks) {
      if (b.shops === 0) {
        homes++;
        expect(b.roles['blade'] ?? 0).toBe(0);
        expect(b.roles['fascia'] ?? 0).toBe(0);
      }
    }
    expect(homes).toBeGreaterThan(10);
  });

  test('blades are rare on buildings without a shop', () => {
    let shopless = 0;
    let blades = 0;
    for (const fit of cityFits(city)) {
      if (fit === undefined || fit.input.retail) {
        continue;
      }
      shopless++;
      blades += fit.input.signs?.role === 'blade' ? 1 : 0;
    }
    expect(shopless).toBeGreaterThan(100);
    expect(blades / shopless).toBeLessThan(0.08);
  });

  test('only shops are ever shuttered', () => {
    for (const fit of cityFits(city)) {
      if (fit?.input.signs?.role === 'shuttered') {
        expect(fit.input.retail).toBe(true);
      }
    }
  });
});
