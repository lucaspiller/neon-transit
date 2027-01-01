import {
  acUnit,
  antenna,
  billboard,
  parapetStrip,
  poster,
  roofHut,
  waterTank,
} from '../components.ts';
import { shopfront } from '../shopfront.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import type { Vec2 } from '../kit/polygon.ts';
import { alongEdge, ccw, edgeLength, edgeNormal, inset, signedArea } from '../kit/polygon.ts';
import { shows, showsGlow, showsLine } from '../kit/detail.ts';
import { box, cap, cylinder, extrude, lathe, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { shopPlan, soloPlan } from '../signage.ts';
import { cornerSign, focalColor, roofSign } from '../focal.ts';
import { wallLook } from './house-trim.ts';
import type { RoofSpot } from '../roofs.ts';
import { condenserBank, ROOF_TONES, roofTone, solarArray } from '../roofs.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  backEdge,
  blank,
  facadePaint,
  flatRoof,
  place,
  quarterNeon,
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
  // The details added since (the lobby, relief, terraces) roll from a stream
  // of their own, so each block's form and plant are as they always were.
  const detail = new Random(input.seed * 53 + 11);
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
  // A lofty ground floor: shops, or a lobby and glazing behind piers.
  const ground = input.retail ? random.range(3.6, 4.2) : detail.range(3.5, 4);
  const levelZ = (f: number): number => ground + (f - 1) * floorH;
  const wallTop = levelZ(floors);
  const family0 = scale(srgb(random.pick(family.colors)), random.range(0.85, 1.15));
  // Flats are brick or render, their own to each block (a stream of its own).
  const homes = input.use === 'homes';
  const look = wallLook(new Random(input.seed * 71 + 3));
  const wall = homes ? look.color : family0;
  const grid = {
    bay: random.range(...family.bay),
    floor: floorH,
    ground,
    winW: random.range(...family.winW),
    winH: random.range(...family.winH),
    lit: homes ? random.range(0.3, 0.5) : random.range(0.2, 0.4),
    style: homes ? look.style : 0,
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
  const upperFamily0 = scale(srgb(random.pick(upperFamily.colors)), random.range(0.85, 1.15));
  // A podium's upper part is often another finish: render over brick, or the reverse.
  const upperLook = wallLook(new Random(input.seed * 71 + 4));
  const upperWall = homes && form === 'podium' ? upperLook.color : homes ? wall : upperFamily0;
  if (homes && form === 'podium') {
    upperGrid.style = upperLook.style;
  }

  // The ground floor. With shops it stands 40 cm back between piers; past
  // where that shows, it is a closed wall with the shops painted on it.
  // Without shops, deep glazing between piers and a recessed, lit lobby
  // under a canopy. The back and walls onto open ground get windows; the
  // rest are blank party walls.
  const base: Paint = { color: scale(wall, 0.55) };
  const open = (input.open ?? []).filter((e) => e !== front);
  const back = backEdge(lot, front);
  const recessed = input.retail && shows(0.4);
  const sides = input.retail ? random : detail;
  const sideWindows = facadePaint(
    scale(wall, 0.7),
    { bay: sides.range(3, 4.5), floor: ground, ground: 0, winW: 0.55, winH: 0.5, lit: 0.25 },
    input,
    sides.seed(),
  );
  const windowedSides = input.retail ? open : [...new Set([back, ...open])];
  const blankSides = allBut(lot.length, front).filter((e) => !windowedSides.includes(e));
  b.add(
    'stone',
    walls(lot, 0, ground, base, {
      edges: recessed || !input.retail ? blankSides : [...blankSides, front],
    }),
  );
  if (windowedSides.length > 0) {
    b.add('facade', walls(lot, 0, ground, sideWindows, { edges: windowedSides, vBase: 0 }));
  }
  if (!input.retail) {
    const warm = random.pick([0xffb45c, 0xffc070, 0xffa63d]);
    lobby(b, detail, lot, front, ground, wall, input, warm, random.range(0.8, 1));
  }

  if (input.retail) {
    const width = edgeLength(lot, front);
    const shops = Math.max(1, Math.round(width / random.range(6, 9)));
    const shopW = width / shops;
    const plan = input.signs ?? soloPlan(true, input.seed);
    const { roles, own } = shopPlan(plan, shops, input.seed);
    const neon = quarterNeon(input);
    for (let i = 0; i < shops; i++) {
      const color = light(random.pick(quarterNeon(input)), 1);
      b.include(
        shopfront(
          random,
          shopW - 0.6,
          ground - 0.2,
          color,
          detail,
          roles[i],
          Math.min(6.5, ground + floorH),
          i === own ? plan.focal : undefined,
          plan.focal === undefined ? undefined : focalColor(neon, plan.focal, input.seed),
        ),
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
  const walls0 = ground;
  const roofs: { ring: Polygon; z: number; front: number; main: boolean; cut?: number }[] = [];
  // The masses' street walls, for relief: the ring, its street edge, and floors up to.
  const masses: { ring: Polygon; front: number; z0: number; z1: number }[] = [];
  // Where a door opens onto a lower roof from the part above it.
  let terraceDoor: { ring: Polygon; edge: number; z: number } | undefined;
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
    masses.push({ ring: lot, front, z0: ground, z1: levelZ(k) });
    masses.push({ ring, front, z0: levelZ(k), z1: wallTop });
    terraceDoor = { ring, edge: front, z: levelZ(k) };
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
    roofs.push({ ring: low.polygon, z: lowTop, front: low.front, main: false, cut: low.cut });
    roofs.push({ ring: high.polygon, z: wallTop, front: high.front, main: true });
    masses.push({ ring: low.polygon, front: low.front, z0: ground, z1: lowTop });
    masses.push({ ring: high.polygon, front: high.front, z0: ground, z1: wallTop });
    terraceDoor = { ring: high.polygon, edge: high.cut, z: lowTop };
  } else {
    b.add('facade', walls(lot, walls0, wallTop, paint, { vBase: 0 }));
    roofs.push({ ring: lot, z: wallTop, front, main: true });
    masses.push({ ring: lot, front, z0: ground, z1: wallTop });
  }
  const top = roofs.find((r) => r.main) ?? { ring: lot, z: wallTop, front, main: true };
  const roofRing = top.ring;
  const roofZ = top.z;
  flatRoof(b, roofRing, roofZ, blank(paint), roof, parapet);

  // Relief on each mass's street wall, so no block is a flat sheet of
  // windows: balconies, fins between bays, or a ledge at every floor.
  const balconyShare = random.range(0.5, 0.9);
  const balconyD = random.range(1, 1.5);
  const hasBalconies = random.chance(family.balconies);
  const hasFins = random.chance(family.fins);
  const relief = hasBalconies ? 'balconies' : hasFins ? 'fins' : 'bands';
  const ledge: Paint = { color: scale(wall, 1.3) };
  const rail: Paint = { color: scale(srgb(HEX.metal), 1.5) };
  for (const mass of masses) {
    const width = edgeLength(mass.ring, mass.front);
    const height = mass.z1 - mass.z0;
    if (height < floorH * 1.5 || width < 4) {
      continue;
    }
    if (relief === 'balconies') {
      const balconyW = width * balconyShare;
      for (let z = mass.z0; z < mass.z1 - floorH * 0.5; z += floorH) {
        const frame = edgeFrame(mass.ring, mass.front, 0.5, z, balconyD / 2);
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
    } else if (relief === 'fins') {
      // 40 cm deep, every 2 bays, full height: the rhythm reads from the street and above.
      const count = Math.max(2, Math.round(width / (grid.bay * 2)));
      if (shows(0.4)) {
        for (let i = 0; i <= count; i++) {
          const t = Math.min(0.985, Math.max(0.015, i / count));
          b.add(
            'stone',
            box(0.3, 0.4, height, ledge),
            edgeFrame(mass.ring, mass.front, t, mass.z0, 0.2),
          );
        }
      }
    } else if (shows(0.25)) {
      // A ledge 30 cm proud at each floor, a thicker one over the ground floor.
      for (let z = mass.z0; z < mass.z1 - floorH * 0.5; z += floorH) {
        const thick = z === mass.z0 ? 0.45 : 0.22;
        b.add(
          'stone',
          box(width + 0.3, 0.3, thick, ledge),
          edgeFrame(mass.ring, mass.front, 0.5, z - thick / 2, 0.15),
        );
      }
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

  // A rooftop billboard facing the street: the ad plan's, or on some when there is no plan.
  const rolled = random.chance(0.35);
  const ownBoard = input.ads === undefined ? rolled : input.ads.billboard !== undefined;
  if (ownBoard) {
    const width = Math.min(edgeLength(roofRing, top.front) * 0.7, random.range(6, 10));
    const frame = edgeFrame(roofRing, top.front, 0.5, roofZ, -1.5);
    // Drawn from the stream either way; a roof-edge focal sign takes its place.
    const board = billboard(
      random,
      width,
      width * random.range(0.3, 0.45),
      light(random.pick(SIGN), 1),
      input.ads?.billboard,
    );
    if (input.signs?.focal !== 'hotel' && input.signs?.focal !== 'office') {
      b.include(board, frame);
    }
    const e = frame.elements;
    keep.push([e[12], e[13], width / 2]);
  }
  // A hotel's letters or an office's mark along the parapet.
  const focal = input.signs?.focal;
  const roofed = roofSign(
    focal,
    input.seed,
    edgeLength(roofRing, top.front),
    focalColor(quarterNeon(input), focal ?? 'office', input.seed),
  );
  if (roofed !== undefined) {
    b.include(
      roofed,
      edgeFrame(roofRing, top.front, 0.5, roofZ + (shows(parapet) ? parapet : 0), -0.15),
    );
  }
  const corner = cornerSign(
    focal,
    input.seed,
    5,
    focalColor(quarterNeon(input), focal ?? 'office', input.seed),
  );
  if (corner !== undefined) {
    b.include(corner, edgeFrame(roofRing, top.front, 0.92, roofZ - 5.6, 0));
  }
  if (solar && signedArea(roofRing) > 70) {
    solarArray(b, random, roofRing, roofZ, keep);
  }

  // The lower roof, a set-back's or a wing's, seen from above beside the
  // main one: a planted terrace with a lit door onto it from the part above.
  for (const lower of roofs.filter((r) => !r.main)) {
    terraceGarden(b, detail, lower.ring, lower.z, lower.cut);
  }
  if (terraceDoor !== undefined && edgeLength(terraceDoor.ring, terraceDoor.edge) > 3) {
    const door = light(0xffc890, detail.range(0.5, 0.75));
    const t = detail.range(0.3, 0.7);
    if (showsGlow(1.4, 2.3)) {
      b.add(
        'glow',
        box(1.4, 0.06, 2.3, { color: door }),
        edgeFrame(terraceDoor.ring, terraceDoor.edge, t, terraceDoor.z, 0.03),
      );
    }
  }
  // A cornice under the main roof's parapet, 35 cm proud: a distinct top edge.
  if (terraceDoor === undefined && shows(0.35)) {
    b.add(
      'stone',
      extrude(inset(roofRing, -0.35), 0.4, { color: scale(wall, 1.4) }),
      place(0, 0, roofZ - 0.6),
    );
  }

  // Night accents from a seed of their own, so the rest of the building stays as it was.
  const accents = new Random(input.seed * 31 + 7);
  // A cool strip along the parapet, picking the roof out of the dark.
  if (accents.chance(0.12)) {
    const cool = light(accents.pick([HEX.led, 0x24e1ff, 0x9fd8ff]), accents.range(1.5, 2.5));
    b.include(parapetStrip(roofRing, roofZ + (shows(parapet) ? parapet : 0), cool));
  }
  // A poster wrapped over a side wall's windows, on some: most of those whose
  // wall faces open ground (a side street, a square), where it is seen.
  const posterTop = levelZ(lowFloors);
  const openWalls = open.filter((e) => edgeLength(lot, e) >= 9);
  const side = longest(lot, openWalls.length > 0 ? openWalls : sideEdges(lot, front));
  const sideLength = side === undefined ? 0 : edgeLength(lot, side);
  const posterRoll = accents.chance(openWalls.length > 0 ? 0.45 : 0.12);
  // Planned: the plan's poster, on a wall that is seen. Otherwise on some by chance.
  const hung =
    input.ads === undefined ? posterRoll : input.ads.poster !== undefined && openWalls.length > 0;
  if (side !== undefined && sideLength >= 9 && hung) {
    const width = Math.min(sideLength * 0.6, accents.range(7, 11));
    const height = Math.min((posterTop - ground) * 0.8, width * accents.range(1, 1.5));
    const z = ground + (posterTop - ground - height) * 0.5;
    b.include(
      poster(accents, width, height, input.ads?.poster),
      edgeFrame(lot, side, 0.5, z, 0.02),
    );
  }
  return b.build();
}

/**
 * The way in to a block without shops, in the middle of its street front: a
 * lobby recessed 1.8 m, its back wall warm and lit, under a canopy 2 m out
 * with its own downlight; either side, glazing 40 cm back between piers
 * under a lintel. Past where the recesses show, the glazing is flush and the
 * lobby a lit panel. The downlight lights the pavement at every level.
 */
function lobby(
  b: AssetBuilder,
  random: Random,
  lot: Polygon,
  front: number,
  ground: number,
  wall: Vec3,
  input: BuildingInput,
  warm: number,
  level: number,
): void {
  const width = edgeLength(lot, front);
  const lobbyW = Math.min(width * 0.4, random.range(4.4, 5.6));
  const half = lobbyW / 2 / width;
  const t = 0.5;
  const glow = light(warm, level);
  const glazing = facadePaint(
    scale(wall, 0.5),
    { bay: random.range(1.6, 2.2), floor: ground, ground: 0, winW: 0.84, winH: 0.8, lit: 0.3 },
    input,
    random.seed(),
  );
  const canopyD = random.range(1.7, 2);
  const pier: Paint = { color: scale(wall, 1.15) };
  const deep = shows(0.4);
  const recess = deep ? 0.4 : 0;
  const lobbyD = deep ? 1.8 : 0.05;

  // Glazing either side of the lobby, set back, with piers between panes.
  for (const [t0, t1] of [
    [0, t - half],
    [t + half, 1],
  ] as const) {
    if ((t1 - t0) * width < 0.8) {
      continue;
    }
    b.add(
      'facade',
      walls(strip(lot, front, t0, t1, recess), 0, ground, glazing, { edges: [0], vBase: 0 }),
    );
    const panes = Math.max(1, Math.round(((t1 - t0) * width) / 3.4));
    for (let i = 0; i <= panes && deep; i++) {
      const tp = t0 + ((t1 - t0) * i) / panes;
      const edge = i === 0 && t0 === 0 ? 0.3 / width : i === panes && t1 === 1 ? -0.3 / width : 0;
      b.add(
        'stone',
        box(0.6, recess + 0.1, ground, pier),
        edgeFrame(lot, front, tp + edge, 0, -recess / 2 + 0.05),
      );
    }
  }
  if (deep) {
    // The lintel over the glazing and the lobby's mouth.
    b.add(
      'stone',
      box(width, recess + 0.1, 0.5, pier),
      edgeFrame(lot, front, 0.5, ground - 0.5, -recess / 2 + 0.05),
    );
    // The lobby: returns either side and a soffit, a dark glass screen of doors.
    for (const side of [-1, 1]) {
      b.add(
        'stone',
        box(0.3, lobbyD, ground, pier),
        edgeFrame(lot, front, t + side * (half - 0.15 / width), 0, -lobbyD / 2),
      );
    }
    b.add(
      'stone',
      box(lobbyW, lobbyD, 0.4, pier),
      edgeFrame(lot, front, t, ground - 0.9, -lobbyD / 2),
    );
    if (shows(0.1)) {
      for (let i = 0; i <= 3; i++) {
        b.add(
          'metal',
          box(0.1, 0.1, ground - 0.9, { color: srgb(0x15171b) }),
          edgeFrame(lot, front, t + ((i / 3 - 0.5) * (lobbyW - 0.6)) / width, 0, -lobbyD + 0.3),
        );
      }
    }
  }
  if (showsGlow(lobbyW - 0.6, ground - 1)) {
    b.add(
      'glow',
      box(lobbyW - 0.6, 0.06, ground - 1, { color: glow }),
      edgeFrame(lot, front, t, 0, -lobbyD + 0.03),
    );
  }
  // The canopy, its top a paler metal that reads from above, a downlight under it.
  if (shows(0.5)) {
    b.add(
      'metal',
      box(lobbyW + 1.4, canopyD, 0.22, { color: scale(srgb(HEX.concreteLight), 0.55) }),
      edgeFrame(lot, front, t, ground - 0.55, canopyD / 2),
    );
  }
  // Frosted glass on its top, lit dimly from below: from above, where the
  // canopy hides the lobby, a warm slab over the pavement marks the way in.
  if (showsGlow(lobbyW + 1.2, canopyD - 0.2)) {
    b.add(
      'glow',
      box(lobbyW + 1.2, canopyD - 0.2, 0.02, { color: light(warm, 0.35) }),
      edgeFrame(lot, front, t, ground - 0.33, canopyD / 2 + 0.05),
    );
  }
  if (showsGlow(0.6, 0.06)) {
    b.add(
      'glow',
      box(lobbyW, 0.25, 0.04, { color: light(warm, 1.2) }),
      edgeFrame(lot, front, t, ground - 0.6, canopyD * 0.55),
    );
  }
  const e = edgeFrame(lot, front, t, ground - 0.8, canopyD * 0.6).elements;
  b.light({
    position: [e[12], e[13], e[14]],
    color: light(warm, 1),
    intensity: 60,
    range: 12,
  });
}

/** A strip of the footprint behind edge `front` from t0 to t1 along it, `back` metres in: its edge 0 faces the street. */
function strip(lot: Polygon, front: number, t0: number, t1: number, back: number): Polygon {
  const shape = ccw(lot);
  const [nx, ny] = edgeNormal(shape, front);
  const p = (t: number, d: number): Vec2 => {
    const [x, y] = alongEdge(shape, front, t);
    return [x - nx * d, y - ny * d];
  };
  return [p(t0, back), p(t1, back), p(t1, back + 1), p(t0, back + 1)];
}

/** Leaf greens, as in the street's planting. */
const LEAVES = [0x1d3519, 0x22401c, 0x29461f, 0x1f3a24];

/**
 * A planted terrace on a lower roof: planters in a row along each edge but
 * `skip` (where the taller part stands), a small tree in from the middle of
 * each long one, a deck of pale pavers between.
 */
function terraceGarden(
  b: AssetBuilder,
  random: Random,
  ring: Polygon,
  z: number,
  skip: number | undefined,
): void {
  const shape = ccw(ring);
  for (let e = 0; e < shape.length; e++) {
    const length = edgeLength(shape, e);
    if (e === skip || length < 3.5) {
      continue;
    }
    const count = Math.min(4, Math.floor(length / 3.5));
    for (let i = 0; i < count; i++) {
      const box = planter(random);
      b.include(box, edgeFrame(shape, e, (i + 0.5) / count, z, -0.95));
    }
    if (length > 7) {
      b.include(terraceTree(random), edgeFrame(shape, e, 0.5, z, -2.2));
    }
  }
  if (shows(0.3)) {
    b.add('roof', cap(inset(shape, 1.6), z + 0.08, { color: srgb(ROOF_TONES[5]) }));
  }
}

/** A small tree in a tub, 3 m or so: what says garden from above. */
function terraceTree(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const height = random.range(2.6, 3.4);
  const r = height * 0.32;
  const leaves: Paint = { color: scale(srgb(random.pick(LEAVES)), random.range(1, 1.3)) };
  const spin = random.range(0, Math.PI);
  if (!shows(r)) {
    return b.build();
  }
  b.add('stone', box(1, 1, 0.5, { color: srgb(0x45474b) }));
  if (showsLine(0.14)) {
    b.add('stone', cylinder(0.1, height * 0.5, { color: srgb(0x2a2018) }, 6));
  }
  b.add(
    'stone',
    lathe(
      [
        [0, 0],
        [r * 0.8, r * 0.3],
        [r, r * 0.95],
        [r * 0.75, r * 1.6],
        [0, r * 1.9],
      ],
      leaves,
      6,
    ),
    place(0, 0, height * 0.4, spin),
  );
  return b.build();
}

/** A planter on a roof terrace: a dark box of earth and a low shrub. */
function planter(random: Random): AssetBuild {
  const b = new AssetBuilder();
  const w = random.range(1.2, 2.4);
  const d = random.range(0.6, 0.9);
  const green: Vec3 = scale(srgb(random.pick(LEAVES)), random.range(1, 1.3));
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
