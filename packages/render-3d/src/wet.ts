import { flatNoise2 } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import {
  DataTexture,
  DataUtils,
  FloatType,
  NearestFilter,
  RGBAFormat,
  RedIntegerFormat,
  RGBAIntegerFormat,
  UnsignedIntType,
  Vector2,
  Vector4,
} from 'three/webgpu';
import {
  Break,
  bitAnd,
  countTrailingZeros,
  atan,
  clamp,
  cross,
  dot,
  float,
  Fn,
  fwidth,
  If,
  int,
  ivec2,
  length,
  Loop,
  max,
  min,
  mix,
  mx_noise_float,
  normalize,
  normalWorld,
  positionWorld,
  pow,
  reflect,
  select,
  smoothstep,
  textureLoad,
  unpackHalf2x16,
  uniform,
  uniformArray,
  uint,
  vec2,
  vec3,
  cameraPosition,
  interleavedGradientNoise,
  screenCoordinate,
} from 'three/tsl';
import { anyLampOn, lampOn } from './lamp-switch.ts';
import { rebinSources } from './wet-rebin.ts';

/**
 * Wet roads reflecting what's lit beside them: shop signs, street lamps and
 * nearby cars' head and tail lights, as streaks that slide over the road as
 * the camera moves while the light pools (the light map) stay put.
 *
 * No extra render: each wet road fragment reflects the eye ray about a
 * normal and evaluates a stretched glossy lobe (anisotropic GGX,
 * widened along the view) towards the nearest point of each source's
 * rectangle. Static sources are binned by world cell and by the compass
 * sector they lie in from it, the strongest VIEW_SLOTS per sector, and a
 * pixel reads only the sector it looks into; moving ones come in a small uniform list picked
 * nearest the camera each frame. Reflections see through walls, so reach is
 * short and sources only shine out of their front.
 */

type Float = Node<'float'>;
type Vec3Node = Node<'vec3'>;

/** A light the wet road reflects, city space (z up), metres. */
export interface ReflectSource {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Outward unit normal: the side it shines from. */
  readonly normal: readonly [number, number, number];
  /** Half the rectangle's size across (horizontal) and up its face. */
  readonly halfWidth: number;
  readonly halfHeight: number;
  /** Linear RGB times strength (candela-ish, as LightSpec's colour × intensity). */
  readonly color: readonly [number, number, number];
  /** Metres from the source past which its reflection is gone. */
  readonly reach: number;
}

/** World cell for the static shortlist, metres. */
export const CELL_SIZE = 16;
/** A face counts as sideways, and so shines only in front of it, when this much of its normal is horizontal. */
const SIDEWAYS = 0.5;
/** Metres behind a face's plane that a cell still counts as in front (its tilt, and the lobe's width). */
const FRONT_SLACK = 1.5;
/**
 * Slices of the compass a cell's shortlist is split into. A reflection lies on from its pixel,
 * away from the eye: a pixel reads just the slice it looks into, so each source it tries can show.
 */
export const SECTORS = 8;
/** Static sources per cell and slice, a whole number of texels. */
export const VIEW_SLOTS = 8;
/**
 * How far round, radians, a source may lie off the line a pixel looks along and still show
 * there: a rough lobe, and generous; and the metres within which a source shows every way.
 */
const SECTOR_SLACK = Math.PI / 4;
const SECTOR_NEAR = 2;
/** How far, metres, the cell a pixel reads its shortlist from may lie off its own place. */
const CELL_BLEND = 10;
/** Static sources per cell, over all its slices. */
export const CELL_SLOTS = SECTORS * VIEW_SLOTS;
/** Sources texture width. */
const SOURCE_ROW = 1024;
/** Cars whose lights the road reflects, nearest where the camera looks; each has a head and a tail source. */
export const MOVING_CARS = 32;

/** The water film: Fresnel at normal incidence, and an artistic gain over physics. */
const F0 = 0.02;
const GAIN = 6.5;
/** Linear light where highlights start to roll off. */
const ROLL_OFF = 3;
/**
 * A source whose lobe, as seen from its middle, is this far down in widths squared (so about
 * 1 / LOBE_CUT² of its peak) is skipped.
 */
const LOBE_CUT = 10;
/** The glossy lobe's least width across the view. */
const ACROSS_MIN = 0.07;
/** How much longer the glossy lobe runs along the view than across it. */
const STRETCH = 2.5;
/**
 * Metres a pixel covers past which reflections fade out and stop being
 * computed at all (district and overview heights).
 */
const FAR_FROM = 0.5;
const FAR_TO = 1.1;
/**
 * Streaks: rays per radian about the camera (broad, and fine up close), breaks per metre along
 * them, what a gap still reflects, and their mean.
 */
const STREAK_ACROSS = 45;
const STREAK_FINE = 140;
const STREAK_ALONG = 0.11;
const STREAK_GAP = 0.08;
const STREAK_MEAN = 0.5;
/** How much a drier patch of the film still reflects. */
const PATCH_LOW = 0.2;

/** Luminance of a linear colour. */
function luminance(c: readonly [number, number, number]): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** 1 within half the reach of a source, on the ground, smoothly to 0 at its reach: as the shader fades. */
export function reachFade(d: number, reach: number): number {
  const u = Math.min(1, Math.max(0, (reach - d) / (reach * 0.5)));
  return u * u * (3 - 2 * u);
}

