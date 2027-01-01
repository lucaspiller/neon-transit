import type { LandUse } from '@neon-transit/core';
import { Random } from './random.ts';

/**
 * Street signage as a plan, made before any building is drawn. Buildings
 * that each roll their own signs make a street of uniform confetti; here a
 * planner sees a whole block and its neighbours and hands every frontage a
 * role, so a street has a rhythm: one blade sign, a few warm rooms under
 * awnings, a shuttered front, a run of dark ones.
 *
 * Pure and seeded on its own streams (by block), so a building's own
 * randomness is untouched and nothing depends on the level of detail.
 */

/**
 * What a frontage does at night.
 *
 * - `blade`: an open shop with a lit fascia and a projecting blade sign by its door.
 * - `fascia`: an open shop under a lit horizontal fascia; the usual signed shop.
 * - `warm`: an open shop, its room glowing, under an awning; the fascia is unlit or nearly.
 * - `quiet`: open but low key: a dim room and a dim fascia, no blade.
 * - `shuttered`: closed; roller shutter, a dark fascia, one small dim security light.
 * - `none`: no bright signage at all (homes, offices, workshops).
 */
export const SIGN_ROLES = ['blade', 'fascia', 'warm', 'quiet', 'shuttered', 'none'] as const;
export type SignRole = (typeof SIGN_ROLES)[number];

/**
 * A landmark sign for one building in a district: the slot for later phases
 * (a pharmacy cross, a cinema marquee, hotel roof letters, a club entrance,
 * office logos). The planner never sets one yet.
 */
export const FOCAL_SIGNS = ['pharmacy', 'cinema', 'hotel', 'club', 'office'] as const;
export type FocalSign = (typeof FOCAL_SIGNS)[number];

/**
 * What sort of street a lot is on, read from its neighbourhood.
 *
 * - `nightlife`: bars, clubs and late shops; more blades, more bright fronts.
 * - `high`: the busy shopping street; warm fronts and fascias, a blade or two.
 * - `local`: shops among homes; low key, mostly warm or quiet.
 * - `homes`: almost no trade; the few shops are shut or quiet, and no blades.
 * - `offices`: a working district; shops are quiet, marks small.
 * - `works`: industry and depots; dark.
 */
export const STREET_CHARACTERS = [
  'nightlife',
  'high',
  'local',
  'homes',
  'offices',
  'works',
] as const;
export type StreetCharacter = (typeof STREET_CHARACTERS)[number];

/** What the generator of one building is told about its signs. */
export interface SignPlan {
  readonly role: SignRole;
  readonly character: StreetCharacter;
  /** A landmark sign, when the building is its district's one; unset in phase A. */
  readonly focal?: FocalSign;
}

/** What the planner needs to know of a lot. */
export interface SignLot {
  readonly block: number;
  /** Centre, metres. */
  readonly x: number;
  readonly y: number;
  /** Ground-floor shops. */
  readonly retail: boolean;
  /** The lot's main use. */
  readonly use: LandUse;
  /** Capacity per use, as citygen's lots: retail and leisure count visitors. */
  readonly retailCapacity: number;
  readonly leisureCapacity: number;
  /** 0 (village) to 1 (old core). */
  readonly density: number;
  /** 0 to 1: how central and passed-by. */
  readonly accessibility: number;
}

/** Radius, metres, within which lots make up a street's character. */
export const CHARACTER_RADIUS = 90;

/** How alive a lot's trade is, 0 to 1: a corner kiosk is not a department store. */
export function vitality(lot: Pick<SignLot, 'retailCapacity' | 'use' | 'retail'>): number {
  if (!lot.retail) {
    return 0;
  }
  return Math.min(1, Math.log1p(lot.retailCapacity) / Math.log1p(40));
}

/** A lot that is a bar, club or cinema: leisure beside or above its shops. */
function leisurely(lot: SignLot): boolean {
  return (
    lot.leisureCapacity > 0 &&
    (lot.use === 'leisure' || lot.leisureCapacity >= Math.max(3, lot.retailCapacity * 0.4))
  );
}

/**
 * Each lot's street character from the lots around it (within
 * `CHARACTER_RADIUS`), the same for all the lots of a block.
 */
