import type { RngState } from '@neon-transit/core';
import { nextFloat, nextInt } from '@neon-transit/core';
import type { Centre } from './centres.ts';
import type { Fields } from './fields.ts';

/**
 * Districts: the old core and each later centre seed one, and more seeds go
 * where the blocks are farthest from any seed, until 6 to 10. Blocks join
 * the nearest seed, with water counting extra so rivers make boundaries.
 * Names come from one language flavour per city.
 */

export interface DistrictResult {
  /** District per block. */
  block: Int16Array;
  name: string[];
  labelX: Float64Array;
  labelY: Float64Array;
}

interface Flavour {
  old: string;
  roots: readonly string[];
  suffixes: readonly string[];
  water: readonly string[];
  hill: readonly string[];
  newTown: string;
}

const FLAVOURS: readonly Flavour[] = [
  {
    old: 'Altstadt',
    roots: [
      'Linden',
      'Eichen',
      'Rosen',
      'Mühl',
      'Weiden',
      'Brunn',
      'Kloster',
      'Hohen',
      'Birken',
      'Schön',
      'Wald',
      'Stein',
      'Marien',
      'Falken',
      'Kirch',
    ],
    suffixes: ['au', 'feld', 'hof', 'dorf', 'heim', 'berg', 'tal', 'hausen', 'brück', 'winkel'],
    water: ['Hafen', 'Ufer', 'Werder', 'Kai'],
    hill: ['Höhe', 'Bergviertel', 'Am Hang'],
    newTown: 'Neustadt',
  },
  {
    old: 'Città Vecchia',
    roots: [
      'San Marco',
      'Santa Croce',
      'Borgo',
      'Porta',
      'Castel',
      'Monte',
      'Villa',
      'Prato',
      'Fonte',
      'Santo Spirito',
      'San Lorenzo',
      'Ponte',
      'Campo',
    ],
    suffixes: ['', ' Nuovo', ' Alto', ' Basso', ' Fiorito', ' Vecchio', ' Rosso'],
    water: ['Porto', 'Marina', 'Riva', 'Darsena'],
    hill: ['Collina', 'Poggio', 'Belvedere'],
    newTown: 'Città Nuova',
  },
  {
    old: 'Staré Město',
    roots: [
      'Lip',
      'Brez',
      'Dub',
      'Hrad',
      'Kamen',
      'Vinohr',
      'Pod',
      'Bel',
      'Zlat',
      'Sokol',
      'Krasn',
      'Javor',
      'Mlyn',
    ],
    suffixes: ['ovo', 'ice', 'any', 'ín', 'ov', 'ská', 'ady', 'ník'],
    water: ['Přístav', 'Nábřeží', 'Ostrov'],
    hill: ['Vrch', 'Na Kopci', 'Horka'],
    newTown: 'Nové Město',
  },
  {
    old: 'Gamla Stan',
    roots: [
      'Ek',
      'Björk',
      'Lind',
      'Sol',
      'Sten',
      'Hag',
      'Ros',
      'Al',
      'Berg',
      'Gran',
      'Kungs',
      'Norr',
      'Sö',
    ],
    suffixes: ['dal', 'vik', 'holm', 'by', 'sund', 'hamn', 'lunda', 'backen', 'gården', 'näs'],
    water: ['Hamnen', 'Strand', 'Kajen'],
    hill: ['Höjden', 'Åsen', 'Klippan'],
    newTown: 'Nystaden',
  },
  {
    old: 'Vieille Ville',
    roots: [
      'Saint-Michel',
      'Bel',
      'Mont',
      'Champ',
      'Sainte-Anne',
      'Clos',
      'Val',
      'Bois',
      'Pré',
      'Saint-Roch',
      'Font',
      'Roche',
    ],
    suffixes: ['', '-Neuf', 'fleuri', '-Haut', '-Bas', ' Joli', 'aire'],
    water: ['Le Port', 'Les Quais', 'La Rive'],
    hill: ['Les Hauteurs', 'Le Coteau', 'Belvédère'],
    newTown: 'Ville Neuve',
  },
];

function pickFlavour(i: number): Flavour {
  const flavour = FLAVOURS[i];
  if (flavour === undefined) {
    throw new Error(`No name flavour ${String(i)}`);
  }
  return flavour;
}