export interface SourceCells {
  /** Cells per side over the city. */
  readonly side: number;
  /**
   * Per cell, row by row from the south, and in it per slice of the compass anticlockwise from
   * east: VIEW_SLOTS source indices plus one (0 empty), best first.
   */
  readonly slots: Float32Array;
}

/**
 * Whether a source that shines sideways (a sign or a window, not a lamp head) can reach any of
 * cell (i, j): a face sends nothing to what lies behind it, so a cell wholly behind its plane
 * keeps its shortlist for the sources that do show there.
 */
export function shinesOnto(s: ReflectSource, i: number, j: number): boolean {
  const [nx, ny] = s.normal;
  if (Math.hypot(nx, ny) < SIDEWAYS) {
    return true;
  }
  for (let corner = 0; corner < 4; corner++) {
    const cx = (i + (corner & 1)) * CELL_SIZE;
    const cy = (j + (corner >> 1)) * CELL_SIZE;
    if ((cx - s.x) * nx + (cy - s.y) * ny > -FRONT_SLACK) {
      return true;
    }
  }
  return false;
}

/** Radians anticlockwise from east, 0 to 2π. */
function bearing(dx: number, dy: number): number {
  const a = Math.atan2(dy, dx);
  return a < 0 ? a + 2 * Math.PI : a;
}

/**
 * The slices of the compass a pixel in cell (i, j) may look into and see source `s` in: the
 * bearings from the cell's corners to it, widened by SECTOR_SLACK and by what its face spans;
 * every slice when it's near.
 */
export function sectorsOf(s: ReflectSource, i: number, j: number, d: number): number[] {
  const [first, last] = sectorSpan(s, i, j, d);
  const out: number[] = [];
  for (let k = first; k <= last; k++) {
    out.push(((k % SECTORS) + SECTORS) % SECTORS);
  }
  return out;
}

/** What sectorSpan returns, reused: it runs for every cell of every source. */
const span: [number, number] = [0, 0];

/** sectorsOf's slices as a run, first to last (either may lie past 0 to SECTORS - 1). */
function sectorSpan(s: ReflectSource, i: number, j: number, d: number): [number, number] {
  span[0] = 0;
  span[1] = SECTORS - 1;
  if (d < SECTOR_NEAR) {
    return span;
  }
  const mid = bearing(s.x - (i + 0.5) * CELL_SIZE, s.y - (j + 0.5) * CELL_SIZE);
  let lo = 0;
  let hi = 0;
  for (let corner = 0; corner < 4; corner++) {
    const cx = (i + (corner & 1)) * CELL_SIZE;
    const cy = (j + (corner >> 1)) * CELL_SIZE;
    // Off the middle's bearing, -π to π: from outside the cell the corners span under π.
    let off = bearing(s.x - cx, s.y - cy) - mid;
    off -= Math.round(off / (2 * Math.PI)) * 2 * Math.PI;
    lo = Math.min(lo, off);
    hi = Math.max(hi, off);
  }
  const slack = SECTOR_SLACK + Math.atan2(Math.hypot(s.halfWidth, s.halfHeight), d);
  const width = (2 * Math.PI) / SECTORS;
  const first = Math.floor((mid + lo - slack) / width);
  const last = Math.floor((mid + hi + slack) / width);
  if (last - first + 1 < SECTORS) {
    span[0] = first;
    span[1] = last;
  }
  return span;
}

/**
 * For each CELL_SIZE cell over a city `size` metres across, and each slice of the compass from
 * it, the VIEW_SLOTS sources that would reflect brightest there: each source within reach of
 * the cell, ranked by strength at the cell's nearest point; ties go to the lower index, so the
 * list doesn't change between runs. Each list is kept at its best VIEW_SLOTS as sources come, in
 * index order, so a tie never displaces one already in.
 */
export function binSources(
  sources: readonly ReflectSource[],
  size: number,
  from?: SourceBins,
  only?: Uint8Array,
): SourceBins {
  const side = Math.max(1, Math.ceil(size / CELL_SIZE));
  const lists = side * side * SECTORS;
  // Lists kept as sources come: the first ones' lists, binned before, are where the rest go on from.
  const base = from !== undefined && from.side === side ? from : undefined;
  const start = base?.count ?? 0;
  const scores = base?.scores.slice() ?? new Float64Array(lists * VIEW_SLOTS);
  const slots = base?.slots.slice() ?? new Float32Array(lists * VIEW_SLOTS);
  const counts = base?.counts.slice() ?? new Uint8Array(lists);
  sources.forEach((s, index) => {
    const strength = luminance(s.color);
    if (strength <= 0 || index < start) {
      return;
    }
    const i0 = Math.max(0, Math.floor((s.x - s.reach) / CELL_SIZE));
    const i1 = Math.min(side - 1, Math.floor((s.x + s.reach) / CELL_SIZE));
    const j0 = Math.max(0, Math.floor((s.y - s.reach) / CELL_SIZE));
    const j1 = Math.min(side - 1, Math.floor((s.y + s.reach) / CELL_SIZE));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        if (only !== undefined && only[j * side + i] === 0) {
          continue;
        }
        // Nearest point of the cell to the source, on the ground.
        const nx = Math.min(Math.max(s.x, i * CELL_SIZE), (i + 1) * CELL_SIZE);
        const ny = Math.min(Math.max(s.y, j * CELL_SIZE), (j + 1) * CELL_SIZE);
        const d = Math.hypot(s.x - nx, s.y - ny);
        if (d >= s.reach || !shinesOnto(s, i, j)) {
          continue;
        }
        // Brightness falls with distance, but a high sign's reflection lands far out: rank by reach.
        const drop = Math.max(d * d + (s.reach * s.reach) / 16, 1);
        const score = (strength * reachFade(d, s.reach)) / drop;
        const [first, last] = sectorSpan(s, i, j, d);
        for (let k = first; k <= last; k++) {
          const list = (j * side + i) * SECTORS + (((k % SECTORS) + SECTORS) % SECTORS);
          keepBest(scores, slots, counts, list, score, index + 1);
        }
      }
    }
  });
  return { side, slots, scores, counts, count: sources.length };
}

