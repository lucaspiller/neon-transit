import type { Node } from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  select,
  smoothstep,
  step,
  uv,
  vec2,
} from 'three/tsl';
import { hash3 } from './material-nodes.ts';

type Float = Node<'float'>;

/** A neon tube's line: [ax, ay, bx, by] in a glyph cell's units, -0.5 to 0.5 each way. */
type Tube = readonly [number, number, number, number];
/** An arc of tube: [cx, cy, r, from x], drawn where x is at least `from x`. */
type Arc = readonly [number, number, number, number];
const NO_TUBE: Tube = [9, 9, 9, 9];
const NO_ARC: Arc = [9, 9, 0, -9];

/**
 * A blade sign's pictograms, as bent tubes: a cup, a bed, a cross, an arrow
 * down to the door, a bus. Invented shapes, no real place's mark.
 */
const PICTOGRAMS: readonly { tubes: readonly Tube[]; arcs: readonly Arc[] }[] = [
  {
    // A cup on its saucer, with steam.
    tubes: [
      [-0.24, 0.14, -0.18, -0.2],
      [0.24, 0.14, 0.18, -0.2],
      [-0.18, -0.2, 0.18, -0.2],
      [-0.32, -0.3, 0.32, -0.3],
      [-0.07, 0.24, -0.03, 0.4],
      [0.07, 0.24, 0.11, 0.4],
    ],
    arcs: [[0.24, -0.01, 0.1, 0.25]],
  },
  {
    // A bed: headboard, mattress, foot, a pillow.
    tubes: [
      [-0.36, -0.26, -0.36, 0.22],
      [-0.36, -0.06, 0.36, -0.06],
      [0.36, -0.26, 0.36, 0.04],
      [-0.08, 0.06, 0.36, 0.06],
    ],
    arcs: [[-0.21, 0.06, 0.07, -9]],
  },
  {
    // A cross.
    tubes: [
      [0, -0.34, 0, 0.34],
      [-0.34, 0, 0.34, 0],
    ],
    arcs: [],
  },
  {
    // An arrow down to the door.
    tubes: [
      [0, 0.38, 0, -0.36],
      [-0.24, -0.1, 0, -0.36],
      [0.24, -0.1, 0, -0.36],
    ],
    arcs: [],
  },
  {
    // A bus from the side: body, windows, two wheels.
    tubes: [
      [-0.36, -0.14, 0.36, -0.14],
      [-0.36, 0.3, 0.36, 0.3],
      [-0.36, -0.14, -0.36, 0.3],
      [0.36, -0.14, 0.36, 0.3],
      [-0.36, 0.1, 0.36, 0.1],
    ],
    arcs: [
      [-0.19, -0.2, 0.07, -9],
      [0.19, -0.2, 0.07, -9],
    ],
  },
];
const TUBE_SLOTS = Math.max(...PICTOGRAMS.map((p) => p.tubes.length));
const ARC_SLOTS = Math.max(...PICTOGRAMS.map((p) => p.arcs.length));

/** Strokes a made-up letter is built from: stems, bars, a diagonal, half stems. */
const LETTER_L = -0.24;
const LETTER_R = 0.24;
const LETTER_T = 0.36;
const LETTER_B = -0.36;
const LETTER_TUBES: readonly Tube[] = [
  [LETTER_L, LETTER_B, LETTER_L, LETTER_T],
  [LETTER_R, LETTER_B, LETTER_R, LETTER_T],
  [0, LETTER_B, 0, LETTER_T],
  [LETTER_L, LETTER_T, LETTER_R, LETTER_T],
  [LETTER_L, 0, LETTER_R, 0],
  [LETTER_L, LETTER_B, LETTER_R, LETTER_B],
  [LETTER_L, LETTER_T, LETTER_R, LETTER_B],
  [LETTER_R, 0, LETTER_R, LETTER_T],
  [LETTER_R, LETTER_B, LETTER_R, 0],
];
/** A neon tube's half thickness, in a glyph cell's widths. */
const TUBE_HALF = 0.055;

/** Distance from q to the tube a to b. */
function toTube(q: Node<'vec2'>, a: Node<'vec2'>, b: Node<'vec2'>): Float {
  const ab = b.sub(a);
  const t = clamp(dot(q.sub(a), ab).div(max(dot(ab, ab), float(1e-6))), 0, 1);
  return length(q.sub(a).sub(ab.mul(t)));
}

/** One of `values` by a whole-number index node (the last one past the end). */
function pick(index: Float, values: readonly number[]): Float {
  let out: Float = float(values[values.length - 1] ?? 0);
  for (let i = values.length - 2; i >= 0; i--) {
    out = select(index.lessThan(i + 0.5), float(values[i] ?? 0), out);
  }
  return out;
}