export function streetCharacters(lots: readonly (SignLot | undefined)[]): StreetCharacter[] {
  const cell = CHARACTER_RADIUS;
  const grid = new Map<number, number[]>();
  const key = (i: number, j: number): number => (i + 512) * 4096 + (j + 512);
  lots.forEach((lot, index) => {
    if (lot === undefined) {
      return;
    }
    const k = key(Math.floor(lot.x / cell), Math.floor(lot.y / cell));
    const list = grid.get(k);
    if (list === undefined) {
      grid.set(k, [index]);
    } else {
      list.push(index);
    }
  });
  // Per lot: its neighbourhood's shares.
  interface Around {
    n: number;
    shops: number;
    leisure: number;
    offices: number;
    works: number;
    access: number;
    density: number;
  }
  const around = (lot: SignLot): Around => {
    const a: Around = { n: 0, shops: 0, leisure: 0, offices: 0, works: 0, access: 0, density: 0 };
    const ci = Math.floor(lot.x / cell);
    const cj = Math.floor(lot.y / cell);
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (let i = ci - 1; i <= ci + 1; i++) {
        for (const index of grid.get(key(i, j)) ?? []) {
          const other = lots[index];
          if (
            other === undefined ||
            Math.hypot(other.x - lot.x, other.y - lot.y) > CHARACTER_RADIUS
          ) {
            continue;
          }
          a.n++;
          a.shops += vitality(other);
          a.leisure += leisurely(other) ? 1 : 0;
          a.offices += other.use === 'office' ? 1 : 0;
          a.works += other.use === 'industry' ? 1 : 0;
          a.access += other.accessibility;
          a.density += other.density;
        }
      }
    }
    return a;
  };
  // A block takes the mean of its lots' neighbourhoods, so a street is one thing.
  const blocks = new Map<number, Around & { lots: number }>();
  lots.forEach((lot) => {
    if (lot === undefined) {
      return;
    }
    const a = around(lot);
    const sum = blocks.get(lot.block) ?? {
      n: 0,
      shops: 0,
      leisure: 0,
      offices: 0,
      works: 0,
      access: 0,
      density: 0,
      lots: 0,
    };
    sum.lots++;
    sum.n += a.n;
    sum.shops += a.shops;
    sum.leisure += a.leisure;
    sum.offices += a.offices;
    sum.works += a.works;
    sum.access += a.access;
    sum.density += a.density;
    blocks.set(lot.block, sum);
  });
  const characterOf = new Map<number, StreetCharacter>();
  for (const [block, s] of blocks) {
    const n = Math.max(1, s.n);
    const shops = s.shops / n;
    const leisure = s.leisure / s.lots;
    const access = s.access / n;
    const density = s.density / n;
    let character: StreetCharacter = 'local';
    if (s.works / n > 0.4) {
      character = 'works';
    } else if (s.offices / n > 0.3 && shops < 0.5) {
      character = 'offices';
    } else if (leisure >= 3 && shops > 0.25) {
      character = 'nightlife';
    } else if (shops < 0.2) {
      character = 'homes';
    } else if (shops > 0.42 && access > 0.5 && density > 0.6) {
      character = 'high';
    }
    characterOf.set(block, character);
  }
  return lots.map((lot) => (lot === undefined ? 'homes' : (characterOf.get(lot.block) ?? 'local')));
}

/** A lot the caller knows is there. */
function lotAt(lots: readonly (SignLot | undefined)[], index: number): SignLot {
  const lot = lots[index];
  if (lot === undefined) {
    throw new Error(`no lot ${String(index)}`);
  }
  return lot;
}

/** Blades per frontage, by street: about one in a typical block of seven. */
const BLADE_RATE: Readonly<Record<StreetCharacter, number>> = {
  nightlife: 0.4,
  high: 0.26,
  local: 0.15,
  homes: 0.03,
  offices: 0.04,
  works: 0,
};

/**
 * Of the open and closed shops that are not the blade, the share of each
 * role, by street. Low key on purpose: most fronts of a block carry no bright
 * sign, and a lit fascia is one frontage in a block or two.
 */
const SHOP_SHARES: Readonly<
  Record<StreetCharacter, readonly [fascia: number, warm: number, quiet: number, shut: number]>
