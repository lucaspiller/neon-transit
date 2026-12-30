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
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { edgeLength, inset, signedArea } from '../kit/polygon.ts';
import { shows, showsGlow } from '../kit/detail.ts';
import { box, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { RoofSpot } from '../roofs.ts';
import { condenserBank, ROOF_TONES, roofTone, solarArray } from '../roofs.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  blank,
  facadePaint,
  flatRoof,
  place,
  quarterRandom,
  sideEdges,
  safeInset,
  sampleLot,
  scatter,
  splitAcross,
} from './building.ts';

const SIGN = [0xff2bd6, 0x24e1ff, 0xb4ff2b, 0xffa63d];

/**
 * Facade families: a wall material and the window rhythm that goes with it.
 * Ranges are [min, max]; window sizes are shares of a bay and of a floor.
 */
interface Family {
  readonly colors: readonly number[];
  readonly bay: readonly [number, number];
  readonly winW: readonly [number, number];
  readonly winH: readonly [number, number];
  /** Balconies on the street side are likely (0 to 1). */
  readonly balconies: number;
  /** Vertical fins between bays, on some. */
  readonly fins: number;
}

const FAMILIES = {
  /** Concrete panels with punched windows: the plain later-quarter block. */
  punched: {
    colors: [0x2b2e33, 0x3a3d42, 0x45494f, 0x33302c, 0x2c3436],
    bay: [2.6, 3.6],
    winW: [0.45, 0.65],
    winH: [0.45, 0.6],
    balconies: 0.75,
    fins: 0,
  },
  /** Pale concrete with long bands of glass: post-war modern. */
  ribbon: {
    colors: [0x3d4045, 0x45494f, 0x3a3c3e, 0x42413c],
    bay: [1.6, 2.2],
    winW: [0.86, 0.94],
    winH: [0.36, 0.46],
    balconies: 0.15,
    fins: 0.2,
  },
  /** Dark brick, narrow tall windows: the older blocks between the wars. */
  brick: {
    colors: [0x3b2a24, 0x42302a, 0x3a2c2c, 0x47342a],
    bay: [2.2, 2.8],
    winW: [0.36, 0.46],
    winH: [0.56, 0.68],
    balconies: 0.35,
    fins: 0,
  },
  /** Dark tiles with a close grid of big windows: offices and newer flats. */
  grid: {
    colors: [0x22252a, 0x272a30, 0x2b2a2a, 0x23292a],
    bay: [1.5, 1.9],
    winW: [0.66, 0.78],
    winH: [0.6, 0.72],
    balconies: 0.1,
    fins: 0.55,
  },
  /** Muted render, ochre, slate blue or dusty rose, gone dark with grime. */
  render: {
    colors: [0x3f3a33, 0x34393d, 0x3d3436, 0x383d36],
    bay: [2.8, 3.4],
    winW: [0.42, 0.55],
    winH: [0.5, 0.6],
    balconies: 0.6,
    fins: 0,
  },
} as const satisfies Record<string, Family>;
type FamilyName = keyof typeof FAMILIES;
const FAMILY_NAMES = Object.keys(FAMILIES) as FamilyName[];

/** The massing: one block, a set-back top or podium, or a lower wing beside a taller one. */
type Form = 'slab' | 'setback' | 'podium' | 'wing';

/**
 * A mid-rise block of a later quarter: 5 to 10 floors, shops or lit
 * entrances below, a flat roof with plant and on some solar panels, a
 * billboard on some. The quarter it stands in sets its likely facade family,
 * roof finish and how keen the street is on solar; each building then picks
 * its own height, massing (a slab, a set-back top, a podium, or a taller
 * wing) and rhythm, so a street reads as one place of many buildings.
 */
