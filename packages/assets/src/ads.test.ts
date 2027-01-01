import { describe, expect, test } from 'vitest';
import type { AdSite } from './ads.ts';
import { AD_ARTS, AD_RADIUS, AD_SPACING, adKey, planAds, soloAd } from './ads.ts';

/** A street of `n` sites `gap` metres apart, all on a high street. */
function street(n: number, gap: number): AdSite[] {
  return Array.from({ length: n }, (_, i) => ({
    x: i * gap,
    y: 0,
    poster: true,
    billboard: true,
    character: 'high' as const,
    focus: 1,
    access: 1,
    neon: [0xff2bd6, 0x24e1ff, 0xffa63d],
  }));
}

describe('planAds', () => {
  test('is the same every time, and differs by seed', () => {
    const sites = street(400, 30);
    expect(planAds(sites, 1)).toEqual(planAds(sites, 1));
    expect(planAds(sites, 1)).not.toEqual(planAds(sites, 2));
  });

  test('keeps identical artwork 250 m apart and ads a few buildings apart', () => {
    const sites = street(600, 20);
    const plans = planAds(sites, 7);
    const placed: { x: number; key: string }[] = [];
    plans.forEach((plan, i) => {
      for (const ad of [plan?.poster, plan?.billboard]) {
        if (ad !== undefined) {
          placed.push({ x: sites[i]?.x ?? 0, key: adKey(ad) });
        }
      }
    });
    expect(placed.length).toBeGreaterThan(20);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const d = Math.abs((a?.x ?? 0) - (b?.x ?? 0));
        expect(d).toBeGreaterThanOrEqual(AD_SPACING);
        if (a?.key === b?.key) {
          expect(d).toBeGreaterThanOrEqual(AD_RADIUS);
        }
      }
    }
  });

  test('leaves a wall blank when every design is in reach', () => {
    // Fewer sites than designs in a tight cluster: as many ads as there are
    // spaced sites, never a repeat.
    const sites = street(200, AD_SPACING);
    const plans = planAds(sites, 3);
    const keys = plans
      .flatMap((p) => [p?.poster, p?.billboard])
      .flatMap((a) => (a ? [adKey(a)] : []));
    const reach = Math.floor(AD_RADIUS / AD_SPACING);
    // No window of `reach` sites holds a repeat.
    for (let i = 0; i + reach <= plans.length; i++) {
      const window = plans
        .slice(i, i + reach)
        .flatMap((p) => [p?.poster, p?.billboard])
        .flatMap((a) => (a ? [adKey(a)] : []));
      expect(new Set(window).size).toBe(window.length);
    }
    expect(keys.length).toBeGreaterThan(0);
  });

  test('puts almost none on homes streets', () => {
    const homes = street(400, 30).map((s) => ({
      ...s,
      character: 'homes' as const,
      focus: 0,
      access: 0.3,
    }));
    const high = street(400, 30);
    const count = (sites: AdSite[]): number =>
      planAds(sites, 5).filter((p) => p !== undefined).length;
    expect(count(homes)).toBeLessThan(count(high) / 10);
  });

  test('boards never take art that only fits a tall poster', () => {
    const tall = new Set(AD_ARTS.filter((a) => a.fits === 'tall').map((a) => a.design));
    const plans = planAds(street(800, 20), 11);
    for (const plan of plans) {
      if (plan?.billboard !== undefined && plan.billboard.brand === undefined) {
        expect(tall.has(plan.billboard.design)).toBe(false);
      }
    }
  });
});

test('soloAd is stable per seed and never leaves a board with tall-only art', () => {
  expect(soloAd(4, 'billboard', [0xff2bd6])).toEqual(soloAd(4, 'billboard', [0xff2bd6]));
  const tall = new Set(AD_ARTS.filter((a) => a.fits === 'tall').map((a) => a.design));
  for (let seed = 0; seed < 200; seed++) {
    const ad = soloAd(seed, 'billboard', [0xff2bd6]);
    if (ad.brand === undefined) {
      expect(tall.has(ad.design)).toBe(false);
    }
  }
});
