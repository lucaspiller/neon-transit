import { acUnit, antenna, roofHut } from '../components.ts';
import type { AssetBuild } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { chamferRect, edgeLength, inset } from '../kit/polygon.ts';
import { edgeFrame } from '../kit/build.ts';
import { shows, showsLine } from '../kit/detail.ts';
import { box, cap, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import { roofTone } from '../roofs.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  facadePaint,
  flatRoof,
  place,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

/** Curtain-wall tints: blue-black glass and dark bronze. */
const CURTAIN = [0x10151f, 0x141821, 0x1a1712, 0x0f1a1c];
/** Crown accent colours. */
const CROWN = [0x24e1ff, 0xff2bd6, 0xb4ff2b, 0xffa63d, 0xcfe6ff];

/**
 * A business-district tower: 12 to 40 floors of curtain wall over a lit
 * lobby, 1 or 2 set-backs, a lit crown band and a mast with an aircraft
 * light.
 */
export function tower(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const lot = input.footprint;

  const floors = Math.round(12 + input.density * 20 + random.int(-3, 8));
  const floorH = random.range(3.6, 4.1);
  const lobby = random.range(5, 7);
  const tint = srgb(random.pick(CURTAIN));
  const grid = {
    bay: random.range(1.4, 2),
    floor: floorH,
    ground: 0,
    winW: random.range(0.84, 0.94),
    winH: random.range(0.7, 0.86),
    lit: random.range(0.3, 0.65),
  };
  const spandrel: Paint = { color: scale(srgb(HEX.concreteDark), 0.8) };

  // Lobby: tall lit glass behind a dark frame.
  const podium = inset(lot, safeInset(lot, 1.5, 3));
  const lobbyGlow = light(random.pick([0xfff1d6, HEX.led]), random.range(0.25, 0.45));
  // Past where its 1.5 m set-back shows, the lobby is the lit ground floor.
  if (!shows(1.5)) {
    b.add('glow', walls(lot, 0, lobby, { color: lobbyGlow }));
  } else {
    b.add('glow', walls(podium, 0, lobby - 0.6, { color: lobbyGlow }));
  }
  // Mullions in front of the lobby glass, every 2 m or so; from far off, just the glow.
  for (let i = 0; i < (showsLine(0.15) ? podium.length : 0); i++) {
    const n = Math.max(1, Math.round(edgeLength(podium, i) / 2));
    for (let k = 0; k < n; k++) {
      b.add('metal', box(0.15, 0.15, lobby - 0.6, spandrel), edgeFrame(podium, i, k / n, 0, 0.08));
    }
  }
  if (shows(1.5)) {
    b.add('stone', walls(lot, lobby - 0.6, lobby, spandrel));
  }
  b.add('roof', cap(lot, lobby, spandrel));

  // Tiers: each a curtain-wall prism, inset from the one below.
  const tiers = random.chance(0.6) ? 2 : 3;
  let ring: Polygon = random.chance(0.4) ? chamfer(lot, random) : lot;
  let z = lobby;
  let left = floors;
  for (let t = 0; t < tiers; t++) {
    const count = t === tiers - 1 ? left : Math.max(3, Math.round(left * random.range(0.55, 0.75)));
    left -= count;
    const top = z + count * floorH;
    const paint = facadePaint(tint, { ...grid, ground: 0 }, input, random.seed());
    // A dark band at each set-back, 15 cm proud; where a 50 cm band doesn't
    // show, the curtain wall goes on up to the roof.
    if (shows(0.5)) {
      b.add('facade', walls(ring, z, top, paint, { vBase: z }));
      b.add('stone', walls(shows(0.15) ? inset(ring, -0.15) : ring, top, top + 0.5, spandrel));
    } else {
      b.add('facade', walls(ring, z, top + 0.5, paint, { vBase: z }));
    }
    z = top + 0.5;
    const next = safeInset(ring, random.range(2, 4), 4);
    if (t < tiers - 1) {
      flatRoof(b, ring, z, spandrel, { color: srgb(0x15161a) }, 0.4);
      if (next < 1) {
        break;
      }
      ring = inset(ring, next);
    }
  }

  // Crown: a lit band, the tower's one accent.
  const crownColor = light(random.pick(CROWN), random.range(3, 5));
  const crownH = random.range(0.4, 1.2);
  b.add(
    'glow',
    walls(shows(0.05) ? inset(ring, -0.05) : ring, z, z + crownH, { color: crownColor }),
  );
  z += crownH;
  b.add('stone', walls(ring, z, z + 2.5, spandrel));
  flatRoof(b, ring, z + 2.5, spandrel, roofTone(random, 1), 0.6);
  const roofZ = z + 2.5;

  const spots = scatter(random, inset(ring, 0.5), [3, 1, 1, 0.8, 0.8, 0.5], 0.5);
  for (const [i, [x, y]] of spots.entries()) {
    const at = place(x, y, roofZ, random.range(0, Math.PI * 2));
    if (i === 0) {
      b.include(
        roofHut(random, random.range(4, 7), random.range(3.5, 5), random.range(3, 4.5), spandrel),
        at,
      );
      b.include(antenna(random, random.range(8, 18), true), place(x, y, roofZ + 3));
    } else if (i < 5) {
      b.include(acUnit(random), at);
    } else {
      b.include(antenna(random, random.range(3, 6), true), at);
    }
  }
  return b.build();
}

/** The footprint with its corners cut, scaled to fit inside it. */
function chamfer(lot: Polygon, random: Random): Polygon {
  const d = safeInset(lot, random.range(1, 2.5), 4);
  const inner = inset(lot, d);
  const out: [number, number][] = [];
  for (let i = 0; i < inner.length; i++) {
    const a = inner[i] ?? [0, 0];
    const b = inner[(i + 1) % inner.length] ?? [0, 0];
    out.push([a[0] + (b[0] - a[0]) * 0.18, a[1] + (b[1] - a[1]) * 0.18]);
    out.push([a[0] + (b[0] - a[0]) * 0.82, a[1] + (b[1] - a[1]) * 0.82]);
  }
  return out;
}

/** A business-district lot for contact sheets. */
export function sampleTower(random: Random, seed: number): BuildingInput {
  const size = random.range(22, 34);
  return {
    footprint: random.chance(0.2)
      ? chamferRect(size, size * random.range(0.8, 1), size * 0.2)
      : sampleLot(random, size, size * random.range(0.8, 1.1)),
    front: 0,
    density: random.range(0.5, 1),
    use: 'office',
    secondUse: random.pick(['office', 'office', 'retail', 'homes'] as const),
    retail: false,
    seed,
  };
}
