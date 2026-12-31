import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { shows, showsGlow, showsLine } from '../kit/detail.ts';
import type { Paint } from '../kit/mesh.ts';
import type { Polygon } from '../kit/polygon.ts';
import { contains, edgeLength, inset } from '../kit/polygon.ts';
import { box, lathe } from '../kit/shapes.ts';
import { HEX, light, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';

/**
 * The rest of a house's garden, beyond the front path and gate the frontage
 * dresses: a hedge, fence or low wall along the sides and back of the plot,
 * flowering shrubs against the walls, and a lamp or two on the lawn (the
 * lawn itself is the ground's colour, see render-3d's lawn-mask.ts). Modelled
 * in the building's frame, with the ground's height from `ground`, metres
 * over the floor.
 */
export interface GardenInput {
  readonly seed: number;
  /** The lot's ring, counter-clockwise, in the building's frame. */
  readonly lot: Polygon;
  /** Which of the lot's edges is on the street: left bare for the frontage. */
  readonly front: number;
  /** The walls, same frame: shrubs stand against them. */
  readonly footprint: Polygon;
  /** The footprint's front edge. */
  readonly footprintFront: number;
  /** The ground's height at (x, y), less the floor's. */
  readonly ground: (x: number, y: number) => number;
}

const LEAVES = [0x1d3519, 0x22401c, 0x29461f, 0x1f3a24];
/** Flowering shrubs: pink, white, purple and a red. */
const BLOOMS = [0x8a3a62, 0xb8b0a4, 0x5e4690, 0x9a4a3a, 0xb88a98];
const FENCES = [0x6a6862, 0x1d1f22, 0xb4aea4, 0x4a3a2a];
const WALLS = [0x4a2c24, 0x3e3a36, 0x55483c];

/** How far inside the lot's edge the boundary stands, metres. */
const BOUNDARY = 0.55;
/** Longest run of hedge or wall drawn as one piece, so it follows a slope. */
const RUN = 3;

export function garden(input: GardenInput): AssetBuild {
  const random = new Random(input.seed);
  const b = new AssetBuilder();
  const kind = random.pick(['hedge', 'hedge', 'hedge', 'fence', 'wall', 'none'] as const);
  const edge = inset(input.lot, BOUNDARY);
  if (kind !== 'none' && edge.length === input.lot.length) {
    boundary(b, input, edge, kind, random);
  }
  shrubs(b, input, random);
  lamps(b, input, random);
  return b.build();
}

/** The plot's boundary on every edge but the street's. */
function boundary(
  b: AssetBuilder,
  input: GardenInput,
  edge: Polygon,
  kind: 'hedge' | 'fence' | 'wall',
  random: Random,
): void {
  const leaf = srgb(random.pick(LEAVES));
  const height = random.range(0.8, 1.5);
  const fence: Paint = { color: srgb(random.pick(FENCES)) };
  const wall: Paint = { color: scale(srgb(random.pick(WALLS)), random.range(0.85, 1.1)) };
  for (let i = 0; i < edge.length; i++) {
    if (i === input.front || edgeLength(edge, i) < 1.5) {
      continue;
    }
    const [ax, ay] = edge[i] ?? [0, 0];
    const [cx, cy] = edge[(i + 1) % edge.length] ?? [0, 0];
    const length = Math.hypot(cx - ax, cy - ay);
    const turn = Math.atan2(cy - ay, cx - ax);
    const pieces = Math.max(1, Math.ceil(length / RUN));
    for (let k = 0; k < pieces; k++) {
      const t0 = k / pieces;
      const t1 = (k + 1) / pieces;
      const x0 = ax + (cx - ax) * t0;
      const y0 = ay + (cy - ay) * t0;
      const x1 = ax + (cx - ax) * t1;
      const y1 = ay + (cy - ay) * t1;
      const span = length / pieces;
      const [mx, my] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const z = Math.min(input.ground(x0, y0), input.ground(x1, y1));
      if (kind === 'hedge') {
        if (shows(0.5)) {
          const shade = scale(leaf, random.range(0.85, 1.2));
          b.add(
            'stone',
            box(span + 0.05, 0.55, height + 0.15, { color: shade }),
            place(mx, my, z - 0.15, turn),
          );
        }
      } else if (kind === 'wall') {
        if (shows(0.3)) {
          b.add('stone', box(span + 0.03, 0.25, 0.7, wall), place(mx, my, z - 0.1, turn));
          b.add(
            'stone',
            box(span + 0.05, 0.32, 0.06, { color: srgb(0x5a5650) }),
            place(mx, my, z + 0.6, turn),
          );
        }
      } else if (showsLine(0.05)) {
        // Posts every 1.5 m and a rail across the top.
        const posts = Math.max(1, Math.round(span / 1.5));
        for (let p = 0; p <= posts; p++) {
          const x = x0 + ((x1 - x0) * p) / posts;
          const y = y0 + ((y1 - y0) * p) / posts;
          b.add('paint', box(0.07, 0.07, 1.0, fence), place(x, y, input.ground(x, y) - 0.1, turn));
        }
        b.add('paint', box(span, 0.05, 0.06, fence), place(mx, my, z + 0.75, turn));
        b.add('paint', box(span, 0.05, 0.06, fence), place(mx, my, z + 0.35, turn));
      }
    }
  }
}

/** Flowering shrubs against the walls, and a green one between them. */
function shrubs(b: AssetBuilder, input: GardenInput, random: Random): void {
  const { footprint } = input;
  const plot = inset(input.lot, 0.8);
  const blooms = [random.pick(BLOOMS), random.pick(BLOOMS)];
  for (let i = 0; i < footprint.length; i++) {
    if (i === input.footprintFront || edgeLength(footprint, i) < 2.5) {
      continue;
    }
    const [ax, ay] = footprint[i] ?? [0, 0];
    const [cx, cy] = footprint[(i + 1) % footprint.length] ?? [0, 0];
    const length = Math.hypot(cx - ax, cy - ay);
    // Out from the wall: the edge's normal, for a counter-clockwise ring.
    const nx = (cy - ay) / length;
    const ny = -(cx - ax) / length;
    const count = random.int(1, Math.max(1, Math.min(3, Math.floor(length / 2.5))));
    for (let k = 0; k < count; k++) {
      const t = random.range(0.15, 0.85);
      const r = random.range(0.35, 0.6);
      const out = 0.6 + r + random.range(0, 0.5);
      const x = ax + (cx - ax) * t + nx * out;
      const y = ay + (cy - ay) * t + ny * out;
      // Only on this plot's lawn, not past its edge or against another wall.
      if (!contains(plot, x, y)) {
        continue;
      }
      if (!shows(r)) {
        continue;
      }
      const flowering = random.chance(0.6);
      const color = flowering
        ? scale(srgb(random.pick(blooms)), random.range(0.8, 1.15))
        : scale(srgb(random.pick(LEAVES)), random.range(0.9, 1.25));
      const h = random.range(0.6, 1.2);
      b.add(
        'stone',
        lathe(
          [
            [0, -0.1],
            [r * 0.7, 0],
            [r, h * 0.45],
            [r * 0.75, h * 0.85],
            [0, h],
          ],
          { color },
          7,
        ),
        place(x, y, input.ground(x, y), random.range(0, Math.PI)),
      );
    }
  }
}

/** Low lamps on the lawn: a post with a warm head, along the boundary on some plots. */
function lamps(b: AssetBuilder, input: GardenInput, random: Random): void {
  if (!random.chance(0.45) || !showsGlow(0.12, 0.1)) {
    return;
  }
  const edge = inset(input.lot, BOUNDARY + 0.9);
  const sodium = random.chance(0.6);
  const picks = random.int(1, 2);
  for (let n = 0; n < picks; n++) {
    const i = random.int(0, edge.length - 1);
    if (i === input.front) {
      continue;
    }
    const [ax, ay] = edge[i] ?? [0, 0];
    const [cx, cy] = edge[(i + 1) % edge.length] ?? [0, 0];
    const t = random.range(0.2, 0.8);
    const x = ax + (cx - ax) * t;
    const y = ay + (cy - ay) * t;
    if (contains(input.footprint, x, y)) {
      continue;
    }
    const z = input.ground(x, y);
    b.add('metal', box(0.1, 0.1, 0.7, { color: srgb(HEX.metal) }), place(x, y, z));
    b.add(
      'glow',
      box(0.16, 0.16, 0.1, { color: light(sodium ? HEX.sodium : HEX.led, 2.4) }),
      place(x, y, z + 0.66),
    );
  }
}
