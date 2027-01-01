import { brandsIn } from './brand-data.ts';
import { Random } from './random.ts';
import type { StreetCharacter } from './signage.ts';

/**
 * The city's advertising as a plan, made before any building is drawn. Each
 * building that rolled its own poster or billboard gave a city of the same
 * few artworks, four of them within a block. Here one planner sees every
 * site in the city at once, picks the few that earn an ad, and gives each a
 * design that no ad within `AD_RADIUS` already carries. Where no unused
 * design is left the wall stays blank: better a blank wall than a fourth eye.
 *
 * There are two kinds of ad. Art is procedural artwork the sign material
 * draws (`AD_ARTS`, recoloured from its quarter's neon). A brand ad is a
 * fictional company's own sign (`brandSign`): its mark, its name and its
 * colours, so a name recurs deliberately across the city, on a billboard here
 * and on the vans below, rather than as noise.
 *
 * Pure and seeded on its own streams, so a building's own randomness is
 * untouched and nothing depends on the level of detail.
 */

/** A piece of artwork the sign material draws. `fits` says which board shapes it composes on. */
export interface AdArt {
  /** The design number in the poster shader (facade.y). */
  readonly design: number;
  readonly name: string;
  /** `tall`: portrait wall posters only; `both`: also wide rooftop boards. */
  readonly fits: 'tall' | 'both';
}

export const AD_ARTS: readonly AdArt[] = [
  { design: 1, name: 'koi', fits: 'tall' },
  { design: 2, name: 'eye', fits: 'tall' },
  { design: 3, name: 'peak', fits: 'both' },
  { design: 4, name: 'owl', fits: 'tall' },
  { design: 5, name: 'ticket', fits: 'both' },
  { design: 6, name: 'bottle', fits: 'both' },
  { design: 7, name: 'wave', fits: 'both' },
  { design: 8, name: 'sale', fits: 'both' },
];

/** How many art designs the poster shader draws (facade.y is 1 to this). */
export const AD_ART_DESIGNS = AD_ARTS.length;

/** One ad: artwork or a brand's own sign. */
export interface AdSpec {
  /** The shader's design for art; 0 for a brand's sign. */
  readonly design: number;
  /** The advertiser's id (see brands.ts), when it is a brand's sign. */
  readonly brand?: string;
  /** The colour an art design is drawn in (hex): one of its quarter's neon set. */
  readonly accent: number;
  /** A seed for the shader's mirroring and detail. */
  readonly seed: number;
}

/** What a building is told about its ads: a wall poster, a rooftop board, either, or neither. */
export interface AdPlan {
  readonly poster?: AdSpec;
  readonly billboard?: AdSpec;
}

/**
 * What makes two ads the same hero artwork: the design or the brand, however it is
 * recoloured or mirrored.
 */
export function adKey(ad: AdSpec): string {
  return ad.brand === undefined ? `art:${String(ad.design)}` : `brand:${ad.brand}`;
}

/** Metres within which no two ads show the same hero artwork. */
export const AD_RADIUS = 250;
/** Metres a building's ad keeps from the next ad, so a street is not a run of them. */
export const AD_SPACING = 48;

/** What the planner needs to know of a place that could carry an ad. */
export interface AdSite {
  /** Centre, metres. */
  readonly x: number;
  readonly y: number;
  /** A side wall that is seen, wide and tall enough for a poster. */
  readonly poster: boolean;
  /** A roof that can carry a billboard facing the street. */
  readonly billboard: boolean;
  /** The lot's street character, from the sign plan. */
  readonly character: StreetCharacter;
  /** 0 to 1: near a square, a market or a big junction. */
  readonly focus: number;
  /** 0 to 1: how central and passed-by. */
  readonly access: number;
  /** The 3 neon colours of its quarter (hex). */
  readonly neon: readonly number[];
}

/** How much each kind of street wants ads: high streets and nightlife, almost never homes. */
export const AD_PULL: Readonly<Record<StreetCharacter, number>> = {
  nightlife: 1,
  high: 0.85,
  offices: 0.4,
  local: 0.18,
  works: 0.1,
  homes: 0.03,
};

/** Chance of an ad at a site of pull 1 with nothing else in its favour. */
const AD_RATE = 0.5;

/** Weight of a brand's sign against an art design when both fit, by board: rooftop boards are mostly brands. */
const BRAND_WEIGHT = { poster: 1, billboard: 1.8 } as const;

/** Every advertiser's id, in library order. */
function advertisers(): readonly string[] {
  return brandsIn('advertiser').map((b) => b.id);
}

