import {
  acUnit,
  antenna,
  billboard,
  parapetStrip,
  poster,
  roofHut,
  shopfront,
  waterTank,
} from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { edgeLength, inset } from '../kit/polygon.ts';
import { shows } from '../kit/detail.ts';
import { box, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  blank,
  facadePaint,
  flatRoof,
  place,
  sideEdges,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

const CONCRETE = [0x2b2e33, 0x3a3d42, 0x45494f, 0x33302c, 0x2c3436];
const SIGN = [0xff2bd6, 0x24e1ff, 0xb4ff2b, 0xffa63d];

/**
 * A mid-rise block of a later quarter: 5 to 10 floors of concrete, balconies
 * on the street side, shops below, a flat roof crowded with plant, and
 * sometimes a set-back top floor or a billboard.
 */
export function midrise(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;
  const front = input.front;

  const floors = Math.max(5, Math.min(10, 5 + Math.round(input.density * 4) + random.int(-1, 1)));
  const floorH = random.range(2.9, 3.2);
  const ground = input.retail ? random.range(3.6, 4.2) : floorH;
  const wallTop = ground + (floors - 1) * floorH;
  const concrete = scale(srgb(random.pick(CONCRETE)), random.range(0.85, 1.15));
  const grid = {
    bay: random.range(2.6, 3.6),
    floor: floorH,
    ground,
    winW: random.range(0.45, 0.65),
    winH: random.range(0.45, 0.6),
    lit: random.range(0.22, 0.45),
  };
  const paint = facadePaint(concrete, grid, input, random.seed());

  b.add('facade', walls(lot, ground, wallTop, paint, { vBase: 0 }));
  const base: Paint = { color: scale(concrete, 0.55) };
  // The shops stand 40 cm back between piers; past where that shows, the
  // ground floor is a closed wall with the shops painted on it.
  const recessed = input.retail && shows(0.4);
  b.add('stone', walls(lot, 0, ground, base, recessed ? { edges: allBut(lot.length, front) } : {}));

  if (input.retail) {
    const width = edgeLength(lot, front);
    const shops = Math.max(1, Math.round(width / random.range(6, 9)));
    const shopW = width / shops;
    for (let i = 0; i < shops; i++) {
      const color = light(random.pick(SIGN), 1);
      b.include(
        shopfront(random, shopW - 0.6, ground - 0.2, color),
        edgeFrame(lot, front, (i + 0.5) / shops, 0),
      );
      if (recessed) {
        b.add('stone', box(0.6, 0.4, ground, base), edgeFrame(lot, front, i / shops, 0, -0.2));
      }
    }
    if (recessed) {
      b.add('stone', box(0.6, 0.4, ground, base), edgeFrame(lot, front, 1, 0, -0.2));
      b.add(
        'stone',
        box(width, 0.1, ground, { color: scale(base.color, 0.5) }),
        edgeFrame(lot, front, 0.5, 0, -1.8),
      );
    }
    // A canopy over the shops.
    if (shows(1.2)) {
      b.add('stone', box(width, 1.2, 0.2, base), edgeFrame(lot, front, 0.5, ground - 0.2, 0.6));
    }
  }

  // Balconies: a slab and a rail per floor on the street side.
  if (random.chance(0.75)) {
    const width = edgeLength(lot, front) * random.range(0.5, 0.9);
    const depth = random.range(1, 1.5);
    const rail: Paint = { color: scale(srgb(HEX.metal), 1.5) };
    for (let f = 1; f < floors; f++) {
      const z = ground + (f - 1) * floorH;
      const frame = edgeFrame(lot, front, 0.5, z, depth / 2);
      if (!shows(depth)) {
        // Too shallow to stand out: the facade's windows carry the floors.
        continue;
      }
      if (!shows(0.18)) {
        // Slab and rail as one block: a band per floor from far off.
        b.add('stone', box(width, depth, 1.18, { color: scale(concrete, 1.2) }), frame);
        continue;
      }
      b.add('stone', box(width, depth, 0.18, { color: scale(concrete, 1.2) }), frame);
      b.add('metal', box(width, 0.05, 1, rail), frame.clone().multiply(place(0, depth / 2, 0.18)));
    }
  }

  // Set-back top floor on some.
  let roofZ = wallTop;
  let roofRing = lot;
  const setback = safeInset(lot, random.range(2, 3.5), 3);
  if (setback > 1 && random.chance(0.4)) {
    flatRoof(b, lot, wallTop, blank(paint), { color: srgb(0x15161a) }, 1);
    roofRing = inset(lot, setback);
    const topPaint = facadePaint(concrete, { ...grid, ground: 0 }, input, random.seed());
    b.add('facade', walls(roofRing, wallTop, wallTop + floorH, topPaint, { vBase: wallTop }));
    roofZ = wallTop + floorH;
  }
  const parapet = random.range(0.8, 1.2);
  flatRoof(b, roofRing, roofZ, blank(paint), { color: srgb(0x15161a) }, parapet);

  // Roof plant: a stair hut, a tank, AC units, an aerial or 2.
  const inner = inset(roofRing, 0.3);
  const sizes = [2, 1.6, 0.8, 0.8, 0.8, 0.7, 0.5, 0.5];
  const spots = scatter(random, inner, sizes, 0.4);
  for (const [i, [x, y]] of spots.entries()) {
    const at = place(x, y, roofZ, random.range(0, Math.PI * 2));
    if (i === 0) {
      b.include(
        roofHut(random, random.range(2.5, 3.5), random.range(2.5, 3.2), 2.6, {
          color: scale(concrete, 0.9),
        }),
        at,
      );
    } else if (i === 1 && random.chance(0.6)) {
      b.include(waterTank(random), at);
    } else if (i < 6) {
      b.include(acUnit(random), at);
    } else {
      b.include(antenna(random, random.range(2, 5), false), at);
    }
  }

  // A rooftop billboard facing the street, on some.
  if (random.chance(0.35)) {
    const width = Math.min(edgeLength(roofRing, front) * 0.7, random.range(6, 10));
    b.include(
      billboard(random, width, width * random.range(0.3, 0.45), light(random.pick(SIGN), 1)),
      edgeFrame(roofRing, front, 0.5, roofZ, -1.5),
    );
  }

  // Night accents from a seed of their own, so the rest of the building stays as it was.
  const accents = new Random(input.seed * 31 + 7);
  // A cool strip along the parapet, picking the roof out of the dark.
  if (accents.chance(0.35)) {
    const cool = light(accents.pick([HEX.led, 0x24e1ff, 0x9fd8ff]), accents.range(1.5, 2.5));
    b.include(parapetStrip(roofRing, roofZ + (shows(parapet) ? parapet : 0), cool));
  }
  // A poster wrapped over a side wall's windows, on some.
  const side = longest(lot, sideEdges(lot, front));
  const sideLength = side === undefined ? 0 : edgeLength(lot, side);
  if (side !== undefined && sideLength >= 9 && accents.chance(0.3)) {
    const width = Math.min(sideLength * 0.6, accents.range(7, 11));
    const height = Math.min((wallTop - ground) * 0.8, width * accents.range(1, 1.5));
    const z = ground + (wallTop - ground - height) * 0.5;
    b.include(poster(accents, width, height), edgeFrame(lot, side, 0.5, z, 0.02));
  }
  return b.build();
}

/** Of some edges, the longest. */
function longest(lot: Polygon, edges: readonly number[]): number | undefined {
  let best: number | undefined;
  for (const i of edges) {
    if (best === undefined || edgeLength(lot, i) > edgeLength(lot, best)) {
      best = i;
    }
  }
  return best;
}

function allBut(n: number, skip: number): number[] {
  return Array.from({ length: n }, (_, i) => i).filter((i) => i !== skip);
}

/** A typical later-quarter lot for contact sheets. */
export function sampleMidrise(random: Random, seed: number): BuildingInput {
  return {
    footprint: sampleLot(random, random.range(16, 26), random.range(13, 22)),
    front: 0,
    density: random.range(0.3, 0.9),
    use: 'homes',
    secondUse: random.pick(['homes', 'office', 'school'] as const),
    retail: random.chance(0.7),
    seed,
  };
}