/**
 * binSources' lists, to go on from (its `from`): what the first `count` sources make. With
 * `only`, a mask of cells row by row, it bins into just those and leaves the rest as `from` has them.
 */
export interface SourceBins extends SourceCells {
  readonly scores: Float64Array;
  readonly counts: Uint8Array;
  readonly count: number;
}

/** Into list `list`'s best VIEW_SLOTS, best first, `slot` with `score`, after any it ties. */
function keepBest(
  scores: Float64Array,
  slots: Float32Array,
  counts: Uint8Array,
  list: number,
  score: number,
  slot: number,
): void {
  const base = list * VIEW_SLOTS;
  const n = counts[list] ?? 0;
  let at = n;
  while (at > 0 && (scores[base + at - 1] ?? 0) < score) {
    at--;
  }
  if (at >= VIEW_SLOTS) {
    return;
  }
  for (let k = Math.min(n, VIEW_SLOTS - 1); k > at; k--) {
    scores[base + k] = scores[base + k - 1] ?? 0;
    slots[base + k] = slots[base + k - 1] ?? 0;
  }
  scores[base + at] = score;
  slots[base + at] = slot;
  counts[list] = Math.min(n + 1, VIEW_SLOTS);
}

/** Three space (y up, north -z) of a city-space vector. */
function three(x: number, y: number, z: number): [number, number, number] {
  return [x, z, -y];
}

function floatTexture(data: Float32Array, width: number, height: number): DataTexture {
  return texture(new DataTexture(data, width, height, RGBAFormat, FloatType));
}

/** Four u32s per texel, each two half floats (low bits first, as WGSL's unpack2x16float). */
function halfPairTexture(data: Uint32Array, width: number, height: number): DataTexture {
  return texture(new DataTexture(data, width, height, RGBAIntegerFormat, UnsignedIntType));
}

/** Two numbers as half floats in one u32, `low` in the low bits. */
export function halfPair(low: number, high: number): number {
  return (DataUtils.toHalfFloat(low) | (DataUtils.toHalfFloat(high) << 16)) >>> 0;
}