export function midrise(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;
  const front = input.front;

  // The quarter's character: the same for every building in it.
  const quarter = quarterRandom(input, 101);
  const primary = quarter.pick(FAMILY_NAMES);
  const secondary = quarter.pick(FAMILY_NAMES);
  const solarShare = quarter.pick([0.08, 0.2, 0.35, 0.55]);
  const roofBase = quarter.int(1, ROOF_TONES.length - 2);
  const tall = quarter.int(-1, 1);

  const roll = random.float();
  let familyName = roll < 0.6 ? primary : roll < 0.85 ? secondary : random.pick(FAMILY_NAMES);
  if (input.use === 'office' && (familyName === 'brick' || familyName === 'render')) {
    familyName = random.chance(0.5) ? 'grid' : 'ribbon';
  }
  const family: Family = FAMILIES[familyName];
  const floors = Math.max(
    5,
    Math.min(10, 5 + Math.round(input.density * 4) + tall + random.int(-2, 2)),
  );
  const floorH = random.range(2.9, 3.2);
  const ground = input.retail ? random.range(3.6, 4.2) : floorH;
  const levelZ = (f: number): number => ground + (f - 1) * floorH;
  const wallTop = levelZ(floors);
  const wall = scale(srgb(random.pick(family.colors)), random.range(0.85, 1.15));
  const grid = {
    bay: random.range(...family.bay),
    floor: floorH,
    // Without shops the ground floor has windows like the rest.
    ground: input.retail ? ground : 0,
    winW: random.range(...family.winW),
    winH: random.range(...family.winH),
    lit: random.range(0.22, 0.45),
  };
  const paint = facadePaint(wall, grid, input, random.seed());
  const roof = roofTone(random, roofBase);
  const formRoll = random.float();
  const form: Form =
    formRoll < 0.3 ? 'slab' : formRoll < 0.55 ? 'setback' : formRoll < 0.7 ? 'podium' : 'wing';
  const setbackFloors = random.int(1, 2);
  const setbackDepth = random.range(2, 3.5);
  const wingT = random.range(0.35, 0.65);
  const wingDrop = random.int(2, 4);
  const wingHighFirst = random.chance(0.5);
  const parapet = random.range(0.8, 1.2);
  // The upper part of a podium block is often a newer, lighter build.
  const upperFamily: Family =
    form === 'podium' && random.chance(0.5) ? FAMILIES[random.pick(FAMILY_NAMES)] : family;
  const upperGrid = {
    ...grid,
    ground: 0,
    bay: random.range(...upperFamily.bay),
    winW: random.range(...upperFamily.winW),
    winH: random.range(...upperFamily.winH),
  };
  const upperWall = scale(srgb(random.pick(upperFamily.colors)), random.range(0.85, 1.15));

  // The ground floor. With shops it stands 40 cm back between piers; past
  // where that shows, it is a closed wall with the shops painted on it.
  // Walls onto open ground get windows; the rest are blank party walls.
  const base: Paint = { color: scale(wall, 0.55) };
  const open = (input.open ?? []).filter((e) => e !== front);
  const recessed = input.retail && shows(0.4);
  if (input.retail) {
    const sideWindows = facadePaint(
      scale(wall, 0.7),
      { bay: random.range(3, 4.5), floor: ground, ground: 0, winW: 0.55, winH: 0.5, lit: 0.25 },
      input,
      random.seed(),
    );
    const blankSides = allBut(lot.length, front).filter((e) => !open.includes(e));
    b.add(
      'stone',
      walls(lot, 0, ground, base, { edges: recessed ? blankSides : [...blankSides, front] }),
    );
    if (open.length > 0) {
      b.add('facade', walls(lot, 0, ground, sideWindows, { edges: open, vBase: 0 }));
    }
  } else {
    // A lit lobby door with a canopy over it, where the building is entered.
    const glow = light(random.pick([0xffd9a8, 0xfff1d6, HEX.led]), random.range(0.35, 0.6));
    if (edgeLength(lot, front) > 4 && showsGlow(2, 2.4)) {
      b.add('glow', box(2, 0.06, 2.4, { color: glow }), edgeFrame(lot, front, 0.5, 0, 0.03));
    }
    if (shows(0.2)) {
      b.add('stone', box(3.2, 1.4, 0.2, base), edgeFrame(lot, front, 0.5, 2.7, 0.7));
    }
  }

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

  // The masses above the ground floor. Each roof is listed for its plant.
  const walls0 = input.retail ? ground : 0;
  const roofs: { ring: Polygon; z: number; front: number; main: boolean }[] = [];
  let lowFloors = floors;
  const setback = safeInset(lot, setbackDepth, 3);
  const split = form === 'wing' ? splitAcross(lot, front, wingT) : undefined;
  const upperPaint = facadePaint(upperWall, upperGrid, input, random.seed());
  if ((form === 'setback' || form === 'podium') && setback > 1) {
    // A set-back top: the last floor or 2. A podium: the first floor or 2 full width.
    const k = form === 'setback' ? floors - setbackFloors : setbackFloors;
    const ring = inset(lot, setback);
    lowFloors = k;
    b.add('facade', walls(lot, walls0, levelZ(k), paint, { vBase: 0 }));
    flatRoof(b, lot, levelZ(k), blank(paint), { color: srgb(ROOF_TONES[5]) }, 1);
    b.add(
      'facade',
      walls(ring, levelZ(k), wallTop, form === 'podium' ? upperPaint : paint, { vBase: 0 }),
    );
    roofs.push({ ring: lot, z: levelZ(k), front, main: false });
    roofs.push({ ring, z: wallTop, front, main: true });
  } else if (split !== undefined) {
    // A taller wing beside a lower one, the cut square to the street.
    const lowCount = Math.max(3, floors - wingDrop);
    lowFloors = lowCount;
    const [first, second] = split;
    const high = wingHighFirst ? first : second;
    const low = wingHighFirst ? second : first;
    const lowTop = levelZ(lowCount);
    b.add(
      'facade',
      walls(low.polygon, walls0, lowTop, paint, {
        vBase: 0,
        edges: allBut(low.polygon.length, low.cut),
      }),
    );
    flatRoof(b, low.polygon, lowTop, blank(paint), roof, parapet, [low.cut]);
    b.add(
      'facade',
      walls(high.polygon, walls0, wallTop, paint, {
        vBase: 0,
        edges: allBut(high.polygon.length, high.cut),
      }),
    );
    b.add('facade', walls(high.polygon, lowTop, wallTop, paint, { vBase: 0, edges: [high.cut] }));
    roofs.push({ ring: low.polygon, z: lowTop, front: low.front, main: false });
    roofs.push({ ring: high.polygon, z: wallTop, front: high.front, main: true });
  } else {
    b.add('facade', walls(lot, walls0, wallTop, paint, { vBase: 0 }));
    roofs.push({ ring: lot, z: wallTop, front, main: true });
  }
  const top = roofs.find((r) => r.main) ?? { ring: lot, z: wallTop, front, main: true };
  const roofRing = top.ring;
  const roofZ = top.z;
  flatRoof(b, roofRing, roofZ, blank(paint), roof, parapet);

  // Balconies: a slab and a rail per floor on the street side, below any set-back.
  const balconyW = edgeLength(lot, front) * random.range(0.5, 0.9);
  const balconyD = random.range(1, 1.5);
  if (random.chance(family.balconies) && !(form === 'wing')) {
    const rail: Paint = { color: scale(srgb(HEX.metal), 1.5) };
    for (let f = 1; f < lowFloors; f++) {
      const z = ground + (f - 1) * floorH;
      const frame = edgeFrame(lot, front, 0.5, z, balconyD / 2);
      if (!shows(balconyD)) {
        // Too shallow to stand out: the facade's windows carry the floors.
        continue;
      }
      if (!shows(0.18)) {
        // Slab and rail as one block: a band per floor from far off.
        b.add('stone', box(balconyW, balconyD, 1.18, { color: scale(wall, 1.2) }), frame);
        continue;
      }
      b.add('stone', box(balconyW, balconyD, 0.18, { color: scale(wall, 1.2) }), frame);
      b.add(
        'metal',
        box(balconyW, 0.05, 1, rail),
        frame.clone().multiply(place(0, balconyD / 2, 0.18)),
      );
    }
  }

  // Fins: vertical piers between bays up the street front, a rhythm that reads from the street.
  if (random.chance(family.fins) && shows(0.3)) {
    const width = edgeLength(lot, front);
    const count = Math.floor(width / (grid.bay * 2));
    const finTop = levelZ(lowFloors);
    for (let i = 1; i < count; i++) {
      b.add(
        'stone',
        box(0.3, 0.35, finTop - ground, { color: scale(wall, 1.3) }),
        edgeFrame(lot, front, i / count, ground, 0.17),
      );
    }
  }

  // Roof plant on the main roof: a stair hut, a tank, a bank of condensers or loose
  // AC units, an aerial or 2; on some, solar panels in what room is left.
  const solar = random.chance(solarShare);
  const bank = random.chance(0.45);
  const keep: RoofSpot[] = [];
  const inner = inset(roofRing, 0.3);
  const sizes = solar ? [2, 1.6, 2.2, 0.5] : [2, 1.6, 2.2, 0.8, 0.8, 0.7, 0.5, 0.5];
  const spots = scatter(random, inner, sizes, 0.4);
  for (const [i, [x, y, r]] of spots.entries()) {
    const at = place(x, y, roofZ, random.range(0, Math.PI * 2));
    keep.push([x, y, r]);
    if (i === 0) {
      b.include(
        roofHut(random, random.range(2.5, 3.5), random.range(2.5, 3.2), 2.6, {
          color: scale(wall, 0.9),
        }),
        at,
      );
    } else if (i === 1 && random.chance(0.6)) {
      b.include(waterTank(random), at);
    } else if (i === 2 && bank) {
      b.include(condenserBank(random, 2, random.int(1, 2)), at);
    } else if (i < 6) {
      b.include(acUnit(random), at);
    } else {
      b.include(antenna(random, random.range(2, 5), false), at);
    }
  }

  // A rooftop billboard facing the street, on some.
  if (random.chance(0.35)) {
    const width = Math.min(edgeLength(roofRing, top.front) * 0.7, random.range(6, 10));
    const frame = edgeFrame(roofRing, top.front, 0.5, roofZ, -1.5);
    b.include(
      billboard(random, width, width * random.range(0.3, 0.45), light(random.pick(SIGN), 1)),
      frame,
    );
    const e = frame.elements;
    keep.push([e[12], e[13], width / 2]);
  }
  if (solar && signedArea(roofRing) > 70) {
    solarArray(b, random, roofRing, roofZ, keep);
  }

  // The lower roof: a terrace or a wing's roof, seen from above beside the main one.
  for (const lower of roofs.filter((r) => !r.main)) {
    const ring = inset(lower.ring, 0.3);
    if (form === 'wing' && solar && signedArea(lower.ring) > 60) {
      solarArray(b, random, lower.ring, lower.z, []);
      continue;
    }
    const plant = scatter(random, ring, [1.2, 0.8, 0.8], 0.6);
    for (const [x, y] of plant) {
      if (form === 'wing') {
        b.include(acUnit(random), place(x, y, lower.z, random.range(0, Math.PI)));
      } else {
        b.include(planter(random), place(x, y, lower.z, random.range(0, Math.PI)));
      }
    }
  }

  // Night accents from a seed of their own, so the rest of the building stays as it was.
  const accents = new Random(input.seed * 31 + 7);
  // A cool strip along the parapet, picking the roof out of the dark.
  if (accents.chance(0.35)) {
    const cool = light(accents.pick([HEX.led, 0x24e1ff, 0x9fd8ff]), accents.range(1.5, 2.5));
    b.include(parapetStrip(roofRing, roofZ + (shows(parapet) ? parapet : 0), cool));
  }
  // A poster wrapped over a side wall's windows, on some: most of those whose
  // wall faces open ground (a side street, a square), where it is seen.
  const posterTop = levelZ(lowFloors);
  const openWalls = open.filter((e) => edgeLength(lot, e) >= 9);
  const side = longest(lot, openWalls.length > 0 ? openWalls : sideEdges(lot, front));
  const sideLength = side === undefined ? 0 : edgeLength(lot, side);
  if (side !== undefined && sideLength >= 9 && accents.chance(openWalls.length > 0 ? 0.8 : 0.3)) {
    const width = Math.min(sideLength * 0.6, accents.range(7, 11));
    const height = Math.min((posterTop - ground) * 0.8, width * accents.range(1, 1.5));
    const z = ground + (posterTop - ground - height) * 0.5;
    b.include(poster(accents, width, height), edgeFrame(lot, side, 0.5, z, 0.02));
  }
  return b.build();
}

/** A planter on a roof terrace: a dark box of earth and a low shrub. */
function planter(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const w = random.range(1.2, 2.4);
  const d = random.range(0.6, 0.9);
  const green: Vec3 = scale(srgb(random.pick([0x1d2a1a, 0x22301c, 0x1a2620])), 1.2);
  if (!shows(d * 0.5)) {
    return b.build();
  }
  b.add('stone', box(w, d, 0.5, { color: srgb(0x2e2a26) }));
  b.add('stone', box(w * 0.9, d * 0.8, 0.45, { color: green }), place(0, 0, 0.5));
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