/** A plan for every site (`undefined` for a site that gets none), with a design no other ad within `AD_RADIUS` has. */
export function planAds(
  sites: readonly (AdSite | undefined)[],
  seed: number,
): (AdPlan | undefined)[] {
  const plans: (AdPlan | undefined)[] = sites.map(() => undefined);
  const random = new Random(seed * 7919 + 101);
  // Sites that earn an ad, with a score: the strongest choose their design first.
  const wanted: { index: number; score: number; board: boolean }[] = [];
  sites.forEach((site, index) => {
    if (site === undefined || (!site.poster && !site.billboard)) {
      return;
    }
    const own = new Random(seed * 104729 + index * 31 + 7);
    const pull = AD_PULL[site.character] * (0.45 + 0.75 * site.focus + 0.6 * site.access);
    const roll = own.float();
    const jitter = own.float();
    if (roll >= Math.min(0.9, pull * AD_RATE)) {
      return;
    }
    // A rooftop board when there is one and the site is busy enough for it (or the wall has no poster site).
    const board = site.billboard && (!site.poster || own.chance(0.35 + 0.4 * Math.min(1, pull)));
    wanted.push({ index, score: pull * (0.6 + 0.8 * jitter) + (board ? 0.15 : 0), board });
  });
  wanted.sort((a, b) => b.score - a.score || a.index - b.index);

  // Keep the ads apart: drop a site that is too near one already kept.
  const cell = AD_RADIUS;
  const key = (i: number, j: number): number => (i + 512) * 4096 + (j + 512);
  const placed = new Map<number, { x: number; y: number; key: string }[]>();
  const near = (x: number, y: number, radius: number): { x: number; y: number; key: string }[] => {
    const out: { x: number; y: number; key: string }[] = [];
    const ci = Math.floor(x / cell);
    const cj = Math.floor(y / cell);
    for (let j = cj - 1; j <= cj + 1; j++) {
      for (let i = ci - 1; i <= ci + 1; i++) {
        for (const p of placed.get(key(i, j)) ?? []) {
          if (Math.hypot(p.x - x, p.y - y) < radius) {
            out.push(p);
          }
        }
      }
    }
    return out;
  };

  const all = advertisers();
  const used = new Map<string, number>();
  for (const { index, board } of wanted) {
    const site = sites[index];
    if (site === undefined) {
      continue;
    }
    if (near(site.x, site.y, AD_SPACING).length > 0) {
      continue;
    }
    const taken = new Set(near(site.x, site.y, AD_RADIUS).map((p) => p.key));
    const format = board ? 'billboard' : 'poster';
    // What could hang here and is not already within reach; the least used so far is likeliest.
    const options: { key: string; art?: AdArt; brand?: string; weight: number }[] = [];
    for (const art of AD_ARTS) {
      const k = `art:${String(art.design)}`;
      if ((board && art.fits === 'tall') || taken.has(k)) {
        continue;
      }
      options.push({ key: k, art, weight: 1 / (1 + (used.get(k) ?? 0)) ** 1.5 });
    }
    for (const id of all) {
      const k = `brand:${id}`;
      if (!taken.has(k)) {
        options.push({
          key: k,
          brand: id,
          weight: BRAND_WEIGHT[format] / (1 + (used.get(k) ?? 0)) ** 1.5,
        });
      }
    }
    const total = options.reduce((sum, o) => sum + o.weight, 0);
    if (total <= 0) {
      // Nothing unused within reach: a blank wall.
      continue;
    }
    let pick = random.float() * total;
    let chosen = options[options.length - 1];
    for (const o of options) {
      pick -= o.weight;
      if (pick <= 0) {
        chosen = o;
        break;
      }
    }
    if (chosen === undefined) {
      continue;
    }
    const spec: AdSpec = {
      design: chosen.art?.design ?? 0,
      ...(chosen.brand === undefined ? {} : { brand: chosen.brand }),
      accent: site.neon[random.int(0, Math.max(0, site.neon.length - 1))] ?? 0xff2bd6,
      seed: random.seed(),
    };
    plans[index] = board ? { billboard: spec } : { poster: spec };
    used.set(chosen.key, (used.get(chosen.key) ?? 0) + 1);
    const list = placed.get(key(Math.floor(site.x / cell), Math.floor(site.y / cell)));
    const entry = { x: site.x, y: site.y, key: chosen.key };
    if (list === undefined) {
      placed.set(key(Math.floor(site.x / cell), Math.floor(site.y / cell)), [entry]);
    } else {
      list.push(entry);
    }
  }
  return plans;
}

/**
 * An ad for a building on its own, with no neighbours to keep apart from:
 * contact sheets and generator tests. Art or a brand from its own seed.
 */
export function soloAd(
  seed: number,
  format: 'poster' | 'billboard',
  neon: readonly number[],
): AdSpec {
  const random = new Random(seed * 131 + 17);
  const brands = advertisers();
  const arts = AD_ARTS.filter((a) => format === 'poster' || a.fits === 'both');
  const brand = random.chance(format === 'billboard' ? 0.6 : 0.4);
  const accent = neon[random.int(0, Math.max(0, neon.length - 1))] ?? 0xff2bd6;
  if (brand) {
    return {
      design: 0,
      brand: brands[random.int(0, brands.length - 1)] ?? 'raida',
      accent,
      seed: random.seed(),
    };
  }
  return { design: random.pick(arts).design, accent, seed: random.seed() };
}