function texture(t: DataTexture): DataTexture {
  t.magFilter = NearestFilter;
  t.minFilter = NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** Car lights as reflected: per car, where and which way, from the agent layer each frame. */
export class MovingHighlights {
  /** Per car, two vec4s: (x, y, z three space, cos heading) and (sin heading, brake, weight, length). */
  readonly cars = uniformArray(
    Array.from({ length: MOVING_CARS * 2 }, () => new Vector4()),
    'vec4',
  );
  readonly count = uniform(0, 'int');
  /** 0 turns moving highlights off. */
  readonly on = uniform(1);
  /**
   * Which cars can reflect where: a CAR_GRID square of cells, three space, from `gridAt` (x, z)
   * and `gridCell` metres each; per cell a bit for each car whose lamps reach some of it. A
   * pixel then tries only those, not all MOVING_CARS.
   */
  readonly grid = texture(
    new DataTexture(
      new Uint32Array(CAR_GRID * CAR_GRID),
      CAR_GRID,
      CAR_GRID,
      RedIntegerFormat,
      UnsignedIntType,
    ),
  );
  readonly gridAt = uniform(new Vector2());
  readonly gridCell = uniform(1);
  private picked: {
    d: number;
    x: number;
    y: number;
    z: number;
    h: number;
    brake: number;
    length: number;
  }[] = [];
  private eye: readonly [number, number, number] = [0, 0, 0];
  private gathering = false;

  /**
   * Where the camera looks on the ground, city space, set by CarLights each render: cars are
   * picked nearest it, so the list holds what's on screen rather than what's under the camera.
   */
  focus: readonly [number, number, number] | undefined;

  /** Starts a frame's list; `eye` city space, used when there's no focus yet. */
  begin(eye: readonly [number, number, number]): void {
    this.eye = this.focus ?? eye;
    this.picked = [];
    this.gathering = this.on.value > 0;
  }

  /** A moving car, city space, heading in radians from east; keeps it if among the nearest. */
  offer(x: number, y: number, z: number, heading: number, brake: boolean, length = 4.4): void {
    if (!this.gathering) {
      return;
    }
    const d = Math.hypot(x - this.eye[0], y - this.eye[1], z - this.eye[2]);
    const list = this.picked;
    if (list.length > MOVING_CARS && d >= (list.at(-1)?.d ?? Infinity)) {
      return;
    }
    let at = list.length;
    while (at > 0 && (list[at - 1]?.d ?? 0) > d) {
      at--;
    }
    list.splice(at, 0, { d, x, y, z, h: heading, brake: brake ? 1 : 0, length });
    // One past the list, to fade the furthest out before it's swapped.
    if (list.length > MOVING_CARS + 1) {
      list.pop();
    }
  }

  /** Writes the list to the shader. */
  end(): void {
    const list = this.picked;
    const n = Math.min(MOVING_CARS, list.length);
    const cut = list.length > MOVING_CARS ? (list[MOVING_CARS]?.d ?? Infinity) : Infinity;
    const values = this.cars.array as Vector4[];
    for (let k = 0; k < n; k++) {
      const c = list[k];
      if (c === undefined) {
        continue;
      }
      const [x, y, z] = three(c.x, c.y, c.z);
      // The furthest picked fade to nothing as they near the next one out.
      const weight = Number.isFinite(cut)
        ? Math.min(1, Math.max(0, (cut - c.d) / (0.15 * cut)))
        : 1;
      values[k * 2]?.set(x, y, z, Math.cos(c.h));
      values[k * 2 + 1]?.set(Math.sin(c.h), c.brake, weight, c.length);
    }
    this.count.value = this.on.value > 0 ? n : 0;
    this.bin(this.count.value);
  }

  /** Marks in the grid the cells each of the first `n` cars reaches. */
  private bin(n: number): void {
    const values = this.cars.array as Vector4[];
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (let k = 0; k < n; k++) {
      const v = values[k * 2];
      if (v !== undefined) {
        x0 = Math.min(x0, v.x);
        z0 = Math.min(z0, v.z);
        x1 = Math.max(x1, v.x);
        z1 = Math.max(z1, v.z);
      }
    }
    const mask = this.grid.image.data as Uint32Array;
    mask.fill(0);
    if (n > 0) {
      x0 -= CAR_REACH;
      z0 -= CAR_REACH;
      const cell = Math.max(CAR_CELL_MIN, (Math.max(x1 - x0, z1 - z0) + CAR_REACH) / CAR_GRID);
      this.gridAt.value.set(x0, z0);
      this.gridCell.value = cell;
      const at = (v: number, from: number): number =>
        Math.min(CAR_GRID - 1, Math.max(0, Math.floor((v - from) / cell)));
      for (let k = 0; k < n; k++) {
        const v = values[k * 2];
        if (v === undefined) {
          continue;
        }
        for (let j = at(v.z - CAR_REACH, z0); j <= at(v.z + CAR_REACH, z0); j++) {
          for (let i = at(v.x - CAR_REACH, x0); i <= at(v.x + CAR_REACH, x0); i++) {
            const c = j * CAR_GRID + i;
            mask[c] = ((mask[c] ?? 0) | (1 << k)) >>> 0;
          }
        }
      }
    }
    this.grid.needsUpdate = true;
  }
}

/** The controls and lookups a wet road material reads. */
export class WetRoads {
  /** 0 dry, 1 soaked. */
  readonly wetness = uniform(1);
  /** 0 turns the reflected highlights off (static and moving), leaving puddles and pools. */
  readonly reflect = uniform(1);
  /** 0 by day: lamps and signs are off. */
  readonly night = uniform(1);
  readonly moving: MovingHighlights;
  private readonly side = uniform(1);
  private readonly citySize = uniform(1);
  private readonly cellTexture = floatTexture(new Float32Array(4), 1, 1);
  private readonly sourceA = floatTexture(new Float32Array(4), 1, 1);
  /**
   * Per source, as half floats: (nx, ny), (nz, half width), (r, g), (b, half height). One load
   * for all a lobe needs past the reach test: every wet road pixel reads up to CELL_SLOTS
   * sources, and those loads, not the lobe, were most of what reflections cost.
   */
  private readonly sourceB = halfPairTexture(new Uint32Array(4), 1, 1);
  /** Static sources set, for stats. */
  sources = 0;
  /** The last fixed sources and their lists (see setSources). */
  private fixed: { sources: readonly ReflectSource[]; size: number; bins: SourceBins } | undefined;

  constructor(moving = new MovingHighlights()) {
    this.moving = moving;
  }

  /** Sets the static sources for a city `size` metres across. */
  /**
   * The static sources: `fixed`, then `more`. The lists `fixed` alone make are kept, so a change of
   * only `more` (the traffic lights, when track goes down) bins just those.
   */
  setSources(
    fixed: readonly ReflectSource[],
    size: number,
    more: readonly ReflectSource[] = [],
  ): void {
    if (this.fixed?.sources !== fixed || this.fixed.size !== size) {
      // A city edit moves a few lamps: only the cells round them are binned again.
      const bins =
        this.fixed?.size === size
          ? rebinSources(this.fixed.sources, this.fixed.bins, fixed, size)
          : binSources(fixed, size);
      this.fixed = { sources: fixed, size, bins };
    }
    const sources = more.length === 0 ? fixed : [...fixed, ...more];
    const { side, slots } =
      more.length === 0 ? this.fixed.bins : binSources(sources, size, this.fixed.bins);
    this.side.value = side;
    this.citySize.value = size;
    this.sources = sources.length;
    const rows = Math.max(1, Math.ceil(sources.length / SOURCE_ROW));
    const width = Math.min(SOURCE_ROW, Math.max(1, sources.length));
    const a = new Float32Array(width * rows * 4);
    const b = new Uint32Array(width * rows * 4);
    sources.forEach((s, k) => {
      const [x, y, z] = three(s.x, s.y, s.z);
      const [nx, ny, nz] = three(...s.normal);
      a.set([x, y, z, s.reach], k * 4);
      b.set(
        [
          halfPair(nx, ny),
          halfPair(nz, s.halfWidth),
          halfPair(s.color[0], s.color[1]),
          halfPair(s.color[2], s.halfHeight),
        ],
        k * 4,
      );
    });
    replace(this.cellTexture, slots, side * (CELL_SLOTS / 4), side);
    replace(this.sourceA, a, width, rows);
    replace(this.sourceB, b, width, rows);
  }

  /**
   * Rewrites the colour of static sources `first` to `first + rgb.length / 3 - 1` in place, from
   * `rgb` (linear RGB times strength, three floats per source, as `ReflectSource.color`), for
   * lights that change colour while the city stands, such as traffic signals. Everything else a
   * source's texel holds (its half height) and every other source stay as they were, and the
   * sources are not binned again, so a source keeps its place in its cells' shortlists: ranking
   * by its first colour is not redone. Marks the texture for upload once.
   *
   * Throws a RangeError when `rgb` isn't whole triples or the range isn't within the static
   * sources last set (nothing is written then).
   */
  recolor(first: number, rgb: Float32Array): void {
    const count = rgb.length / 3;
    if (
      !Number.isInteger(count) ||
      !Number.isInteger(first) ||
      first < 0 ||
      first + count > this.sources
    ) {
      throw new RangeError(
        `recolor(${String(first)}, ${String(rgb.length)} floats) is outside the ${String(this.sources)} static sources`,
      );
    }
    const data = this.sourceB.image.data as Uint32Array;
    for (let k = 0; k < count; k++) {
      const at = (first + k) * 4;
      // The half height shares the blue's word: keep its high bits.
      const halfHeight = (data[at + 3] ?? 0) & 0xffff0000;
      data[at + 2] = halfPair(rgb[k * 3] ?? 0, rgb[k * 3 + 1] ?? 0);
      data[at + 3] = (DataUtils.toHalfFloat(rgb[k * 3 + 2] ?? 0) | halfHeight) >>> 0;
    }
    this.sourceB.needsUpdate = true;
  }

  /**
   * The wet surface at this fragment: puddles (1 standing water), the
   * normal (three space) and the pixel's footprint in metres.
   */
  surface(): { puddles: Float; cover: Float; normal: Vec3Node; footprint: Float } {
    const w = this.wetness;
    const p = positionWorld;
    const noise = flatNoise2(p.xz.mul(0.09), 2.2);
    // At full wetness the same puddles as before; drier, only their deepest middles.
    const lo = float(0.15).add(float(1).sub(w).mul(0.6));
    const puddles = smoothstep(lo, lo.add(0.4), noise.x).mul(smoothstep(0, 0.1, w));
    const footprint = length(fwidth(p));
    // No ripple normals: any tilt fine enough to matter draws every highlight as contour
    // lines (woodgrain). The streaks in highlights() break reflections up instead.
    const up = normalize(normalWorld);
    const normal = select(up.y.lessThan(0), up.negate(), up);
    // The film isn't even: drier patches break a streak into pieces.
    const cover = max(mix(float(PATCH_LOW), float(1), smoothstep(-0.25, 0.25, noise.y)), puddles);
    return { puddles, cover, normal, footprint };
  }

  /**
   * Light reflected towards the eye at this fragment, linear HDR, for a
   * surface of `roughness` with `normal` and `wet` water on it (0 to 1).
   * `off` above 0 (the detail tint) skips it.
   */
  highlights(
    normal: Vec3Node,
    roughness: Float,
    wet: Float,
    footprint: Float,
    off: Float,
  ): Vec3Node {
    const cellTexture = this.cellTexture;
    const sourceA = this.sourceA;
    const sourceB = this.sourceB;
    const side = this.side;
    const moving = this.moving;
    const reflectOn = this.reflect;
    const night = this.night;
    const fn = Fn(() => {
      const total = vec3(0, 0, 0).toVar();
      const near = float(1).sub(smoothstep(FAR_FROM, FAR_TO, footprint));
      // Street lamps switch by neighbourhood (lamp-switch.ts); signs and cars fade with the night.
      const day = float(1).sub(night);
      const weight = near
        .mul(wet)
        .mul(reflectOn)
        .mul(max(night, anyLampOn(day)))
        .mul(float(1).sub(off));
      If(weight.greaterThan(0.002), () => {
        const X = positionWorld;
        const V = normalize(cameraPosition.sub(X));
        const N = normal;
        const R = reflect(V.negate(), N);
        // Along the view on the surface, and across it.
        const along = V.sub(N.mul(dot(V, N)));
        const T = normalize(along.add(vec3(1e-4, 0, 0)));
        const B = cross(N, T);
        const alpha = max(roughness.mul(roughness), 0.002);
        // Not so tight across that the mesh's faceting shows.
        const ab = max(alpha, ACROSS_MIN);
        const at = ab.mul(STRETCH);

        /** One rectangular source: centre C, outward normal S, half sizes, colour per metre². */
        const shine = (
          C: Vec3Node,
          S: Vec3Node,
          hw: Float,
          hh: Float,
          color: Vec3Node | (() => Vec3Node),
          reach: Float,
          focus: Float,
          // Lobe length along the view and width across it.
          lobeAlong: Float,
          lobeAcross: Float,
        ): Vec3Node => {
          const toC = C.sub(X);
          // Fades over the outer half of its reach, measured on the ground.
          const fade = smoothstep(reach, reach.mul(0.5), length(toC.xz));
          // The full lobe is dear and most sources are nowhere near it: one cheap look from the
          // source's middle first. The rectangle blurs that look by what it subtends.
          const far = max(length(toC), 0.5);
          const toward = toC.div(far);
          const slack = length(vec2(hw, hh)).div(far);
          const Hc = normalize(toward.add(V));
          const off = max(dot(Hc, B).abs().sub(slack), 0).div(lobeAcross);
          const offT = max(dot(Hc, T).abs().sub(slack), 0).div(lobeAlong);
          const front = dot(S, toward.negate()).greaterThan(slack.negate());
          const shone = vec3(0, 0, 0).toVar();
          If(
            fade
              .greaterThan(0)
              .and(front)
              .and(off.mul(off).add(offT.mul(offT)).lessThan(LOBE_CUT)),
            () => {
              // Where the reflected ray crosses the source's plane, clamped onto its rectangle.
              const facing = dot(R, S);
              const t = dot(toC, S).div(min(facing, -1e-3));
              const hit = select(facing.lessThan(-1e-3).and(t.greaterThan(0)), X.add(R.mul(t)), C);
              const across = normalize(vec3(S.z.negate(), 0, S.x).add(vec3(1e-4, 0, 0)));
              const up = cross(S, across);
              const local = hit.sub(C);
              const pu = clamp(dot(local, across), hw.negate(), hw);
              const pv = clamp(dot(local, up), hh.negate(), hh);
              const P = C.add(across.mul(pu)).add(up.mul(pv));
              const Lv = P.sub(X);
              const dist = max(length(Lv), 0.5);
              const L = Lv.div(dist);
              const NoL = max(dot(N, L), 0);
              // Only out of its front, sharper for headlamps.
              const emit = pow(clamp(dot(S, L.negate()), 0, 1), focus);
              const H = normalize(L.add(V));
              const ht = dot(H, T).div(lobeAlong);
              const hb = dot(H, B).div(lobeAcross);
              const hn = dot(H, N);
              const k = ht.mul(ht).add(hb.mul(hb)).add(hn.mul(hn));
              const lobe = float(1).div(lobeAlong.mul(lobeAcross).mul(Math.PI).mul(k.mul(k)));
              // The rectangle widens the lobe: keep its energy (Karis' representative point).
              const size = hw.add(hh).div(dist.mul(2));
              const norm = lobeAlong
                .mul(lobeAcross)
                .div(lobeAlong.add(size).mul(lobeAcross.add(size)));
              const VoH = clamp(dot(V, H), 0, 1);
              const F = float(F0).add(float(1 - F0).mul(pow(float(1).sub(VoH), 5)));
              const LoH = max(dot(L, H), 0.1);
              const vis = float(0.25).div(LoH.mul(LoH));
              shone.assign(
                (typeof color === 'function' ? color() : color)
                  .mul(lobe.mul(norm).mul(F).mul(vis).mul(NoL).mul(emit).mul(fade))
                  .div(dist.mul(dist)),
              );
            },
          );
          return shone;
        };

        // Static sources, this cell's shortlist.
        // Looked up a little off the pixel's own place, a different way for each pixel: where one
        // cell's shortlist gives way to the next, the two mix as grain over CELL_BLEND metres
        // instead of meeting in a hard line along the cell's edge.
        const shake = vec2(
          interleavedGradientNoise(screenCoordinate),
          interleavedGradientNoise(screenCoordinate.add(vec2(47, 113))),
        )
          .sub(0.5)
          .mul(CELL_BLEND);
        const cx = int(clamp(X.x.add(shake.x).div(CELL_SIZE), 0, side.sub(1)));
        const cy = int(clamp(X.z.negate().add(shake.y).div(CELL_SIZE), 0, side.sub(1)));
        // The slice of the compass this pixel looks into, city space: one texel of VIEW_SLOTS.
        const away = normalize(X.xz.sub(cameraPosition.xz).add(vec2(1e-4, 0)));
        const turn = atan(away.y.negate(), away.x)
          .div(2 * Math.PI)
          .add(1)
          .fract();
        const sector = int(min(turn.mul(SECTORS), SECTORS - 1));
        const first = cx
          .mul(SECTORS)
          .add(sector)
          .mul(VIEW_SLOTS / 4);
        // The whole list read up front, both texels at once rather than one by one in the loop.
        const s0 = textureLoad(cellTexture, ivec2(first, cy)).toVar();
        const s1 = textureLoad(cellTexture, ivec2(first.add(1), cy)).toVar();
        // One copy of the lobe in a loop, not inlined per slot. Slots are best first, so the
        // first empty one ends the list.
        Loop(VIEW_SLOTS, ({ i }) => {
          const j = i.mod(4);
          const word = select(i.lessThan(4), s0, s1);
          const index = select(
            j.equal(0),
            word.x,
            select(j.equal(1), word.y, select(j.equal(2), word.z, word.w)),
          );
          If(index.lessThan(0.5), () => {
            Break();
          });
          const k = int(index).sub(1);
          const at2 = ivec2(k.mod(SOURCE_ROW), k.div(SOURCE_ROW));
          const a = textureLoad(sourceA, at2);
          If(length(a.xz.sub(X.xz)).lessThan(a.w), () => {
            const packed = textureLoad(sourceB, at2) as unknown as Node<'uvec4'>;
            const half2 = (word: Node): Node<'vec2'> =>
              unpackHalf2x16(word) as unknown as Node<'vec2'>;
            const nxy = half2(packed.x);
            const nzw = half2(packed.y);
            const rg = half2(packed.z);
            const bh = half2(packed.w);
            const S = vec3(nxy.x, nxy.y, nzw.x);
            const color = vec3(rg.x, rg.y, bh.x);
            // Lamp heads shine straight down; everything else (signs, signals) faces sideways.
            // Worked out only for the few sources that pass shine's first look.
            const shown = (): Vec3Node =>
              color.mul(select(S.y.lessThan(-0.9), lampOn(day, a.x, a.z), night));
            total.addAssign(shine(a.xyz, S, nzw.y, bh.y, shown, a.w, float(1), at, ab));
          });
        });

        // Moving: each car's head and tail lamps, reflected like any other light: small faces at
        // their real height, shining forward or back. A grazing eye sees each as a long streak
        // towards it; a high one a short glow at its mirror point, mostly under the car's own
        // body, with only a little peeking out ahead of the heads and behind the tails. Never a
        // plume down the screen. From high up a shorter lobe than the static sources': a car's
        // lamps sit under a metre up, so the street lamps' long one would still run them out from
        // under it. Near the road a longer, narrower one than theirs: thin streaks towards the
        // eye that fade along their length, not a round pool at the bumper.
        const low = smoothstep(CAR_LOW_FROM, CAR_LOW_TO, V.y);
        const carAlong = ab.mul(mix(float(CAR_STRETCH_LOW), float(CAR_STRETCH), low));
        const carAcross = ab.mul(mix(float(CAR_ACROSS_LOW), float(1), low));
        const cars = vec3(0, 0, 0).toVar();
        // A reflection lies on from the pixel, away from the eye: a car well off that line can't
        // show here, so its four lamps aren't tried. How far off it may be widens with the lobe.
        const swing = min(carAcross.mul(CAR_SWING), 1);
        // Only the cars whose lamps reach this pixel's cell: one bit each.
        const g = X.xz.sub(moving.gridAt).div(moving.gridCell).floor();
        const inGrid = g.x
          .greaterThanEqual(0)
          .and(g.y.greaterThanEqual(0))
          .and(max(g.x, g.y).lessThan(CAR_GRID));
        const gi = ivec2(clamp(g, 0, CAR_GRID - 1));
        const word = (textureLoad(moving.grid, gi) as unknown as Node<'uvec4'>).x;
        const mask = select(inGrid, word, uint(0)).toVar();
        // A while loop: three's types offer Loop only a count or a range.
        const whileLoop = Loop as unknown as (go: Node<'bool'>, body: () => void) => void;
        whileLoop(mask.notEqual(uint(0)), () => {
          // A var, read before the bit is cleared: an expression would be worked out again after.
          const i = int(countTrailingZeros(mask) as unknown as Node<'uint'>).toVar();
          mask.assign(bitAnd(mask, mask.sub(uint(1))));
          const p = moving.cars.element(i.mul(2)) as unknown as Node<'vec4'>;
          const q = moving.cars.element(i.mul(2).add(1)) as unknown as Node<'vec4'>;
          const centre = p.xz;
          const toCar = centre.sub(X.xz);
          const ahead = dot(toCar, away);
          const aside = toCar.x.mul(away.y).sub(toCar.y.mul(away.x)).abs();
          If(
            length(toCar)
              .lessThan(CAR_REACH)
              .and(ahead.greaterThan(-CAR_SPAN))
              .and(aside.lessThan(swing.mul(max(ahead, 0)).add(CAR_SPAN))),
            () => {
              const fwd = vec2(p.w, q.x.negate());
              const side = vec2(fwd.y.negate(), fwd.x).mul(LAMP_APART / 2);
              const half = fwd.mul(q.w.mul(0.5));
              const lamp = (
                at: Node<'vec2'>,
                height: number,
                out: Node<'vec2'>,
                color: Vec3Node,
                focus: number,
              ): Vec3Node =>
                shine(
                  vec3(at.x, p.y.add(height), at.y),
                  normalize(vec3(out.x, -LAMP_DIP, out.y)),
                  float(LAMP_HALF_WIDTH),
                  float(LAMP_HALF_HEIGHT),
                  color,
                  float(CAR_REACH),
                  float(focus),
                  carAlong,
                  carAcross,
                );
              const back = centre.sub(half);
              const front = centre.add(half);
              const red = vec3(...TAIL).mul(float(1).add(q.y.mul(BRAKE_GAIN - 1)));
              const white = vec3(...HEAD);
              const rear = fwd.negate();
              const lit = lamp(back.add(side), TAIL_HEIGHT, rear, red, TAIL_FOCUS)
                .add(lamp(back.sub(side), TAIL_HEIGHT, rear, red, TAIL_FOCUS))
                .add(lamp(front.add(side), HEAD_HEIGHT, fwd, white, HEAD_FOCUS))
                .add(lamp(front.sub(side), HEAD_HEIGHT, fwd, white, HEAD_FOCUS));
              cars.addAssign(lit.mul(q.z));
            },
          );
        });
        total.addAssign(cars.mul(moving.on).mul(night));
        // The streaks scale every source alike: their noise is dear, so only pixels that
        // caught some light pay for it.
        If(max(max(total.x, total.y), total.z).greaterThan(0), () => {
          // Past what a pixel can hold the streaks fade to their mean, so they never shimmer.
          // Rain-pocked water breaks every reflection into streaks running towards the eye, dark
          // asphalt between them. Drawn as rays out from the ground under the camera: such a ray
          // always looks vertical on screen, so a reflection reads as streaks hanging under its
          // light, never as a fan, and the rays keep about the same width on screen near and far.
          const fromEye = X.xz.sub(cameraPosition.xz);
          const out = max(length(fromEye), 1e-3);
          const ray = fromEye.div(out);
          // A pixel's width as an angle about the camera: past what it can hold, the streaks fade
          // to their mean so they never shimmer.
          const pixelAngle = footprint.div(out);
          const fineBlur = smoothstep(0.15, 0.5, pixelAngle.mul(STREAK_FINE));
          const coarseBlur = smoothstep(0.15, 0.5, pixelAngle.mul(STREAK_ACROSS));
          const bar = (noise: Float): Float =>
            mix(float(STREAK_GAP), float(1), smoothstep(-0.2, 0.4, noise));
          // Noise is dear: where a pixel is too wide for a layer, it is its mean and costs none.
          const coarse = float(STREAK_MEAN).toVar();
          If(coarseBlur.lessThan(1), () => {
            const v = bar(mx_noise_float(vec3(ray.mul(STREAK_ACROSS), out.mul(STREAK_ALONG))));
            coarse.assign(mix(v, float(STREAK_MEAN), coarseBlur));
          });
          const fine = float(STREAK_MEAN).toVar();
          If(fineBlur.lessThan(1), () => {
            const v = bar(
              mx_noise_float(vec3(ray.mul(STREAK_FINE), out.mul(STREAK_ALONG * 2).add(17))),
            );
            fine.assign(mix(v, float(STREAK_MEAN), fineBlur));
          });
          total.mulAssign(coarse.mul(fine));
        });
        // Rolls off rather than clipping, so a lamp right below the eye doesn't flood the bloom.
        const lit = total.mul(weight.mul(GAIN));
        const peak = max(max(lit.x, lit.y), lit.z);
        total.assign(lit.div(peak.div(ROLL_OFF).add(1)));
      });
      return total;
    });
    return fn();
  }

  dispose(): void {
    this.cellTexture.dispose();
    this.sourceA.dispose();
    this.sourceB.dispose();
  }
}

/** How far from a car its lamps' reflections can reach, metres. */
const CAR_REACH = 21;
/** Cells per side of the grid that sorts cars by where they reflect, and their least size, metres. */
const CAR_GRID = 32;
const CAR_CELL_MIN = 8;
/** Metres from a car's middle to its furthest lamp, and some. */
const CAR_SPAN = 3;
/** How far a car may lie off the reflected line, per metre on and per unit of lobe width: generous. */
const CAR_SWING = 8;
/**
 * How much longer a car lamp's glossy lobe runs along the view than across it (as STRETCH),
 * from high up and from near the road, and how much narrower than a street lamp's it is near
 * the road. Between them by the view's elevation, sine from CAR_LOW_FROM to CAR_LOW_TO.
 */
const CAR_STRETCH = 2.5;
const CAR_STRETCH_LOW = 22;
const CAR_ACROSS_LOW = 0.35;
const CAR_LOW_FROM = 0.25;
const CAR_LOW_TO = 0.6;
/** Lamps apart; each lamp's half width and height; their height above the road, metres. */
const LAMP_APART = 1.3;
const LAMP_HALF_WIDTH = 0.14;
const LAMP_HALF_HEIGHT = 0.07;
const HEAD_HEIGHT = 0.65;
const TAIL_HEIGHT = 0.8;
/** How far the lamps aim down, and how tight their beams are (higher, tighter). */
const LAMP_DIP = 0.12;
const HEAD_FOCUS = 4;
const TAIL_FOCUS = 1.5;
/** Tail and head lamps' brightness per square metre, linear HDR, as the static sources'. */
const TAIL: readonly [number, number, number] = [90, 3, 1.5];
const HEAD: readonly [number, number, number] = [20, 20, 23];
const BRAKE_GAIN = 1.8;

function replace(
  texture: DataTexture,
  data: Float32Array | Uint32Array,
  width: number,
  height: number,
): void {
  // WebGPU can't write a texture of another size into the old one: let it make a new one.
  const was = texture.image as { width: number; height: number };
  if (was.width !== width || was.height !== height) {
    texture.dispose();
  }
  texture.image = { data, width, height };
  texture.needsUpdate = true;
}

/** For tests: luminance as binSources ranks it. */
export const sourceStrength = (s: ReflectSource): number => luminance(s.color);