> = {
  nightlife: [0.46, 0.34, 0.2, 0],
  high: [0.42, 0.36, 0.2, 0.02],
  local: [0.3, 0.38, 0.24, 0.08],
  homes: [0.08, 0.3, 0.44, 0.18],
  offices: [0.1, 0.28, 0.4, 0.22],
  works: [0.0, 0.1, 0.3, 0.6],
};

/** Roles from a share list for `count` lots, in proportion, by the largest remainder. */
export function allocate(count: number, shares: readonly number[], random: Random): number[] {
  const total = shares.reduce((a, b) => a + b, 0) || 1;
  const exact = shares.map((s) => (s / total) * count);
  const whole = exact.map(Math.floor);
  let left = count - whole.reduce((a, b) => a + b, 0);
  const order = exact
    .map((e, i) => ({ i, rest: e - Math.floor(e) + random.float() * 0.3 }))
    .sort((a, b) => b.rest - a.rest);
  for (const { i } of order) {
    if (left <= 0) {
      break;
    }
    whole[i] = (whole[i] ?? 0) + 1;
    left--;
  }
  return whole;
}

/** A seed for a block's signs from the city's and the block's index. */
export function blockSignSeed(seed: number, block: number): number {
  let h = Math.imul(seed ^ 0x2545f491, 0x85ebca6b) ^ Math.imul(block + 1, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0xc2b2ae35);
  return ((h ^ (h >>> 13)) >>> 0) % 1_000_000;
}

/**
 * A plan for every lot (undefined lots, those with nothing built, get
 * none). Lots of a block are taken in order round it, so blades are spaced.
 */
export function planSigns(
  lots: readonly (SignLot | undefined)[],
  seed: number,
): (SignPlan | undefined)[] {
  const characters = streetCharacters(lots);
  const byBlock = new Map<number, number[]>();
  lots.forEach((lot, index) => {
    if (lot !== undefined) {
      const list = byBlock.get(lot.block);
      if (list === undefined) {
        byBlock.set(lot.block, [index]);
      } else {
        list.push(index);
      }
    }
  });
  const plans: (SignPlan | undefined)[] = lots.map(() => undefined);
  for (const [block, members] of byBlock) {
    const random = new Random(blockSignSeed(seed, block));
    const first = members[0];
    const character = (first === undefined ? undefined : characters[first]) ?? 'local';
    // Round the block: by angle about its centre.
    let cx = 0;
    let cy = 0;
    for (const i of members) {
      cx += lots[i]?.x ?? 0;
      cy += lots[i]?.y ?? 0;
    }
    cx /= members.length;
    cy /= members.length;
    const ring = [...members].sort((a, b) => {
      const la = lots[a];
      const lb = lots[b];
      return (
        Math.atan2((la?.y ?? 0) - cy, (la?.x ?? 0) - cx) -
        Math.atan2((lb?.y ?? 0) - cy, (lb?.x ?? 0) - cx)
      );
    });
    const shops = ring.filter((i) => lots[i]?.retail === true);
    // A bar or club without a shop can carry a blade too, on a nightlife street.
    const halls =
      character === 'nightlife'
        ? ring.filter((i) => {
            const lot = lots[i];
            return lot !== undefined && !lot.retail && leisurely(lot);
          })
        : [];
    const role = new Map<number, SignRole>();

    // Blades: as many as the street's rate gives, rounded up or down by chance.
    const candidates = [...shops, ...halls].filter((i) => lots[i]?.use !== 'industry');
    const expected = candidates.length * BLADE_RATE[character];
    let blades = Math.floor(expected) + (random.chance(expected - Math.floor(expected)) ? 1 : 0);
    // A block with shops and a living street gets at least one, when it is big enough to show.
    if (blades === 0 && shops.length >= 5 && BLADE_RATE[character] >= 0.1 && random.chance(0.7)) {
      blades = 1;
    }
    const weight = (i: number): number => {
      const lot = lots[i];
      return lot === undefined ? 0 : 0.25 + vitality(lot) + (lot.retail ? 0 : 0.2);
    };
    const taken: number[] = [];
    while (blades > 0 && taken.length < candidates.length) {
      let total = 0;
      const open = candidates.filter((i) => {
        const at = ring.indexOf(i);
        return !taken.some((t) => {
          const d = Math.abs(ring.indexOf(t) - at);
          return Math.min(d, ring.length - d) < 2;
        });
      });
      for (const i of open) {
        total += weight(i);
      }
      if (open.length === 0) {
        break;
      }
      let pick = random.float() * total;
      let chosen = open[open.length - 1] ?? 0;
      for (const i of open) {
        pick -= weight(i);
        if (pick <= 0) {
          chosen = i;
          break;
        }
      }
      taken.push(chosen);
      role.set(chosen, 'blade');
      blades--;
    }

    // The rest of the shops, brightest to the liveliest trade.
    const rest = shops.filter((i) => !role.has(i));
    const counts = allocate(rest.length, SHOP_SHARES[character], random);
    const scoreOf = new Map(
      rest.map((i) => [i, vitality(lotAt(lots, i)) + random.float() * 0.6] as const),
    );
    const scored = rest
      .map((i) => ({ i, score: scoreOf.get(i) ?? 0 }))
      .sort((a, b) => b.score - a.score);
    // Fascia shops stand side by side: the run of neighbours with the liveliest trade
    // takes them, so on a high street they join into one band of colour.
    const fascias = counts[0] ?? 0;
    let start = 0;
    let best = -Infinity;
    for (let s0 = 0; s0 < rest.length && fascias > 0; s0++) {
      let sum = 0;
      for (let n = 0; n < fascias; n++) {
        sum += scoreOf.get(rest[(s0 + n) % rest.length] ?? -1) ?? 0;
      }
      if (sum > best) {
        best = sum;
        start = s0;
      }
    }
    for (let n = 0; n < fascias; n++) {
      role.set(rest[(start + n) % rest.length] ?? -1, 'fascia');
    }
    const others = scored.filter((entry) => !role.has(entry.i));
    const kinds: SignRole[] = ['warm', 'quiet', 'shuttered'];
    let at = 0;
    kinds.forEach((kind, k) => {
      for (let n = counts[k + 1] ?? 0; n > 0; n--) {
        const entry = others[at++];
        if (entry !== undefined) {
          role.set(entry.i, kind);
        }
      }
    });

    for (const i of members) {
      plans[i] = { role: role.get(i) ?? 'none', character };
    }
  }
  return plans;
}

