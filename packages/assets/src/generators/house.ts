import { chimney, dish } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { centroid, edgeLength, inset } from '../kit/polygon.ts';
import { shows, showsGlow } from '../kit/detail.ts';
import { box, cap, loft, walls } from '../kit/shapes.ts';
import { HEX, light, srgb } from '../palette.ts';
import { balcony, bike, entrance, fascia, wallLook } from './house-trim.ts';
import { coveringPaint, pickCovering, roofTrim } from './roof-trim.ts';
import { Random } from '../random.ts';
import type { BuildingInput } from './building.ts';
import { slopePanels } from '../roofs.ts';
import {
  AssetBuilder,
  facadePaint,
  place,
  quarterRandom,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

/** Roof tiles: dark slate, brown and a dull red. */
const TILE = [0x1c1e24, 0x2a1d18, 0x34201a, 0x22201e];

/**
 * A house or small block of the outskirts: 1 to 3 floors, a hipped roof, a
 * lit door and a chimney. The low, dark filler that the taller blocks stand
 * out from.
 */
export function house(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;
  const front = input.front;

  const floors = Math.max(1, Math.min(3, 1 + Math.round(input.density * 5) + random.int(0, 1)));
  const floorH = random.range(2.8, 3.1);
  const wallTop = floors * floorH;
  const { style, color: wall } = wallLook(random);
  const bay = random.range(2.6, 3.4);
  const paint = facadePaint(
    wall,
    {
      bay,
      floor: floorH,
      ground: 0,
      winW: random.range(0.35, 0.45),
      winH: random.range(0.45, 0.55),
      lit: random.range(0.3, 0.46),
      style,
    },
    input,
    random.seed(),
  );
  // Ground 0: the ground floor gets windows too.
  b.add('facade', walls(lot, 0, wallTop, paint));

  // Hipped roof: eaves overhang, then a slope up to a ridge ring.
  // The old tile pick's two rolls stay, so the rest of the house rolls as before.
  random.pick(TILE);
  random.range(0.8, 1.2);
  // Its covering rolls on a stream of its own, so nothing else about the house moves.
  const cover = pickCovering(new Random(input.seed * 53 + 11));
  const tile: Paint = coveringPaint(cover);
  // Past where the 35 cm overhang shows, the roof starts at the walls, and
  // nothing is left to see under it.
  const overhang = shows(0.35);
  const eaves = overhang ? inset(lot, -0.35) : lot;
  const d = safeInset(lot, random.range(2.5, 4), 0.6);
  const ridge = inset(lot, d);
  const rise = Math.min(4, d * random.range(0.6, 0.9));
  b.add(
    'roof',
    loft(
      [
        { polygon: eaves, z: wallTop - 0.1 },
        { polygon: ridge, z: wallTop + rise },
      ],
      tile,
      { bottom: overhang, top: true },
    ),
  );

  fascia(b, eaves, wallTop, random.chance(0.5) ? srgb(0xb4aea4) : srgb(0x1a1c20));
  roofTrim(
    b,
    lot,
    eaves,
    ridge,
    wallTop - 0.1,
    wallTop + rise,
    cover,
    new Random(input.seed * 59 + 3),
  );

  // Panels on the sunny slope of some roofs, more in some streets than others.
  const solarShare = quarterRandom(input, 401).pick([0.1, 0.25, 0.45]);
  if (random.chance(solarShare)) {
    const outer = inset(lot, -0.35);
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i] ?? [0, 0];
      const c = outer[(i + 1) % outer.length] ?? a;
      const r1 = ridge[(i + 1) % ridge.length] ?? c;
      const r0 = ridge[i] ?? a;
      // Laid out on the full eaves so every detail level agrees, whatever the overhang.
      const z0 = wallTop - 0.1;
      if (
        slopePanels(b, [
          [a[0], a[1], z0],
          [c[0], c[1], z0],
          [r1[0], r1[1], wallTop + rise],
          [r0[0], r0[1], wallTop + rise],
        ])
      ) {
        break;
      }
    }
  }

  // Front door under a canopy with a porch lamp, the brightest thing about the place. In
  // the middle, where people come out (the simulation's door) and the path is.
  const width = edgeLength(lot, front);
  const t = 0.5;
  if (width > 3) {
    entrance(b, lot, front, t, random);
    // A bike by the door at some, on a stream of its own.
    const extra = new Random(input.seed * 29 + 5);
    if (extra.chance(0.3) && width > 6) {
      bike(b, lot, front, t, extra.pick([-1, 1]) * extra.range(1.5, 2.2), extra);
    }
    if (random.chance(0.7) && showsGlow(0.2, 0.25)) {
      b.add(
        'glow',
        box(0.2, 0.15, 0.25, { color: light(HEX.sodium, random.range(2, 3.5)) }),
        edgeFrame(lot, front, t, 2.35, 0.1),
      );
    }
  }
  // A balcony on some, in a bay off the door's.
  const count = Math.round(width / bay);
  if (floors >= 2 && count >= 3 && random.chance(0.45)) {
    const reach = (width / count) * 0.9;
    const bays = Array.from({ length: count }, (_, k) => k).filter(
      (k) => Math.abs(((k + 0.5) * width) / count - width / 2) > reach,
    );
    const k = random.pick(bays);
    balcony(
      b,
      lot,
      front,
      (k + 0.5) / count,
      1 + random.int(0, floors - 2),
      floorH,
      Math.min(2.3, (width / count) * 0.8),
      random,
    );
  }

  // A chimney through the roof, a dish on some.
  const [cx, cy] = centroid(ridge);
  const spots = scatter(random, inset(lot, 0.8), [0.6, 0.5], 0.2);
  for (const [i, [x, y]] of spots.entries()) {
    if (i === 0) {
      b.include(
        chimney(random, rise + random.range(0.6, 1.4)),
        place(x, y, wallTop, random.range(0, Math.PI)),
      );
    } else if (random.chance(0.3)) {
      b.include(dish(random), place(x, y, wallTop + rise * 0.3, Math.atan2(y - cy, x - cx)));
    }
  }
  if (spots.length === 0) {
    b.add('roof', cap(ridge, wallTop + rise, tile));
  }
  return b.build();
}

/** An outskirts lot for contact sheets. */
export function sampleHouse(random: Random, seed: number): BuildingInput {
  return {
    footprint: sampleLot(random, random.range(8, 14), random.range(8, 12)),
    front: 0,
    density: random.range(0, 0.4),
    use: 'homes',
    secondUse: 'homes',
    retail: false,
    seed,
  };
}
