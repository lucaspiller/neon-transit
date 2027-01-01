import { describe, expect, test } from 'vitest';
import type { SignLot, SignPlan } from './signage.ts';
import { planSigns, shopRoles, soloPlan, streetCharacters, vitality } from './signage.ts';

/** A ring of `count` lots round a block centred at (cx, cy). */
function block(
  id: number,
  cx: number,
  cy: number,
  count: number,
  over: Partial<SignLot> = {},
): SignLot[] {
  return Array.from({ length: count }, (_, i) => ({
    block: id,
    x: cx + Math.cos((i / count) * Math.PI * 2) * 30,
    y: cy + Math.sin((i / count) * Math.PI * 2) * 30,
    retail: true,
    use: 'homes' as const,
    retailCapacity: 12,
    leisureCapacity: 0,
    density: 0.8,
    accessibility: 0.6,
    ...over,
  }));
}

/** A grid of blocks, `size` by `size`, 120 m apart. */
function street(size: number, count: number, over: Partial<SignLot> = {}): SignLot[] {
  const lots: SignLot[] = [];
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      lots.push(...block(j * size + i, i * 120, j * 120, count, over));
    }
  }
  return lots;
}

describe('signage plans', () => {
  test('are the same for the same lots and seed', () => {
    const lots = street(5, 7);
    expect(planSigns(lots, 7)).toEqual(planSigns(lots, 7));
    expect(planSigns(lots, 7)).not.toEqual(planSigns(lots, 8));
  });

  test('a block of shops has about one blade', () => {
    const lots = street(12, 7);
    const plans = planSigns(lots, 3);
    const blades = plans.filter((p) => p?.role === 'blade').length;
    expect(blades / 144).toBeGreaterThan(0.6);
    expect(blades / 144).toBeLessThan(2.1);
    // Never two neighbours on a block.
    lots.forEach((lot, i) => {
      if (plans[i]?.role !== 'blade') {
        return;
      }
      const around = lots.flatMap((other, j) => (j !== i && other.block === lot.block ? [j] : []));
      const next = around.filter((j) => plans[j]?.role === 'blade');
      expect(next.length).toBeLessThan(around.length);
    });
  });

  test('a block of homes with no shops has no signs at all', () => {
    const lots = street(8, 7, { retail: false, retailCapacity: 0 });
    for (const plan of planSigns(lots, 5)) {
      expect(plan?.role).toBe('none');
    }
  });

  test('a busy street is not all bright signs', () => {
    const plans = planSigns(street(12, 7), 11);
    const bright = plans.filter((p) => p?.role === 'blade' || p?.role === 'fascia').length;
    // A busy street keeps its colour, but as bands and warm fronts, not all in signs.
    expect(bright / plans.length).toBeLessThan(0.8);
    // Shutters are rare on a high street.
    expect(plans.filter((p) => p?.role === 'shuttered').length / plans.length).toBeLessThan(0.1);
    expect(plans.filter((p) => p?.role === 'warm').length).toBeGreaterThan(0);
  });

  test('a nightlife street has more blades than a quiet one', () => {
    const quiet = planSigns(street(10, 7), 1).filter((p) => p?.role === 'blade').length;
    const club = planSigns(street(10, 7, { leisureCapacity: 30, use: 'leisure' }), 1);
    expect(club[0]?.character).toBe('nightlife');
    expect(club.filter((p) => p?.role === 'blade').length).toBeGreaterThan(quiet);
  });

  test('offices and works get no blade beyond the rare one, and industry none', () => {
    const works = planSigns(street(6, 7, { use: 'industry', retailCapacity: 1 }), 2);
    expect(works.every((p) => p?.character === 'works' && p.role !== 'blade')).toBe(true);
  });

  test('a lot with nothing built gets no plan', () => {
    const lots: (SignLot | undefined)[] = [...block(0, 0, 0, 4), undefined];
    const plans = planSigns(lots, 1);
    expect(plans[4]).toBeUndefined();
    expect(plans[0]).toBeDefined();
  });

  test('characters are one thing per block', () => {
    const lots = [
      ...street(4, 6),
      ...street(4, 6, { leisureCapacity: 30, use: 'leisure' }).map((l) => ({
        ...l,
        x: l.x + 2000,
        block: l.block + 100,
      })),
    ];
    const characters = streetCharacters(lots);
    for (const [i, lot] of lots.entries()) {
      const first = lots.findIndex((other) => other.block === lot.block);
      expect(characters[i]).toBe(characters[first]);
    }
  });

  test('a shop with little trade is not lively', () => {
    expect(vitality({ retail: false, retailCapacity: 50, use: 'homes' })).toBe(0);
    expect(vitality({ retail: true, retailCapacity: 1, use: 'homes' })).toBeLessThan(
      vitality({ retail: true, retailCapacity: 40, use: 'retail' }),
    );
  });
});