/**
 * A plan for a building on its own, with no neighbours to see: contact
 * sheets and generator tests. The same mix as a street, from its own seed.
 */
export function soloPlan(retail: boolean, seed: number): SignPlan {
  const random = new Random(seed * 97 + 13);
  if (!retail) {
    return { role: 'none', character: 'local' };
  }
  const roll = random.float();
  const shares = SHOP_SHARES.high;
  const blade = BLADE_RATE.high;
  let role: SignRole = 'shuttered';
  let acc = blade;
  if (roll < acc) {
    role = 'blade';
  } else {
    const kinds: SignRole[] = ['fascia', 'warm', 'quiet', 'shuttered'];
    const r = (roll - blade) / (1 - blade);
    acc = 0;
    for (let k = 0; k < kinds.length; k++) {
      acc += shares[k] ?? 0;
      if (r < acc) {
        role = kinds[k] ?? 'quiet';
        break;
      }
    }
  }
  return { role, character: 'high' };
}

/**
 * The roles of a building's `count` shopfronts. One, picked by the seed,
 * takes the building's role; the others are rolled from its street's shares (never a
 * blade: a blade belongs to the block's one frontage).
 */
export function shopRoles(plan: SignPlan, count: number, seed: number): SignRole[] {
  const random = new Random(seed * 53 + 29);
  const shares = SHOP_SHARES[plan.character];
  const kinds: SignRole[] = ['fascia', 'warm', 'quiet', 'shuttered'];
  const roles: SignRole[] = [];
  const total = shares.reduce((a, b) => a + b, 0);
  for (let i = 0; i < count; i++) {
    let r = random.float() * total;
    let role: SignRole = 'quiet';
    for (let k = 0; k < kinds.length; k++) {
      r -= shares[k] ?? 0;
      if (r <= 0) {
        role = kinds[k] ?? 'quiet';
        break;
      }
    }
    roles.push(role);
  }
  // The building's own role goes to one of them.
  roles[random.int(0, count - 1)] = plan.role === 'none' ? 'shuttered' : plan.role;
  return roles;
}
