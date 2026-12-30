import { bladeSign, chimney, antenna, dish, acUnit, poster, shopfront } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { centroid, edgeLength, inset } from '../kit/polygon.ts';
import { shows, showsGlow } from '../kit/detail.ts';
import { box, cap, extrude, loft, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  backEdge,
  blank,
  facadePaint,
  place,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

/** Dark plaster colours of the old core, before stains. */
const PLASTER = [0x4a3a28, 0x4a2e30, 0x26393b, 0x3c3a38, 0x4c463c, 0x3e2c24, 0x33303d];
/** Neon for shop signs: retail magenta most of the time. */
const SIGN = [0xff2bd6, 0xff2bd6, 0x24e1ff, 0xb4ff2b, 0xffa63d, 0xff4a1c];

/**
 * An old-core tenement: narrow, 4 to 7 floors, shop on the street side, a
 * cornice and a mansard roof with dormers and chimneys. Side walls are
 * blank, as party walls.
 */
export function tenement(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;
  const front = input.front;
  const back = backEdge(lot, front);

  const floors = Math.max(4, Math.min(7, 3 + Math.round(input.density * 3) + random.int(-1, 1)));
  const floorH = random.range(3.1, 3.5);
  const ground = input.retail ? random.range(3.8, 4.4) : floorH;
  const wallTop = ground + (floors - 1) * floorH;
  const plaster = scale(srgb(random.pick(PLASTER)), random.range(0.85, 1.15));
  const paint = facadePaint(
    plaster,
    {
      bay: random.range(2.3, 3),
      floor: floorH,
      ground,
      winW: random.range(0.4, 0.5),
      winH: random.range(0.5, 0.62),
      lit: random.range(0.28, 0.48),
    },
    input,
    random.seed(),
  );
  const rustic: Paint = { color: scale(plaster, 0.6) };

  // Upper floors: windows front and back, blank party walls at the sides.
  b.add('facade', walls(lot, ground, wallTop, paint, { vBase: 0, edges: [front, back] }));
  b.add(
    'facade',
    walls(lot, ground, wallTop, blank(paint), {
      vBase: 0,
      edges: sideAndOther(lot.length, front, back),
    }),
  );
  // Ground floor: rusticated, open on the street side where the shop is.
  // The shop stands 25 cm back between piers; past where that shows, the
  // ground floor is a closed wall with the shop painted on it.
  const recessed = input.retail && shows(0.25);
  const groundEdges = recessed ? allBut(lot.length, front) : allBut(lot.length, -1);
  b.add('stone', walls(lot, 0, ground, rustic, { edges: groundEdges }));
  // The ledge over the ground floor: 12 cm proud, gone in the facade from far off.
  if (shows(0.12)) {
    b.add('stone', extrude(inset(lot, -0.12), 0.25, rustic), place(0, 0, ground - 0.25));
  }

  if (input.retail) {
    const width = edgeLength(lot, front);
    const shopW = Math.max(2, width - random.range(1, 1.8));
    const signColor = light(random.pick(SIGN), 1);
    b.include(shopfront(random, shopW, ground - 0.25, signColor), edgeFrame(lot, front, 0.5, 0));
    // Piers either side of the shop and a back wall behind the glass.
    const pier = (width - shopW) / 2;
    if (recessed) {
      for (const t of [pier / 2 / width, 1 - pier / 2 / width]) {
        b.add('stone', box(pier, 0.5, ground, rustic), edgeFrame(lot, front, t, 0, -0.25));
      }
      b.add(
        'stone',
        box(shopW, 0.1, ground, { color: scale(rustic.color, 0.5) }),
        edgeFrame(lot, front, 0.5, 0, -1.6),
      );
    }
  }

  // Cornice.
  const cornice = scale(plaster, 1.25);
  // 30 cm proud: past that, the wall's top is all there is.
  if (shows(0.3)) {
    b.add(
      'stone',
      extrude(inset(lot, -0.3), 0.4, { color: cornice }, { bevel: 0.12 }),
      place(0, 0, wallTop),
    );
  }
  // Without the cornice, the roof sits on the walls.
  const eaves = shows(0.3) ? wallTop + 0.4 : wallTop;

  // Mansard: a steep slope up to a small flat top.
  const slate: Paint = { color: scale(srgb(0x1e2128), random.range(0.8, 1.2)) };
  const d = safeInset(lot, random.range(1.8, 2.6), 1.2);
  const rise = random.range(2.6, 3.4);
  const roofTop = eaves + rise;
  const topRing = inset(lot, d);
  b.add(
    'roof',
    loft(
      [
        { polygon: inset(lot, -0.2), z: eaves },
        { polygon: topRing, z: roofTop },
      ],
      slate,
    ),
  );
  b.add('roof', cap(topRing, roofTop, { color: scale(slate.color, 0.8) }));

  // Dormers on the front slope, lit like the windows below.
  const frontLength = edgeLength(lot, front);
  const dormers = Math.max(1, Math.floor(frontLength / random.range(2.6, 3.4)));
  const litShare = paint.windows?.[2] ?? 0.3;
  for (let i = 0; i < dormers; i++) {
    const t = (i + 0.5) / dormers;
    const frame = edgeFrame(lot, front, t, eaves + rise * 0.25, -d * 0.45 - 0.2);
    const dormer = shows(1.2);
    if (dormer) {
      b.add(
        'stone',
        box(1.2, 1.3, 1.5, { color: cornice }),
        frame.clone().multiply(place(0, -0.65, 0)),
      );
    }
    // The roof overhangs the dormer by 10 cm.
    if (dormer && shows(0.1)) {
      b.add('roof', box(1.4, 1.5, 0.15, slate), frame.clone().multiply(place(0, -0.65, 1.5)));
    }
    const glass: Paint = random.chance(litShare)
      ? { color: light(0xffa63d, random.range(1.5, 2.6)) }
      : { color: srgb(HEX.glass) };
    const lit = glass.color[0] > 0.5;
    if (lit ? showsGlow(0.7, 0.9) : dormer) {
      b.add(
        lit ? 'glow' : 'glass',
        box(0.7, 0.04, 0.9, glass),
        frame.clone().multiply(place(0, 0.01, 0.3)),
      );
    }
  }

  // Chimneys come up through the roof; plant and aerials sit on the flat top.
  const spots = scatter(random, topRing, [1, 0.8, 0.7, 0.6, 0.6], 0.3);
  const [cx, cy] = centroid(topRing);
  for (const [i, [x, y]] of spots.entries()) {
    const at = place(x, y, roofTop);
    if (i < 2) {
      b.include(
        chimney(random, random.range(1, 2)),
        place(x, y, roofTop - 0.6, random.range(0, Math.PI)),
      );
    } else if (i === 2 && random.chance(0.7)) {
      b.include(acUnit(random), at);
    } else if (random.chance(0.5)) {
      b.include(dish(random), place(x, y, roofTop, Math.atan2(y - cy, x - cx)));
    } else {
      b.include(antenna(random, random.range(2, 4), false), at);
    }
  }

  // A blade sign on the street side, high up, on about half of them.
  if (random.chance(input.retail ? 0.55 : 0.2)) {
    const t = random.pick([0.12, 0.88]);
    const height = Math.min(wallTop - ground - 1, random.range(3, 6));
    b.include(
      bladeSign(random, height, light(random.pick(SIGN), 1)),
      edgeFrame(lot, front, t, ground + 0.8),
    );
  }

  // A wall-mounted AC unit or 2 on the back.
  for (let i = random.int(0, 2); i > 0; i--) {
    b.include(
      acUnit(random),
      edgeFrame(
        lot,
        back,
        random.range(0.2, 0.8),
        ground + floorH * random.int(0, floors - 2) + 0.3,
        0.35,
      ),
    );
  }

  // A poster on a party wall, from a seed of its own so the rest stays as it was.
  // Where a neighbour stands against the wall, the neighbour hides it.
  const accents = new Random(input.seed * 31 + 7);
  const sides = sideAndOther(lot.length, front, back).filter((i) => edgeLength(lot, i) >= 7);
  if (sides.length > 0 && wallTop - ground > 6 && accents.chance(0.35)) {
    const side = accents.pick(sides);
    const width = Math.min(edgeLength(lot, side) * 0.65, accents.range(5, 8));
    const height = Math.min(wallTop - ground - 1, width * accents.range(1.1, 1.6));
    b.include(
      poster(accents, width, height),
      edgeFrame(lot, side, 0.5, ground + (wallTop - ground - height) * 0.6, 0.02),
    );
  }
  return b.build();
}

function allBut(n: number, skip: number): number[] {
  return Array.from({ length: n }, (_, i) => i).filter((i) => i !== skip);
}

function sideAndOther(n: number, front: number, back: number): number[] {
  return allBut(n, front).filter((i) => i !== back);
}

/** A typical old-core lot for contact sheets. */
export function sampleTenement(random: Random, seed: number): BuildingInput {
  return {
    footprint: sampleLot(random, random.range(7, 12), random.range(11, 17)),
    front: 0,
    density: random.range(0.6, 1),
    use: 'homes',
    secondUse: random.pick(['homes', 'office', 'leisure'] as const),
    retail: random.chance(0.8),
    seed,
  };
}