export function makeDistricts(
  rng: RngState,
  blockX: Float64Array,
  blockY: Float64Array,
  blockArea: Float64Array,
  centres: readonly Centre[],
  f: Fields,
): DistrictResult {
  const n = blockX.length;
  const totalArea = blockArea.reduce((s, v) => s + v, 0);
  // About one district per 0.45 km² of blocks, clamped to 6..10.
  const target = Math.min(10, Math.max(6, Math.round(totalArea / 450_000)));

  const seeds: number[] = [];
  const nearestBlock = (x: number, y: number): number => {
    let best = 0;
    let bestD = Infinity;
    for (let b = 0; b < n; b++) {
      const d = ((blockX[b] ?? 0) - x) ** 2 + ((blockY[b] ?? 0) - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    return best;
  };
  for (const c of centres) {
    const b = nearestBlock(c.x, c.y);
    if (!seeds.includes(b) && seeds.length < target) {
      seeds.push(b);
    }
  }
  const cost = (b: number, s: number): number => {
    const ax = blockX[b] ?? 0;
    const ay = blockY[b] ?? 0;
    const bx = blockX[s] ?? 0;
    const by = blockY[s] ?? 0;
    const d = Math.hypot(bx - ax, by - ay);
    const steps = Math.ceil(d / 40);
    let wet = 0;
    for (let i = 1; i < steps; i++) {
      if (f.water(ax + ((bx - ax) * i) / steps, ay + ((by - ay) * i) / steps)) {
        wet++;
      }
    }
    return d + wet * 400;
  };
  const best = new Float64Array(n).fill(Infinity);
  const owner = new Int16Array(n);
  const absorb = (seedIndex: number): void => {
    const s = seeds[seedIndex] ?? 0;
    for (let b = 0; b < n; b++) {
      const c = cost(b, s);
      if (c < (best[b] ?? Infinity)) {
        best[b] = c;
        owner[b] = seedIndex;
      }
    }
  };
  seeds.forEach((_, i) => {
    absorb(i);
  });
  while (seeds.length < target && n > seeds.length) {
    let far = -1;
    let farD = -1;
    for (let b = 0; b < n; b++) {
      // Weighted toward big blocks so seeds don't land on traffic islands.
      const d = (best[b] ?? 0) * Math.min(1, Math.sqrt((blockArea[b] ?? 0) / 4000));
      if (d > farD) {
        farD = d;
        far = b;
      }
    }
    if (far < 0) {
      break;
    }
    seeds.push(far);
    absorb(seeds.length - 1);
  }

  // Names.
  const flavour = pickFlavour(nextInt(rng, FLAVOURS.length));
  const used = new Set<string>();
  const name: string[] = [];
  const labelX = new Float64Array(seeds.length);
  const labelY = new Float64Array(seeds.length);
  const pick = (list: readonly string[]): string => list[nextInt(rng, list.length)] ?? '';
  seeds.forEach((s, i) => {
    // Label at the area-weighted middle of the district, on its nearest block.
    let sx = 0;
    let sy = 0;
    let sa = 0;
    for (let b = 0; b < n; b++) {
      if (owner[b] === i) {
        const a = blockArea[b] ?? 0;
        sx += (blockX[b] ?? 0) * a;
        sy += (blockY[b] ?? 0) * a;
        sa += a;
      }
    }
    const mx = sa > 0 ? sx / sa : (blockX[s] ?? 0);
    const my = sa > 0 ? sy / sa : (blockY[s] ?? 0);
    let lb = s;
    let lbD = Infinity;
    for (let b = 0; b < n; b++) {
      if (owner[b] === i) {
        const d = ((blockX[b] ?? 0) - mx) ** 2 + ((blockY[b] ?? 0) - my) ** 2;
        if (d < lbD) {
          lbD = d;
          lb = b;
        }
      }
    }
    labelX[i] = blockX[lb] ?? 0;
    labelY[i] = blockY[lb] ?? 0;

    let candidate = '';
    for (let tries = 0; tries < 50; tries++) {
      if (i === 0 && tries === 0) {
        candidate = flavour.old;
      } else if (i === 1 && tries === 0 && centres.length > 1) {
        candidate = flavour.newTown;
      } else if (tries < 3 && f.waterDistance(mx, my) < 200 && nextFloat(rng) < 0.6) {
        candidate = pick(flavour.water);
      } else if (tries < 3 && f.slope(mx, my) > 0.08 && nextFloat(rng) < 0.6) {
        candidate = pick(flavour.hill);
      } else {
        candidate = pick(flavour.roots) + pick(flavour.suffixes);
      }
      if (!used.has(candidate)) {
        break;
      }
    }
    while (used.has(candidate)) {
      candidate += ' II';
    }
    used.add(candidate);
    name.push(candidate);
  });
  return { block: owner, name, labelX, labelY };
}
