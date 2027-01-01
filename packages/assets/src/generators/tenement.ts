import { bladeSign, chimney, antenna, dish, acUnit, poster } from '../components.ts';
import { shopfront } from '../shopfront.ts';
import type { AssetBuild } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import { alongEdge, ccw, centroid, edgeLength, edgeNormal, inset } from '../kit/polygon.ts';
import { shows, showsGlow, showsLine } from '../kit/detail.ts';
import { box, cap, extrude, loft, walls } from '../kit/shapes.ts';
import type { MaterialName } from '../kit/build.ts';
import { rollFrontStyle, streetFront } from './facade-detail.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { soloPlan } from '../signage.ts';
import { cornerSign, focalColor, roofSign } from '../focal.ts';
import { slopePanels } from '../roofs.ts';
import { ROOF_KINDS } from '../roof-cover.ts';
import type { RoofKind } from '../roof-cover.ts';
import { entrance, wallLook } from './house-trim.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  backEdge,
  blank,
  facadePaint,
  place,
  quarterNeon,
  quarterRandom,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

/** Dark plaster colours of the old core, before stains. */
const PLASTER = [0x5a2a1e, 0x4e2a22, 0x63321f, 0x4a3a28, 0x5c4a2c, 0x3c3a38, 0x552820];
/** A quarter's plasters: warm ochres and reds, cool greys and greens, or a mix. */
const PLASTERS = [
  [0x5a2a1e, 0x63321f, 0x4e2a22, 0x5c4a2c],
  [0x552820, 0x5a2a1e, 0x3c3a38, 0x4a3a28],
  [0x63321f, 0x5c4a2c, 0x4e2a22, 0x2e3436],
] as const;
/** Roof forms a quarter can share. */
const ROOF_FORMS = ['mansard', 'pitched', 'pitched', 'mansard'] as const;
/** Roof coverings: slate and tile, zinc and copper as standing seams (see roof-cover.ts). */
interface Covering {
  readonly color: number;
  readonly kind: RoofKind;
}
// Warm greys, not blue ones: the moonlight is blue and would make them glow.
const SLATE: Covering = { color: 0x4a4540, kind: 'slate' };
const TILE: Covering = { color: 0x5a2618, kind: 'clay' };
const ZINC: Covering = { color: 0x625d56, kind: 'seam' };
const DARK_ZINC: Covering = { color: 0x403c38, kind: 'seam' };
const PATINA: Covering = { color: 0x35615a, kind: 'seam' };
const COPPER: Covering = { color: 0x7a4630, kind: 'seam' };
/** A quarter's coverings. */
const ROOF_COLORS = [
  [SLATE, ZINC, PATINA, DARK_ZINC],
  [TILE, DARK_ZINC, SLATE, TILE],
  [ZINC, PATINA, COPPER, DARK_ZINC],
] as const;

/**
 * An old-core tenement: narrow, 4 to 7 floors, shop or a lit door on the
 * street side, a cornice, and a roof the quarter mostly agrees on: a slate
 * or zinc mansard with dormers, a pitched tile roof, or a flat roof with
 * plant behind a parapet. Side walls are blank, as party walls, unless they
 * face open ground.
 */