/**
 * A blade sign's face: a column of made-up letters bent from neon tube,
 * often under a pictogram (or over an arrow down to the door), inside a
 * tube frame. uv is metres across and up the face; facade.x is the glyph
 * size (only its sign matters here), -facade.y the face's height, facade.z
 * its width, facade.w a seed. Returns light as a share of the vertex colour.
 */
export function blade(f: Node<'vec4'>): Float {
  const height = f.y.negate();
  const width = f.z;
  const seed = f.w;
  const at = uv();
  const margin = width.mul(0.07);
  const cell = width.sub(margin.mul(4));
  const pitch = cell.mul(1.08);
  const count = max(floor(height.sub(margin.mul(4)).div(pitch)), float(1));
  const top = height.add(count.mul(pitch)).mul(0.5);
  const down = top.sub(at.y).div(pitch);
  const k = floor(down);
  const inStack = step(0, k).mul(step(k, count.sub(1)));
  const q = vec2(at.x.sub(width.mul(0.5)), float(0.5).sub(fract(down)).mul(pitch)).div(cell);

  // A pictogram in the top cell, or an arrow in the bottom one; 5 signs in 6 have one.
  const which = seed.sub(floor(seed.div(6)).mul(6));
  const pictoCell = select(which.equal(3), count.sub(1), float(0));
  const isPicto = step(which, 4.5).mul(step(k, pictoCell)).mul(step(pictoCell, k));
  let picto: Float = float(9);
  for (let j = 0; j < TUBE_SLOTS; j++) {
    const ends = PICTOGRAMS.map((p) => p.tubes[j] ?? NO_TUBE);
    const a = vec2(
      pick(
        which,
        ends.map((e) => e[0]),
      ),
      pick(
        which,
        ends.map((e) => e[1]),
      ),
    );
    const b = vec2(
      pick(
        which,
        ends.map((e) => e[2]),
      ),
      pick(
        which,
        ends.map((e) => e[3]),
      ),
    );
    picto = min(picto, toTube(q, a, b));
  }
  for (let j = 0; j < ARC_SLOTS; j++) {
    const arcs = PICTOGRAMS.map((p) => p.arcs[j] ?? NO_ARC);
    const c = vec2(
      pick(
        which,
        arcs.map((e) => e[0]),
      ),
      pick(
        which,
        arcs.map((e) => e[1]),
      ),
    );
    const r = pick(
      which,
      arcs.map((e) => e[2]),
    );
    const from = pick(
      which,
      arcs.map((e) => e[3]),
    );
    const ring = abs(length(q.sub(c)).sub(r));
    picto = min(picto, select(q.x.greaterThan(from).and(r.greaterThan(0)), ring, float(9)));
  }

  // A made-up letter: a stem (left, centre, or both sides), bars and half stems by chance.
  const roll = (n: number): Float => hash3(k.add(17), seed, float(n + 11));
  const stem = roll(0);
  const centre = stem.greaterThan(0.8);
  const both = stem.lessThan(0.25);
  const leftOnly = centre.not().and(both.not());
  const strokes = [
    centre.not(),
    both,
    centre,
    roll(3).lessThan(0.55),
    centre.not().and(roll(4).lessThan(0.5)),
    roll(5).lessThan(0.45),
    both.and(roll(6).lessThan(0.35)),
    leftOnly.and(roll(7).lessThan(0.3)),
    leftOnly.and(roll(8).lessThan(0.3)),
  ];
  let letter: Float = float(9);
  LETTER_TUBES.forEach(([ax, ay, bx, by], i) => {
    const d = toTube(q, vec2(ax, ay), vec2(bx, by));
    letter = min(letter, select(strokes[i] ?? centre, d, float(9)));
  });
  const glyph = select(isPicto.greaterThan(0.5), picto, letter);
  const inCell = select(inStack.greaterThan(0.5), glyph, float(9));

  // The frame: a rounded tube round the face, on most signs.
  const p = abs(at.sub(vec2(width, height).mul(0.5)));
  const corner = cell.mul(0.18);
  const half = vec2(width, height).mul(0.5).sub(margin).sub(corner);
  const e = p.sub(half);
  const frame = abs(
    length(max(e, vec2(0, 0)))
      .add(min(max(e.x, e.y), float(0)))
      .sub(corner),
  ).div(cell);
  const framed = hash3(seed, float(5), float(9)).lessThan(0.75);
  const d = min(inCell, select(framed, frame, float(9)));

  // Bright core, soft halo; antialiased over a pixel.
  const aa = max(fwidth(d), float(0.004));
  const core = float(1).sub(smoothstep(float(TUBE_HALF).sub(aa), float(TUBE_HALF).add(aa), d));
  const halo = float(1).sub(smoothstep(float(TUBE_HALF), float(TUBE_HALF * 5), d));
  return core.mul(1.1).add(halo.mul(0.22)).add(0.05);
}