describe('a building on its own or with several shops', () => {
  test('a solo plan only has shop roles for a shop, and none without', () => {
    expect(soloPlan(false, 3).role).toBe('none');
    const roles = new Set(Array.from({ length: 200 }, (_, i) => soloPlan(true, i).role));
    expect([...roles].sort()).toEqual(['blade', 'fascia', 'quiet', 'shuttered', 'warm']);
  });

  test('its shops never get more than one blade, and only when planned', () => {
    for (let seed = 0; seed < 60; seed++) {
      const blade = shopRoles({ role: 'blade', character: 'high' }, 4, seed);
      expect(blade.filter((r) => r === 'blade')).toHaveLength(1);
      const other = shopRoles({ role: 'warm', character: 'high' }, 4, seed);
      expect(other).not.toContain('blade');
      expect(other).toContain('warm');
    }
  });
});

describe('focal signs', () => {
  const lots = street(12, 7, {
    focus: 1,
    cool: true,
    archetype: 'midrise',
    use: 'retail' as const,
    leisureCapacity: 10,
  });

  test('a block has at most one, and landmarks keep their distance', () => {
    const plans = planSigns(lots, 5);
    const byBlock = new Map<number, number>();
    plans.forEach((p, i) => {
      const lot = lots[i];
      if (p?.focal !== undefined && lot !== undefined) {
        byBlock.set(lot.block, (byBlock.get(lot.block) ?? 0) + 1);
      }
    });
    expect(byBlock.size).toBeGreaterThan(0);
    expect([...byBlock.values()].every((n) => n === 1)).toBe(true);
    const at = plans.flatMap((p, i) => {
      const lot = lots[i];
      return p?.focal === undefined || lot === undefined ? [] : [lot];
    });
    for (const a of at) {
      for (const b of at) {
        if (a !== b) {
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(80);
        }
      }
    }
  });

  test('a focal lot is never also a blade or a bright fascia', () => {
    for (const p of planSigns(lots, 6)) {
      if (p?.focal !== undefined) {
        expect(['blade', 'fascia']).not.toContain(p.role);
      }
    }
  });

  test('they come likelier near a decision point, and not at all in homes streets', () => {
    const near = planSigns(street(12, 7, { focus: 1, cool: true }), 9);
    const far = planSigns(street(12, 7, { focus: 0, cool: true }), 9);
    const count = (ps: (SignPlan | undefined)[]) => ps.filter((p) => p?.focal !== undefined).length;
    expect(count(near)).toBeGreaterThan(count(far));
    const homes = planSigns(street(12, 7, { focus: 1, cool: true, retailCapacity: 0 }), 9);
    expect(count(homes)).toBe(0);
  });

  test('a pharmacy or hotel needs a cool colour in the quarter', () => {
    const plans = planSigns(street(12, 7, { focus: 1, cool: false, archetype: 'midrise' }), 2);
    for (const p of plans) {
      expect(['pharmacy', 'hotel']).not.toContain(p?.focal);
    }
  });

  test('are the same for the same lots and seed', () => {
    expect(planSigns(lots, 5)).toEqual(planSigns(lots, 5));
  });

  test('an offices district gets firm marks with no decision point near', () => {
    const offices = street(12, 7, {
      focus: 0,
      cool: true,
      archetype: 'midrise',
      use: 'office' as const,
      density: 0.8,
    });
    const marks = planSigns(offices, 4).filter((p) => p?.focal === 'office').length;
    expect(marks).toBeGreaterThan(0);
  });

  test('a lot facing the square is chosen over one with its back to it', () => {
    // Two lots alike but for focus, which folds in how squarely they face the square.
    const pair = [
      ...street(1, 7, { focus: 0.1, cool: true, archetype: 'midrise', use: 'retail' as const }),
      ...street(1, 7, { focus: 1, cool: true, archetype: 'midrise', use: 'retail' as const }),
    ].map((l, i) => ({ ...l, block: 0, x: l.x + i * 3 }));
    let facing = 0;
    let back = 0;
    for (let seed = 0; seed < 60; seed++) {
      const plan = planSigns(pair, seed);
      plan.forEach((p, i) => {
        if (p?.focal !== undefined) {
          if (i >= 7) {
            facing++;
          } else {
            back++;
          }
        }
      });
    }
    expect(facing).toBeGreaterThan(back);
  });
});