export function tenement(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;
  const front = input.front;
  const back = backEdge(lot, front);

  // The quarter's character: its usual roof, its plaster, how keen it is on solar.
  const quarter = quarterRandom(input, 211);
  const usualRoof = quarter.pick(ROOF_FORMS);
  const roofColors = quarter.pick(ROOF_COLORS);
  const plasters = quarter.pick(PLASTERS);
  const neon = quarterNeon(input);
  const signs = input.signs ?? soloPlan(input.retail, input.seed);
  const solarShare = quarter.pick([0, 0.1, 0.25]);
  const tall = quarter.int(-1, 1);

  const floors = Math.max(
    4,
    Math.min(7, 3 + Math.round(input.density * 3) + tall + random.int(-1, 1)),
  );
  const floorH = random.range(3.1, 3.5);
  const ground = input.retail ? random.range(3.8, 4.4) : floorH;
  const wallTop = ground + (floors - 1) * floorH;
  const old = scale(
    srgb(random.chance(0.75) ? random.pick(plasters) : random.pick(PLASTER)),
    random.range(0.85, 1.15),
  );
  // Flats are brick or render, their own to each building (a stream of its own).
  const homes = input.use === 'homes';
  const look = wallLook(new Random(input.seed * 71 + 3));
  const plaster = homes ? look.color : old;
  const grid = {
    bay: random.range(2.3, 3),
    floor: floorH,
    ground,
    winW: random.range(0.4, 0.5),
    winH: random.range(0.5, 0.62),
    lit: random.range(0.28, 0.48),
    style: homes ? look.style : 0,
  };
  const paint = facadePaint(plaster, grid, input, random.seed());
  const rustic: Paint = { color: scale(plaster, 0.6) };
  const roofForm = random.chance(0.75) ? usualRoof : random.pick(ROOF_FORMS);
  const courses = random.chance(0.4);
  const open = (input.open ?? []).filter((e) => e !== front && e !== back);

  // Upper floors: windows front and back and onto open ground, blank party walls elsewhere.
  const windowed = [front, back, ...open];
  b.add('facade', walls(lot, ground, wallTop, paint, { vBase: 0, edges: windowed }));
  b.add(
    'facade',
    walls(lot, ground, wallTop, blank(paint), {
      vBase: 0,
      edges: allBut(lot.length, -1).filter((e) => !windowed.includes(e)),
    }),
  );
  // Ground floor: rusticated, open on the street side where the shop is.
  // The shop stands 25 cm back between piers; past where that shows, the
  // ground floor is a closed wall with the shop painted on it. Without a
  // shop, the street side has windows and a lit door.
  const recessed = input.retail && shows(0.25);
  const groundWindows = facadePaint(
    rustic.color,
    { ...grid, ground: 0, floor: ground },
    input,
    random.seed(),
  );
  const groundEdges = input.retail
    ? recessed
      ? allBut(lot.length, front)
      : allBut(lot.length, -1)
    : allBut(lot.length, front);
  b.add('stone', walls(lot, 0, ground, rustic, { edges: groundEdges }));
  // Where a shopless building's lit door is, as a share along the front.
  let doorAt: number | undefined;
  if (!input.retail) {
    b.add('facade', walls(lot, 0, ground, groundWindows, { edges: [front], vBase: 0 }));
    const door = light(random.pick([0xffd9a8, 0xffc890]), random.range(0.35, 0.55));
    const t = random.pick([0.2, 0.5, 0.8]);
    if (edgeLength(lot, front) > 4 && showsGlow(1.3, 2.4)) {
      doorAt = t;
      b.add('glow', box(1.3, 0.06, 2.4, { color: door }), edgeFrame(lot, front, t, 0, 0.03));
      // A canopy over it with a downlight, and the number.
      if (homes) {
        entrance(b, lot, front, t, new Random(input.seed * 17 + 9), false);
      }
    }
  }
  // The ledge over the ground floor: 12 cm proud, gone in the facade from far off.
  if (shows(0.12)) {
    b.add('stone', extrude(inset(lot, -0.12), 0.25, rustic), place(0, 0, ground - 0.25));
  }
  // String courses: a thin ledge along the street front at each floor, on some.
  if (courses && shows(0.12)) {
    const width = edgeLength(lot, front) + 0.2;
    for (let f = 1; f < floors - 1; f++) {
      b.add(
        'stone',
        box(width, 0.16, 0.16, { color: scale(plaster, 1.25) }),
        edgeFrame(lot, front, 0.5, ground + f * floorH - 0.1, 0.08),
      );
    }
  }

  // The street front in relief: recessed windows, sills, hoods, balconies.
  const detail = new Random(input.seed * 13 + 5);
  const style = rollFrontStyle(detail, ['lintel', 'cornice', 'pediment', 'cornice', 'none']);
  streetFront(b, detail, lot, front, ground, wallTop, grid, blank(paint), style);

  if (input.retail) {
    const width = edgeLength(lot, front);
    const shopW = Math.max(2, width - random.range(1, 1.8));
    const signColor = light(random.pick(neon), 1);
    b.include(
      shopfront(
        random,
        shopW,
        ground - 0.25,
        signColor,
        detail,
        signs.role,
        Math.min(wallTop - ground - 1, 7),
        signs.focal,
        signs.focal === undefined ? undefined : focalColor(neon, signs.focal, input.seed),
      ),
      edgeFrame(lot, front, 0.5, 0),
    );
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

  const covering = random.pick(roofColors);
  const tone = scale(srgb(covering.color), random.range(0.8, 1.2));
  const slate: Paint = {
    color: tone,
    windows: [ROOF_KINDS[covering.kind], (input.seed * 7) % 90, 0, 0],
  };
  const roofMat: MaterialName = 'roof';
  const seam: Paint = { color: scale(tone, 1.35) };
  // The dormers' own share: not the brightened one, which would shift the roll after them.
  const litShare = grid.lit;
  const solar = random.chance(solarShare);
  let flatTop: Polygon;
  let flatZ: number;
  let dormerRun: number;
  let dormerRise: number;
  if (roofForm === 'pitched') {
    // A pitched roof, its ridge along the street, gable ends on the party walls.
    const pitch = random.range(0.55, 0.75);
    const shape = ccw(lot);
    const [nx, ny] = edgeNormal(shape, front);
    const [fx, fy] = alongEdge(shape, front, 0.5);
    const depth = Math.max(...shape.map(([x, y]) => (fx - x) * nx + (fy - y) * ny));
    const run = depth / 2;
    const rise = Math.min(5, run * Math.tan(pitch));
    // Each corner moved onto the ridge line, halfway back from the street.
    const ridge = inset(lot, -0.2).map(([x, y]): Vec2 => {
      const k = (fx - x) * nx + (fy - y) * ny - run;
      return [x + nx * k, y + ny * k];
    });
    const eavesRing = inset(lot, -0.2);
    b.add(
      roofMat,
      loft(
        [
          { polygon: eavesRing, z: eaves },
          { polygon: ridge, z: eaves + rise },
        ],
        slate,
      ),
    );
    roofSeams(b, lot, front, eaves, run + 0.2, rise, seam, true);
    if (solar) {
      // The slope that looks most south gets flush panels.
      for (let i = 0; i < eavesRing.length; i++) {
        const a = eavesRing[i] ?? [0, 0];
        const c = eavesRing[(i + 1) % eavesRing.length] ?? a;
        const d = ridge[(i + 1) % ridge.length] ?? c;
        const e = ridge[i] ?? a;
        slopePanels(b, [
          [a[0], a[1], eaves],
          [c[0], c[1], eaves],
          [d[0], d[1], eaves + rise],
          [e[0], e[1], eaves + rise],
        ]);
      }
    }
    flatTop = [];
    flatZ = eaves + rise;
    dormerRun = run;
    dormerRise = rise;
  } else {
    // Mansard: a steep slope up to a small flat top.
    const d = safeInset(lot, random.range(1.8, 2.6), 1.2);
    const rise = random.range(2.6, 3.4);
    const topRing = inset(lot, d);
    b.add(
      roofMat,
      loft(
        [
          { polygon: inset(lot, -0.2), z: eaves },
          { polygon: topRing, z: eaves + rise },
        ],
        slate,
      ),
    );
    b.add('roof', cap(topRing, eaves + rise, { color: scale(tone, 0.8) }));
    roofSeams(b, lot, front, eaves, d + 0.2, rise, seam, false);
    flatTop = topRing;
    flatZ = eaves + rise;
    dormerRun = d;
    dormerRise = rise;
  }

  // Dormers on the front slope over the window columns below, lit like
  // them: gabled or flat-topped, on every bay or every other.
  const frontLength = edgeLength(lot, front);
  const bays = Math.max(1, Math.round(frontLength / grid.bay));
  const every = bays >= 4 && random.chance(0.5) ? 2 : 1;
  const gabled = random.chance(0.55);
  const dormerW = Math.min(1.5, (frontLength / bays) * 0.7);
  const dormerH = Math.min(1.7, dormerRise * 0.6);
  const dormerFace: Paint = { color: scale(tone, 0.85) };
  for (let i = every === 2 ? 1 : 0; i < bays; i += every) {
    const t = (i + 0.5) / bays;
    const frame = edgeFrame(lot, front, t, eaves + dormerRise * 0.2, -dormerRun * 0.3);
    const dormer = shows(1.2);
    const glass: Paint = random.chance(litShare)
      ? { color: light(0xffa63d, random.range(1.5, 2.6)) }
      : { color: srgb(HEX.glass) };
    if (dormer) {
      b.add(
        roofMat,
        box(dormerW, 1.4, dormerH, dormerFace),
        frame.clone().multiply(place(0, -0.7, 0)),
      );
      // A pale frame round the window.
      b.add(
        'stone',
        box(dormerW * 0.72, 0.06, dormerH * 0.72, { color: cornice }),
        frame.clone().multiply(place(0, 0.02, dormerH * 0.12)),
      );
    }
    if (dormer && shows(0.1)) {
      if (gabled) {
        for (const side of [-1, 1]) {
          b.add(
            roofMat,
            box(dormerW * 0.62, 1.6, 0.1, slate),
            frame
              .clone()
              .multiply(place(side * dormerW * 0.25, -0.72, dormerH + 0.12))
              .multiply(rotY(side * -0.6)),
          );
        }
      } else {
        b.add(
          roofMat,
          box(dormerW + 0.2, 1.6, 0.12, slate),
          frame.clone().multiply(place(0, -0.7, dormerH)),
        );
      }
    }
    const lit = glass.color[0] > 0.5;
    if (lit ? showsGlow(dormerW * 0.55, dormerH * 0.55) : dormer) {
      b.add(
        lit ? 'glow' : 'glass',
        box(dormerW * 0.55, 0.04, dormerH * 0.55, glass),
        frame.clone().multiply(place(0, 0.05, dormerH * 0.2)),
      );
    }
  }

  // Chimneys come up through the roof; plant and aerials sit on the flat top.
  if (roofForm === 'pitched') {
    // Chimney stacks on the ridge, over the party walls.
    const shape = ccw(lot);
    for (const t of [0.12, 0.88]) {
      const [x, y] = alongEdge(shape, front, t);
      const [nx, ny] = edgeNormal(shape, front);
      const k = -dormerRun;
      b.include(
        chimney(random, random.range(1.2, 2)),
        place(x + nx * k, y + ny * k, flatZ - 0.8, Math.atan2(ny, nx)),
      );
    }
    if (random.chance(0.4)) {
      const [x, y] = centroid(lot);
      b.include(antenna(random, random.range(2, 4), false), place(x, y, flatZ - 0.3));
    }
  } else {
    const spots = scatter(random, flatTop, [1, 0.8, 0.7, 0.6, 0.6], 0.3);
    const [cx, cy] = centroid(flatTop);
    for (const [i, [x, y]] of spots.entries()) {
      const at = place(x, y, flatZ);
      if (i < 2) {
        b.include(
          chimney(random, random.range(1, 2)),
          place(x, y, flatZ - 0.6, random.range(0, Math.PI)),
        );
      } else if (i === 2 && random.chance(0.7)) {
        b.include(acUnit(random), at);
      } else if (random.chance(0.5)) {
        b.include(dish(random), place(x, y, flatZ, Math.atan2(y - cy, x - cx)));
      } else {
        b.include(antenna(random, random.range(2, 4), false), at);
      }
    }
  }

  // A hotel's letters or an office's mark on the roof edge, on the cornice.
  const roofed = roofSign(
    signs.focal,
    input.seed,
    edgeLength(lot, front),
    focalColor(neon, signs.focal ?? 'office', input.seed),
  );
  if (roofed !== undefined) {
    b.include(roofed, edgeFrame(lot, front, 0.5, eaves, 0.1));
  }
  // A hotel's vertical sign too, down the corner below the cornice.
  const corner = cornerSign(
    signs.focal,
    input.seed,
    5,
    focalColor(neon, signs.focal ?? 'office', input.seed),
  );
  if (corner !== undefined) {
    b.include(corner, edgeFrame(lot, front, 0.92, eaves - 5.6, 0));
  }

  // Blades are the street plan's (signage.ts): a shop's own is part of its
  // shopfront, by the door. Here a bar or club without a shop gets one by its
  // lit door. The old roll is still drawn, and thrown away, so the rest of the
  // building's randomness stays where it was.
  if (random.chance(input.retail ? 0.95 : 0.45)) {
    random.pick([0.12, 0.88]);
    random.range(6, 10);
    random.pick(neon);
    random.range(0.6, 1.1);
    random.range(4, 7);
    random.seed();
  }
  if (!input.retail && signs.role === 'blade' && doorAt !== undefined) {
    const sign = new Random(input.seed * 19 + 3);
    const toward = doorAt < 0.5 ? -1 : 1;
    b.include(
      bladeSign(
        sign,
        Math.min(wallTop - ground - 2, sign.range(3.5, 6.5)),
        light(sign.pick(neon), 1),
      ),
      edgeFrame(lot, front, doorAt + (toward * 0.9) / edgeLength(lot, front), ground - 1),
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

  // A poster on a party wall, from a seed of its own so the rest stays as it was:
  // most often where the wall faces open ground and is seen. Elsewhere a
  // neighbour standing against the wall hides it.
  const accents = new Random(input.seed * 31 + 7);
  const openWalls = open.filter((e) => edgeLength(lot, e) >= 7);
  const sides =
    openWalls.length > 0
      ? openWalls
      : sideAndOther(lot.length, front, back).filter((i) => edgeLength(lot, i) >= 7);
  const posterRoll = accents.chance(openWalls.length > 0 ? 0.3 : 0.08);
  // Planned: the plan's poster, only on a wall that is seen. Otherwise on some by chance.
  const hung =
    input.ads === undefined ? posterRoll : input.ads.poster !== undefined && openWalls.length > 0;
  if (sides.length > 0 && wallTop - ground > 6 && hung) {
    const side = accents.pick(sides);
    const width = Math.min(edgeLength(lot, side) * 0.65, accents.range(5, 8));
    const height = Math.min(wallTop - ground - 1, width * accents.range(1.1, 1.6));
    b.include(
      poster(accents, width, height, input.ads?.poster),
      edgeFrame(lot, side, 0.5, ground + (wallTop - ground - height) * 0.6, 0.02),
    );
  }
  return b.build();
}

/**
 * The ridge cap along a pitched roof's street edge: it catches the light where
 * a plain slope would be one flat shade. `run` is how far in the slope goes,
 * `rise` how far up. The seams and tile courses are the roof shader's.
 */
function roofSeams(
  b: AssetBuilder,
  lot: Polygon,
  front: number,
  eaves: number,
  run: number,
  rise: number,
  paint: Paint,
  ridge: boolean,
): void {
  if (ridge && showsLine(0.2)) {
    b.add(
      'roof',
      box(edgeLength(lot, front) + 0.4, 0.3, 0.12, paint),
      edgeFrame(lot, front, 0.5, eaves + rise - 0.04, 0.2 - run),
    );
  }
}

function rotY(angle: number): ReturnType<typeof place> {
  const m = place(0, 0, 0);
  m.makeRotationY(angle);
  return m;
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
