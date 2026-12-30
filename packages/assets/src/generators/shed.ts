import { antenna, roofHut } from '../components.ts';
import type { AssetBuild, LightSpec } from '../kit/build.ts';
import { edgeFrame } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Polygon, Vec2 } from '../kit/polygon.ts';
import { ccw, edgeLength, edgeNormal, inset } from '../kit/polygon.ts';
import { showsGlow } from '../kit/detail.ts';
import { box, cylinder, walls } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { RoofSpot } from '../roofs.ts';
import { roofTone, solarArray } from '../roofs.ts';
import type { BuildingInput } from './building.ts';
import {
  AssetBuilder,
  blank,
  facadePaint,
  flatRoof,
  quarterRandom,
  place,
  safeInset,
  sampleLot,
  scatter,
} from './building.ts';

/** Cladding: dark steel greys, a dull green and a rust brown. */
const CLADDING = [0x24272b, 0x2c3032, 0x1f2a26, 0x33291f, 0x2a2c33];

/**
 * An industrial shed: a big low box set back in its yard, a strip of high
 * windows, loading doors with a lamp over each, skylights, and a stack with
 * a red light on some.
 */
export function shed(input: BuildingInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  // Keep a yard round the building on big lots.
  const yard = safeInset(input.footprint, random.range(2, 6), 4);
  const lot = yard > 0 ? inset(input.footprint, yard) : input.footprint;
  const front = input.front;

  const height = random.range(7, 12);
  const clad = scale(srgb(random.pick(CLADDING)), random.range(0.8, 1.2));
  // One row of high windows near the top, few of them lit.
  const paint = facadePaint(
    clad,
    {
      bay: random.range(4, 6),
      floor: height,
      ground: 0,
      winW: random.range(0.5, 0.7),
      winH: random.range(0.12, 0.18),
      lit: random.range(0.2, 0.45),
    },
    input,
    random.seed(),
  );
  b.add('facade', walls(lot, 0, height, paint, { vBase: -height * 0.35 }));
  // The quarter sets how keen its sheds are on solar; most big roofs that have it are covered.
  const quarter = quarterRandom(input, 307);
  const solarShare = quarter.pick([0.15, 0.35, 0.6]);
  const roofBase = quarter.int(0, 3);
  flatRoof(b, lot, height, blank(paint), roofTone(random, roofBase), 0.6);
  const solar = random.chance(solarShare);

  // Loading doors along the front, each with a lamp above.
  const width = edgeLength(lot, front);
  const doors = Math.max(1, Math.min(5, Math.floor(width / random.range(7, 11))));
  const door: Paint = { color: scale(srgb(0x3a3d42), random.range(0.6, 1)) };
  for (let i = 0; i < doors; i++) {
    const t = (i + 0.5) / doors;
    b.add('metal', box(4, 0.12, 4.5, door), edgeFrame(lot, front, t, 0, 0.02));
    const lamp = light(HEX.sodium, random.range(3, 5));
    if (showsGlow(0.5, 0.15)) {
      b.add('glow', box(0.5, 0.3, 0.15, { color: lamp }), edgeFrame(lot, front, t, 5, 0.2));
    }
    b.light(lightAt(lot, front, t, 5, 0.6));
  }

  // Roof kit and, on some, a tall stack with an aircraft light.
  const spots = scatter(random, inset(lot, 1.5), [2.5, 1.5, 1], 0.5);
  const keep: RoofSpot[] = [];
  for (const [i, [x, y, r]] of spots.entries()) {
    if (i === 0 && random.chance(0.35)) {
      const stack = random.range(12, 22);
      b.add('stone', cylinder(1, stack, { color: srgb(0x3a2a24) }, 12, 0.8), place(x, y, height));
      b.include(antenna(random, 1, true), place(x, y, height + stack));
      keep.push([x, y, r]);
    } else if (i === 1) {
      b.include(roofHut(random, 2.5, 2.5, 2.4, { color: scale(clad, 0.9) }), place(x, y, height));
      keep.push([x, y, 1.8]);
    }
  }
  // Solar on some: rows across the roof in place of the skylights, clear of the plant.
  if (solar) {
    solarArray(b, random, lot, height, keep, { clearance: 1.5 });
  }

  // Skylight strips: dim, warm, seen from above. They run back from the
  // front edge and are cut to the roof, which is rarely square to anything.
  const roof = ccw(inset(lot, 2));
  const [nx, ny] = edgeNormal(roof, front);
  const across = (p: Vec2): number => p[0] * ny - p[1] * nx;
  const span = roof.map(across);
  const lo = Math.min(...span);
  const hi = Math.max(...span);
  const strips = Math.floor((hi - lo) / random.range(6, 9));
  const glass: Paint = { color: light(0xffc890, random.range(0.05, 0.12)) };
  for (let i = 0; i < strips; i++) {
    const offset = lo + ((i + 0.5) * (hi - lo)) / strips;
    for (const [a, z] of crossings(roof, ny, -nx, offset)) {
      const length = (z - a) * 0.9;
      if (length > 3 && !solar) {
        const mid = (a + z) / 2;
        // Along the edge by offset, then -mid along the outward normal.
        const x = ny * offset - nx * mid;
        const y = -nx * offset - ny * mid;
        b.add('glow', box(1.4, length, 0.3, glass), place(x, y, height, Math.atan2(-nx, ny)));
      }
    }
  }

  return b.build();
}

/**
 * Where the line of points p with p . (ux, uy) = offset crosses the polygon,
 * as spans of the inward distance -p . n (n the outward normal turned back
 * from u), in pairs: inside runs of a possibly concave roof.
 */
function crossings(polygon: Polygon, ux: number, uy: number, offset: number): [number, number][] {
  const hits: number[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i];
    const q = polygon[(i + 1) % polygon.length];
    if (p === undefined || q === undefined) {
      continue;
    }
    const sp = p[0] * ux + p[1] * uy - offset;
    const sq = q[0] * ux + q[1] * uy - offset;
    if (sp < 0 === sq < 0) {
      continue;
    }
    const t = sp / (sp - sq);
    const x = p[0] + (q[0] - p[0]) * t;
    const y = p[1] + (q[1] - p[1]) * t;
    // n = (-uy, ux) turned back: inward distance is x * uy - y * ux.
    hits.push(x * uy - y * ux);
  }
  hits.sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) {
    spans.push([hits[i] ?? 0, hits[i + 1] ?? 0]);
  }
  return spans;
}

/** A lamp just off the wall at edge `i`, `t` along it. */
function lightAt(
  lot: BuildingInput['footprint'],
  i: number,
  t: number,
  z: number,
  out: number,
): LightSpec {
  const e = edgeFrame(lot, i, t, z, out).elements;
  return {
    position: [e[12], e[13], e[14]],
    color: light(HEX.sodium, 1),
    intensity: 80,
    range: 14,
  };
}

/** An industrial estate lot for contact sheets. */
export function sampleShed(random: Random, seed: number): BuildingInput {
  return {
    footprint: sampleLot(random, random.range(30, 55), random.range(25, 45)),
    front: 0,
    density: random.range(0.2, 0.6),
    use: 'industry',
    secondUse: random.pick(['industry', 'office'] as const),
    retail: false,
    seed,
  };
}
