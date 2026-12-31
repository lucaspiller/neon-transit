import type {
  AssetBuild,
  Detail,
  MaterialName,
  Paint,
  PlantedTree,
  Vec3,
} from '@neon-transit/assets';
import {
  AssetBuilder,
  atDetail,
  light,
  MeshData,
  place,
  plantTrees,
  Random,
  scale,
  shapes,
  srgb,
  TREE_REACH,
  treeSize,
} from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { cityRoads, fromRoadLab, StreetFlag, StreetKind } from '@neon-transit/core';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import type { Station } from '@neon-transit/roadlab/math.ts';
import { isReservationLane, reservationHalf } from '@neon-transit/roadlab/network.ts';
import { zebraDepth, zebras } from '@neon-transit/roadlab/zebras.ts';
import { placeLamps } from '../lamps.ts';
import { detailNow } from '../parks/detail.ts';
import { KERB_TOP } from './types.ts';

/**
 * Planted boulevard medians. A boulevard has a 7 m central reservation that
 * Road Lab draws as a bare strip; this dresses it as a formal planted
 * median, from the city alone (nothing stored, the same on any thread and
 * whichever way the city is cut into tiles):
 *
 * - granite kerbs along both edges, and across each end;
 * - down the middle a paved band that carries the boulevard's double lamps,
 *   edged in a paler stone, with a short warm lantern at its side now and
 *   then, and a square tree pit with a lime tree between the lamps;
 * - either side, a bed of dark soil with a low clipped hedge along the kerb
 *   in runs of uneven height with gaps, and ragged dark ground cover in
 *   front of it.
 *
 * The median follows the curved centreline (Road Lab's stations), is cut into
 * bays about two metres long, and keeps to what Road Lab leaves bare: it
 * stops before each crossing and junction, and a reservation carrying tram
 * track is left alone for the rails. Lanterns and trees keep clear of the
 * lamps. The lime trees are the shared tree library's (a `PlantedTree`),
 * planted by `buildMedian` along with the rest, so they share its level of
 * detail. Hand-built test maps (generator 0) get nothing.
 *
 * A bay, a lantern and a tree each belong to the tile their midpoint (or
 * foot) stands in, so tiles never double or lose one; a bay that straddles a
 * tile's edge is drawn whole by its own tile.
 */

/** A point on the median's centreline, city space, with the left-hand unit normal across it. */
export interface MedianFrame {
  readonly x: number;
  readonly y: number;
  /** The reservation's top (the road line plus its kerb). */
  readonly z: number;
  readonly nx: number;
  readonly ny: number;
}

/** Bits of `MedianBay.ends`: the median's end kerb at the bay's start, and at its end. */
export const NOSE_START = 1;
export const NOSE_END = 2;
/** Bits of `MedianBay.hedgeEnds`: a hedge starts or ends in this bay, per side. */
export const HEDGE_LEFT_START = 1;
export const HEDGE_LEFT_END = 2;
export const HEDGE_RIGHT_START = 4;
export const HEDGE_RIGHT_END = 8;

/** A stretch of median about two metres long, straight between two frames. */
export interface MedianBay {
  readonly a: MedianFrame;
  readonly b: MedianFrame;
  /** Metres along its run from the run's start to `a`: the paving's flags run with it. */
  readonly s: number;
  /** Hedge height on the left and the right of the direction `a` to `b`, metres; 0 for a gap. */
  readonly hedge: readonly [number, number];
  /** Bits of HEDGE_*: where a hedge starts or ends, so its end is closed. */
  readonly hedgeEnds: number;
  /** How thickly the ground cover grows on each side, 0 to 1. */
  readonly cover: readonly [number, number];
  /** Bits of NOSE_*. */
  readonly ends: number;
  readonly seed: number;
}

/** A warm lantern on the paved band. */
export interface MedianLantern {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** One in a few throws a pool of light (the rest only glow). */
  readonly lit: boolean;
  readonly seed: number;
}

/** A lime tree in its pit; `turn` is the street's direction, which the pit's square follows. */
export interface MedianTree extends PlantedTree {
  readonly turn: number;
}

/** Everything one tile's median holds. */
export interface MedianData {
  readonly bays: readonly MedianBay[];
  readonly lanterns: readonly MedianLantern[];
  readonly trees: readonly MedianTree[];
}

/** The reservation's half width (Road Lab: one lane, 3.5 m), kerb to centre. */
export const MEDIAN_HALF = reservationHalf('boulevard');
/** Half widths across: the paved band, its edging, and the kerb's inner face. */
const BAND = 1.2;
const EDGING = 1.3;
const KERB_IN = MEDIAN_HALF - 0.2;
/** The hedge's foot and top, across (a clipped hedge is narrower at the top). */
const HEDGE_IN = 2.3;
const HEDGE_OUT = 3.1;

/** Bays are about this long, metres (curves are followed in chords this long). */
const BAY = 2;
/** Planting stops this far short of the end of a run, metres, past the kerb across it. */
const END_TRIM = 0.5;
/** Past each crossing, planting stays this far from its edge, metres (the crossing's own half depth and Road Lab's margin are added). */
const CROSSING_MARGIN = 0.5;
/** A street this far above the ground is on a deck (as in lamps.ts). */
const DECK_HEIGHT = 2;
/** Runs shorter than this are left bare. */
const MIN_RUN = 8;

/** A hedge run is this many bays long, a gap between runs is one bay, now and then more. */
const HEDGE_RUN: readonly [number, number] = [2, 5];
const LONG_GAP = 0.18;
const LONG_GAP_BAYS: readonly [number, number] = [2, 4];
/** Hedge heights, metres: each run gets one. */
const HEDGE_HEIGHT: readonly [number, number] = [0.45, 0.7];
/** A bay's chance of bare ground between the hedge and the band, instead of cover. */
const BARE = 0.12;

/** Lanterns stand about this far apart, metres, alternating sides, a few dropped. */
const LANTERN_SPACING: readonly [number, number] = [6.5, 9];
const LANTERN_DROP = 0.15;
const LANTERN_ACROSS = BAND - 0.2;
/** Lanterns keep this far from a lamp and from a tree, and from a run's ends, metres. */
const LANTERN_LAMP_GAP = 2.2;
const LANTERN_TREE_GAP = 1.8;
const LANTERN_END_GAP = 2;
/** Every this many lanterns, one throws a pool of light. */
const LIT_EVERY = 3;
/** What a lantern's light is, candela and metres of reach: a soft pool. */
const LANTERN_CANDELA = 22;
const LANTERN_RANGE = 5.5;

/** Lime trees: spacing along the median, metres, how often one is left out for a clearing. */
const TREE_SPACING: readonly [number, number] = [11, 18];
const TREE_SKIP = 0.15;
/** Heights, metres; the crown must stay over the median (kept inside TREE_CROWN_OUT). */
const TREE_HEIGHT: readonly [number, number] = [6, 8.5];
const TREE_CROWN_OUT = MEDIAN_HALF - 0.4;
/** A tree keeps this far from a lamp (the double lamp's heads reach over the lanes), from a run's end, and from another tree. */
const TREE_LAMP_GAP = 5;
const TREE_END_GAP = 3.5;
const TREE_TREE_GAP = 9;

/** A street flag that keeps a road out of the city's streets proper: paths are all pavement. */
const NOT_STREET = StreetFlag.path;

const GRANITE: Paint = { color: scale(srgb(0x6e6a64), 0.7) };
const EDGING_STONE: Paint = { color: scale(srgb(0x8a8478), 0.7) };
const SETT: Paint = { color: scale(srgb(0x5e5a54), 0.75) };
const SOIL: Paint = { color: scale(srgb(0x1a1d16), 0.5) };
/** The lowest level's whole median: one flat dark strip. */
const FAR: Paint = { color: scale(srgb(0x24301f), 0.8) };
const STEEL: Paint = { color: scale(srgb(0x2a2e36), 0.9) };
/** Near-black greens: clipped hedges read as dark masses at night. */
const HEDGES = [0x1f3a1c, 0x234020, 0x1d3519];
/** How much of those the hedge's paint keeps. */
const HEDGE_DARK: readonly [number, number] = [0.16, 0.24];
/** Dark ground cover: never bright; a few mounds lean olive-brown, barely different. */
const COVER = [0x1c3418, 0x203a1a, 0x182c15, 0x243418];
/** How much of those the cover's paint keeps. */
const COVER_DARK: readonly [number, number] = [0.12, 0.2];
const TUFTS = [0x2c3320, 0x30381f, 0x332f1e];
const WARM = 0xffc27a;

// ---- Placement ---------------------------------------------------------------------------

/** One planted stretch of a boulevard, before it is cut into tiles. */
interface Planted {
  readonly bays: MedianBay[];
  readonly lanterns: MedianLantern[];
  readonly trees: MedianTree[];
}

interface Lamp {
  readonly x: number;
  readonly y: number;
}

const cache = new WeakMap<City, Planted>();
const tiled = new WeakMap<City, Map<number, readonly MedianData[]>>();

/**
 * What stands in tile (ix, iy) of side `tileSize`: same city, same median, on
 * any thread, however the city is cut. Worked out once per city and kept (a
 * City is never changed in place: a road edit is a new City, planted afresh).
 */
export function medianInTile(city: City, ix: number, iy: number, tileSize: number): MedianData {
  const cols = Math.ceil(city.size / tileSize);
  if (city.generator === 0 || ix < 0 || iy < 0 || ix >= cols || iy >= cols) {
    return EMPTY;
  }
  let bySize = tiled.get(city);
  if (bySize === undefined) {
    bySize = new Map();
    tiled.set(city, bySize);
  }
  let tiles = bySize.get(tileSize);
  if (tiles === undefined) {
    tiles = cutIntoTiles(plantedFor(city), cols, tileSize);
    bySize.set(tileSize, tiles);
  }
  return tiles[iy * cols + ix] ?? EMPTY;
}

/** Every bay, lantern and tree of the median, tile by tile: for tests and counts. */
export function allMedian(city: City, tileSize: number): MedianData {
  const cols = Math.ceil(city.size / tileSize);
  const out = {
    bays: [] as MedianBay[],
    lanterns: [] as MedianLantern[],
    trees: [] as MedianTree[],
  };
  for (let iy = 0; iy < cols; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const tile = medianInTile(city, ix, iy, tileSize);
      out.bays.push(...tile.bays);
      out.lanterns.push(...tile.lanterns);
      out.trees.push(...tile.trees);
    }
  }
  return out;
}

const EMPTY: MedianData = { bays: [], lanterns: [], trees: [] };

function cutIntoTiles(all: Planted, cols: number, size: number): MedianData[] {
  const tiles = Array.from({ length: cols * cols }, () => ({
    bays: [] as MedianBay[],
    lanterns: [] as MedianLantern[],
    trees: [] as MedianTree[],
  }));
  const at = (x: number, y: number): number =>
    Math.min(cols - 1, Math.max(0, Math.floor(y / size))) * cols +
    Math.min(cols - 1, Math.max(0, Math.floor(x / size)));
  for (const bay of all.bays) {
    tiles[at((bay.a.x + bay.b.x) / 2, (bay.a.y + bay.b.y) / 2)]?.bays.push(bay);
  }
  for (const lantern of all.lanterns) {
    tiles[at(lantern.x, lantern.y)]?.lanterns.push(lantern);
  }
  for (const tree of all.trees) {
    tiles[at(tree.x, tree.y)]?.trees.push(tree);
  }
  return tiles;
}

function plantedFor(city: City): Planted {
  let planted = cache.get(city);
  if (planted === undefined) {
    planted = plant(city);
    cache.set(city, planted);
  }
  return planted;
}

/** The whole city's median. */
function plant(city: City): Planted {
  const planted: Planted = { bays: [], lanterns: [], trees: [] };
  const { network, layout } = cityRoads(city);
  const { edges } = city;
  const lamps: Lamp[] = placeLamps(city).filter((l) => l.style === 'double');
  const crossings = zebras(network, layout).list;
  for (let e = 0; e < edges.from.length; e++) {
    const rows = layout.streets[e]?.rows ?? [];
    const road = network.roads[e];
    if (
      edges.kind[e] !== StreetKind.boulevard ||
      ((edges.flags[e] ?? 0) & NOT_STREET) !== 0 ||
      road === undefined ||
      rows.length < 2 ||
      // A tram on the reservation keeps it whole for the rails.
      network.tramLanes.some((l) => l.road === e && isReservationLane(road.type, l.lane))
    ) {
      continue;
    }
    const field = roadField(network, layout, e);
    const first = rows[0]?.s ?? 0;
    const last = rows.at(-1)?.s ?? 0;
    // Where Road Lab draws the reservation: it stops before a junction's crossing.
    let lo = first;
    let hi = last;
    const cuts: [number, number][] = [];
    const reach = zebraDepth / 2 + 0.5 + CROSSING_MARGIN;
    for (const zebra of crossings) {
      if (zebra.road !== e) {
        continue;
      }
      if (zebra.junction && zebra.node === road.a) {
        lo = Math.max(lo, zebra.s + reach);
      } else if (zebra.junction && zebra.node === road.b) {
        hi = Math.min(hi, zebra.s - reach);
      } else {
        cuts.push([zebra.s - reach, zebra.s + reach]);
      }
    }
    // Each stretch left between the crossings (a mid-block one cuts the median in two).
    cuts.sort((p, q) => p[0] - q[0]);
    let from = lo + END_TRIM;
    const runs: [number, number][] = [];
    for (const [c0, c1] of cuts) {
      if (c0 - END_TRIM > from) {
        runs.push([from, c0 - END_TRIM]);
      }
      from = Math.max(from, c1 + END_TRIM);
    }
    runs.push([from, hi - END_TRIM]);
    runs.forEach(([s0, s1], k) => {
      if (s1 - s0 >= MIN_RUN) {
        const sample = (s: number): MedianFrame => {
          const p = along(rows, s);
          const c = fromRoadLab(p);
          return { x: c.x, y: c.y, z: field.at(p) + KERB_TOP, nx: 0, ny: 0 };
        };
        // On a deck (a bridge or viaduct) no trees: they'd have no ground to root in.
        const deck = [s0, (s0 + s1) / 2, s1].some((s) => {
          const p = along(rows, s);
          return field.at(p) - field.ground(p) > DECK_HEIGHT;
        });
        plantRun(planted, mixSeed(city.seed, e, k), s0, s1, sample, deck, lamps);
      }
    });
  }
  return planted;
}

/** The point `s` metres along a street's rows, in Road Lab's space. */
function along(rows: readonly Station[], s: number): { x: number; y: number } {
  const i = Math.max(
    1,
    rows.findIndex((row) => row.s >= s),
  );
  const a = rows[i - 1] ?? rows[0];
  const b = rows[i] ?? a;
  if (a === undefined || b === undefined) {
    return { x: 0, y: 0 };
  }
  const u = b.s === a.s ? 0 : Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)));
  return { x: a.p.x + (b.p.x - a.p.x) * u, y: a.p.y + (b.p.y - a.p.y) * u };
}

/** One planted run, from `s0` to `s1` along a street, cut into bays. */
function plantRun(
  out: Planted,
  seed: number,
  s0: number,
  s1: number,
  sample: (s: number) => MedianFrame,
  onDeck: boolean,
  lamps: readonly Lamp[],
): void {
  const random = new Random(seed);
  const count = Math.max(1, Math.round((s1 - s0) / BAY));
  const length = (s1 - s0) / count;
  // The centreline, its normals the left turn of the chord across each point.
  const raw = Array.from({ length: count + 1 }, (_, i) => sample(s0 + i * length));
  const frames = raw.map((f, i): MedianFrame => {
    const p = raw[Math.max(0, i - 1)] ?? f;
    const q = raw[Math.min(count, i + 1)] ?? f;
    const d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    return { ...f, nx: -(q.y - p.y) / d, ny: (q.x - p.x) / d };
  });
  const hedges = [hedgeRuns(random, count), hedgeRuns(random, count)] as const;
  for (let i = 0; i < count; i++) {
    const a = frames[i];
    const b = frames[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    const [left, right] = hedges;
    const before = (side: readonly number[]): boolean => (side[i - 1] ?? 0) > 0;
    const after = (side: readonly number[]): boolean => (side[i + 1] ?? 0) > 0;
    const hl = left[i] ?? 0;
    const hr = right[i] ?? 0;
    out.bays.push({
      a,
      b,
      s: i * length,
      hedge: [hl, hr],
      hedgeEnds:
        (hl > 0 && !before(left) ? HEDGE_LEFT_START : 0) |
        (hl > 0 && !after(left) ? HEDGE_LEFT_END : 0) |
        (hr > 0 && !before(right) ? HEDGE_RIGHT_START : 0) |
        (hr > 0 && !after(right) ? HEDGE_RIGHT_END : 0),
      cover: [coverAt(random, hl), coverAt(random, hr)],
      ends: (i === 0 ? NOSE_START : 0) | (i === count - 1 ? NOSE_END : 0),
      seed: random.int(1, 0x7fffffff),
    });
  }
  // Trees between the lamps, spaced a little differently each time, with clearings.
  const lampNear = (x: number, y: number, gap: number): boolean =>
    lamps.some((l) => Math.hypot(l.x - x, l.y - y) < gap);
  const frameAt = (d: number): MedianFrame => {
    const k = Math.min(count - 1, Math.max(0, Math.floor(d / length)));
    const a = frames[k] ?? frames[0];
    const b = frames[k + 1] ?? a;
    if (a === undefined || b === undefined) {
      return raw[0] ?? { x: 0, y: 0, z: 0, nx: 0, ny: 1 };
    }
    const u = Math.min(1, Math.max(0, d / length - k));
    return lerpFrame(a, b, u);
  };
  const total = count * length;
  const trees: MedianTree[] = [];
  for (
    let d = TREE_END_GAP + random.range(0, TREE_SPACING[0] / 2);
    d <= total - TREE_END_GAP;
    d += random.range(...TREE_SPACING)
  ) {
    const f = frameAt(d);
    const previous = trees.at(-1);
    if (
      random.chance(TREE_SKIP) ||
      onDeck ||
      lampNear(f.x, f.y, TREE_LAMP_GAP) ||
      (previous !== undefined && Math.hypot(previous.x - f.x, previous.y - f.y) < TREE_TREE_GAP)
    ) {
      continue;
    }
    trees.push({ ...limeFor(random), x: f.x, y: f.y, z: f.z, turn: Math.atan2(-f.nx, f.ny) });
  }
  out.trees.push(...trees);
  // Lanterns on the band's edges, one side then the other.
  let side = random.chance(0.5) ? 1 : -1;
  let n = 0;
  let d = LANTERN_END_GAP + random.range(0, 3);
  for (; d <= total - LANTERN_END_GAP; d += random.range(...LANTERN_SPACING)) {
    const f = frameAt(d);
    side = -side;
    const x = f.x + f.nx * side * LANTERN_ACROSS;
    const y = f.y + f.ny * side * LANTERN_ACROSS;
    if (
      random.chance(LANTERN_DROP) ||
      lampNear(x, y, LANTERN_LAMP_GAP) ||
      trees.some((t) => Math.hypot(t.x - x, t.y - y) < LANTERN_TREE_GAP)
    ) {
      continue;
    }
    out.lanterns.push({
      x,
      y,
      z: f.z,
      lit: n++ % LIT_EVERY === 0,
      seed: random.int(1, 0x7fffffff),
    });
  }
}

function lerpFrame(a: MedianFrame, b: MedianFrame, u: number): MedianFrame {
  const nx = a.nx + (b.nx - a.nx) * u;
  const ny = a.ny + (b.ny - a.ny) * u;
  const d = Math.hypot(nx, ny) || 1;
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    z: a.z + (b.z - a.z) * u,
    nx: nx / d,
    ny: ny / d,
  };
}

/** A lime tree whose crown stays over the median: a few tries, each smaller. */
function limeFor(random: Random): PlantedTree {
  let height = random.range(...TREE_HEIGHT);
  for (;;) {
    const spec = { species: 'linden', height, seed: random.int(1, 0x7fffffff) } as const;
    if (treeSize(spec).crownRadius * TREE_REACH <= TREE_CROWN_OUT || height < 3) {
      return { ...spec, x: 0, y: 0, z: 0 };
    }
    height *= 0.92;
  }
}

/** Hedge height per bay along a run, in runs of one height with gaps: 0 is a gap. */
function hedgeRuns(random: Random, count: number): number[] {
  const out: number[] = [];
  // Start somewhere in a hedge or gap, so the two sides don't line up.
  let hedged = random.chance(0.7);
  while (out.length < count) {
    if (hedged) {
      const height = random.range(...HEDGE_HEIGHT);
      const run = random.int(...HEDGE_RUN);
      for (let i = 0; i < run; i++) {
        out.push(height);
      }
    } else {
      const gap = random.chance(LONG_GAP) ? random.int(...LONG_GAP_BAYS) : 1;
      for (let i = 0; i < gap; i++) {
        out.push(0);
      }
    }
    hedged = !hedged;
  }
  return out.slice(0, count);
}

/** How thickly the ground cover grows: thinner or bare in places, thicker where no hedge stands. */
function coverAt(random: Random, hedge: number): number {
  return random.chance(BARE) ? 0 : (hedge > 0 ? 0.45 : 0.8) + random.range(0, 0.4);
}

/** A seed from the city's own and where on it a run is. */
function mixSeed(seed: number, edge: number, run: number): number {
  let h = Math.imul(seed ^ 0x2c1b3c6d, 0x9e3779b1);
  h = Math.imul(h ^ ((edge + 1) * 0x85ebca6b), 0xc2b2ae35);
  h = Math.imul(h ^ ((run + 1) * 0x27d4eb2f), 0x165667b1);
  return ((h ^ (h >>> 15)) >>> 0) % 0x7fffffff || 1;
}

// ---- Building ----------------------------------------------------------------------------

/** The hedge's section across, from the bed side out: [across share of half width, share of height]. */
const HEDGE_SECTION: readonly (readonly [number, number])[] = [
  [-1, 0],
  [-0.92, 0.7],
  [-0.55, 0.96],
  [0.55, 0.96],
  [0.92, 0.7],
  [1, 0],
];
/** How much a hedge's height wanders along it, a share of its own. */
const HEDGE_WANDER = 0.16;
const ZERO_UV = [
  [0, 0],
  [0, 0],
  [0, 0],
] as const;

/** Heights above the reservation's top, metres. */
const KERB_UP = 0.1;
const BAND_LIFT = 0.02;
const EDGING_UP = 0.04;
const BED_LIFT = 0.025;
/** A nose kerb across each end of the median, metres deep. */
const NOSE = 0.3;
/** The lowest level's strip, metres above the top. */
const FAR_LIFT = 0.04;

type Parts = Map<MaterialName, MeshData>;

function mesh(parts: Parts, name: MaterialName): MeshData {
  let m = parts.get(name);
  if (m === undefined) {
    m = new MeshData();
    parts.set(name, m);
  }
  return m;
}

/** `f` pushed `u` across and `h` up. */
function at(f: MedianFrame, u: number, h: number): Vec3 {
  return [f.x + f.nx * u, f.y + f.ny * u, f.z + h];
}

/**
 * A prism along a bay from frame a to b: foot from u0 to u1 across at height
 * z0, top from t0 to t1 at height z1 (a hedge's top is narrower), all above
 * the frames' own heights. `caps`: close the start (1) and the end (2).
 */
function prism(
  m: MeshData,
  [a, b]: readonly [MedianFrame, MedianFrame],
  [u0, u1]: readonly [number, number],
  [t0, t1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  paint: Paint,
  caps = 0,
): void {
  m.quad(at(a, t0, z1), at(b, t0, z1), at(b, t1, z1), at(a, t1, z1), paint);
  m.quad(at(b, u1, z0), at(a, u1, z0), at(a, t1, z1), at(b, t1, z1), paint);
  m.quad(at(a, u0, z0), at(b, u0, z0), at(b, t0, z1), at(a, t0, z1), paint);
  if ((caps & 1) !== 0) {
    m.quad(at(a, u1, z0), at(a, u0, z0), at(a, t0, z1), at(a, t1, z1), paint);
  }
  if ((caps & 2) !== 0) {
    m.quad(at(b, u0, z0), at(b, u1, z0), at(b, t1, z1), at(b, t0, z1), paint);
  }
}

/**
 * A clipped hedge along a bay: a rounded section (a foot, a shoulder, a
 * crown) swept from frame a to b, centred `c` across and `w` wide at the foot.
 * `ha` and `hb` are its heights at each end, so it can rise and fall along
 * a run. `caps`: close the start (1) and the end (2).
 */
function hedge(
  m: MeshData,
  [a, b]: readonly [MedianFrame, MedianFrame],
  c: number,
  w: number,
  [ha, hb]: readonly [number, number],
  paint: Paint,
  caps: number,
): void {
  const side = Math.sign(c);
  const profile = HEDGE_SECTION.map(([across, up]) => [c + side * across * w, up] as const);
  const row = (f: MedianFrame, h: number, k: number): Vec3 => {
    const [u = 0, up = 0] = profile[k] ?? [];
    return at(f, u, up * h);
  };
  // Order the section by growing u, so every face turns the right way.
  const order = side > 0 ? profile.map((_, k) => k) : profile.map((_, k) => profile.length - 1 - k);
  for (let i = 0; i + 1 < order.length; i++) {
    const p = order[i] ?? 0;
    const q = order[i + 1] ?? 0;
    m.quad(row(a, ha, p), row(b, hb, p), row(b, hb, q), row(a, ha, q), paint);
  }
  if ((caps & 1) !== 0) {
    for (let i = 1; i + 1 < order.length; i++) {
      m.tri(
        row(a, ha, order[0] ?? 0),
        row(a, ha, order[i] ?? 0),
        row(a, ha, order[i + 1] ?? 0),
        paint,
        ZERO_UV,
      );
    }
  }
  if ((caps & 2) !== 0) {
    for (let i = 1; i + 1 < order.length; i++) {
      m.tri(
        row(b, hb, order[0] ?? 0),
        row(b, hb, order[i + 1] ?? 0),
        row(b, hb, order[i] ?? 0),
        paint,
        ZERO_UV,
      );
    }
  }
}

/** A flat strip from u0 to u1 at height h; `uv` runs `s` along it and across in metres (for the paving). */
function flat(
  m: MeshData,
  a: MedianFrame,
  b: MedianFrame,
  [u0, u1]: readonly [number, number],
  h: number,
  paint: Paint,
  s?: number,
): void {
  const along = s === undefined ? undefined : s + Math.hypot(b.x - a.x, b.y - a.y);
  m.quad(
    at(a, u0, h),
    at(b, u0, h),
    at(b, u1, h),
    at(a, u1, h),
    paint,
    s === undefined || along === undefined
      ? undefined
      : [
          [u0, s],
          [u0, along],
          [u1, along],
          [u1, s],
        ],
  );
}

/**
 * The median's meshes and lights at one level of detail:
 *
 * - `lowest`: one flat dark strip over the reservation, the trees and the
 *   lanterns' lights;
 * - `low`: also the paved band, the beds and the hedges;
 * - `medium`: the kerbs, the band's edging, the tree pits and the lanterns;
 * - `full`: and the ground cover, in dark ragged mounds.
 *
 * Every level has the same trees (the shared tree library's own levels) and
 * the same few warm lights.
 */
export function buildMedian(data: MedianData, detail: Detail): AssetBuild {
  return atDetail(detail, () => {
    const level = detailNow();
    const parts: Parts = new Map();
    const builder = new AssetBuilder();
    for (const bay of data.bays) {
      if (level >= 3) {
        farBay(parts, bay);
      } else {
        nearBay(parts, bay, level);
      }
    }
    for (const lantern of data.lanterns) {
      if (level <= 1) {
        lanternModel(parts, lantern);
      }
      if (lantern.lit) {
        builder.light({
          position: [lantern.x, lantern.y, lantern.z + 0.95],
          color: light(WARM, 1),
          intensity: LANTERN_CANDELA,
          range: LANTERN_RANGE,
        });
      }
    }
    for (const t of data.trees) {
      if (level <= 1) {
        pit(parts, t);
      }
    }
    for (const [name, m] of parts) {
      builder.add(name, m);
    }
    plantTrees(builder, data.trees);
    return builder.build();
  });
}

function farBay(parts: Parts, bay: MedianBay): void {
  flat(mesh(parts, 'stone'), bay.a, bay.b, [-KERB_IN, KERB_IN], FAR_LIFT, FAR);
}

function nearBay(parts: Parts, bay: MedianBay, level: number): void {
  const { a, b } = bay;
  const ab = [a, b] as const;
  const stone = mesh(parts, 'stone');
  const random = new Random(bay.seed);
  flat(mesh(parts, 'paving'), a, b, [-BAND, BAND], BAND_LIFT, SETT, bay.s);
  // The beds: dark soil from the band's edging to the kerb.
  for (const [u0, u1] of [
    [-KERB_IN, -EDGING],
    [EDGING, KERB_IN],
  ] as const) {
    flat(stone, a, b, [u0, u1], BED_LIFT, SOIL);
  }
  if (level <= 1) {
    for (const side of [-1, 1]) {
      // Edging stone either side of the band, a granite kerb along the edge.
      const edge: [number, number] = side < 0 ? [-EDGING, -BAND] : [BAND, EDGING];
      prism(stone, ab, edge, edge, [0, EDGING_UP], EDGING_STONE);
      const kerb: [number, number] = side < 0 ? [-MEDIAN_HALF, -KERB_IN] : [KERB_IN, MEDIAN_HALF];
      prism(stone, ab, kerb, kerb, [-0.02, KERB_UP], GRANITE);
    }
    // The nose kerbs across the ends, and a cap on the band's flags.
    if ((bay.ends & NOSE_START) !== 0) {
      nose(stone, a, b, true);
    }
    if ((bay.ends & NOSE_END) !== 0) {
      nose(stone, b, a, false);
    }
  }
  const plant = mesh(parts, 'stone');
  // Hedges: left of the direction, then right.
  [bay.hedge[0], bay.hedge[1]].forEach((h, i) => {
    if (h <= 0) {
      return;
    }
    const sign = i === 0 ? 1 : -1;
    // One tone per run (its height picks it), so a run has no seams between bays.
    const pick = (h - HEDGE_HEIGHT[0]) / (HEDGE_HEIGHT[1] - HEDGE_HEIGHT[0]);
    const shade = scale(
      srgb(HEDGES[Math.floor(pick * 7.99) % HEDGES.length] ?? 0),
      HEDGE_DARK[0] + (HEDGE_DARK[1] - HEDGE_DARK[0]) * pick,
    );
    const mine = bay.hedgeEnds >> (i * 2);
    // Its height wanders with where it stands, so neighbouring bays meet.
    const wander = (f: MedianFrame): number =>
      h *
      (1 +
        HEDGE_WANDER *
          (Math.sin(f.x * 0.9 + f.y * 1.3) * 0.6 + Math.sin(f.x * 2.3 - f.y * 1.7) * 0.4));
    hedge(
      plant,
      ab,
      (sign * (HEDGE_IN + HEDGE_OUT)) / 2,
      (HEDGE_OUT - HEDGE_IN) / 2,
      [wander(a), wander(b)],
      { color: shade },
      ((mine & 1) !== 0 ? 1 : 0) | ((mine & 2) !== 0 ? 2 : 0),
    );
  });
  if (level === 0) {
    for (const side of [1, -1]) {
      cover(plant, bay, side, random);
    }
  }
}

/** A granite kerb across the median's end: `a` is the end, `toward` the way into the median. */
function nose(m: MeshData, a: MedianFrame, toward: MedianFrame, atStart: boolean): void {
  const k = NOSE / (Math.hypot(toward.x - a.x, toward.y - a.y) || 1);
  const edge: MedianFrame = {
    ...a,
    x: a.x + (toward.x - a.x) * k,
    y: a.y + (toward.y - a.y) * k,
  };
  const across: [number, number] = [-MEDIAN_HALF, MEDIAN_HALF];
  prism(m, atStart ? [a, edge] : [edge, a], across, across, [-0.02, KERB_UP], GRANITE, 3);
}

/**
 * Dark ground cover on one side: a few big overlapping lumpy mounds, darker
 * than the hedge and stretched along the street, so they merge into one ragged
 * mass over the soil. Where no hedge stands, they spread out to the kerb.
 */
function cover(m: MeshData, bay: MedianBay, side: number, random: Random): void {
  const thickness = bay.cover[side > 0 ? 0 : 1];
  const hedged = bay.hedge[side > 0 ? 0 : 1] > 0;
  const mounds = Math.round(thickness * 3);
  const turn = Math.atan2(-bay.a.nx, bay.a.ny);
  for (let i = 0; i < mounds; i++) {
    const r = random.range(0.55, 0.85);
    // Turned a little, a mound reaches about 1.15 r across: keep it all inside the bed.
    const reach = 1.15 * r;
    const low = EDGING + reach;
    const u = random.range(low, Math.max(low, (hedged ? HEDGE_IN + 0.2 : KERB_IN) - reach));
    const f = lerpFrame(bay.a, bay.b, random.float());
    const tone = random.pick(random.chance(0.3) ? TUFTS : COVER);
    const height = random.range(0.2, 0.4);
    m.append(
      shapes.lathe(
        [
          [0, 0],
          [r, height * 0.45],
          [0, height],
        ],
        { color: scale(srgb(tone), random.range(...COVER_DARK)) },
        6,
      ),
      place(
        f.x + f.nx * u * side,
        f.y + f.ny * u * side,
        f.z + BED_LIFT,
        turn + random.range(-0.4, 0.4),
        [random.range(1.2, 1.7), 1, 1],
      ),
    );
  }
}

/** A short warm lantern: a steel post, a glowing lamp and a cap. */
function lanternModel(parts: Parts, l: MedianLantern): void {
  const metal = mesh(parts, 'metal');
  metal.append(shapes.cylinder(0.07, 0.85, STEEL, 6), place(l.x, l.y, l.z));
  mesh(parts, 'glow').append(
    shapes.cylinder(0.08, 0.16, { color: light(WARM, 2.4) }, 6),
    place(l.x, l.y, l.z + 0.85),
  );
  metal.append(shapes.cylinder(0.11, 0.04, STEEL, 6), place(l.x, l.y, l.z + 1.01));
}

/** A tree pit on the band: a granite frame round a dark grate, turned with the street. */
function pit(parts: Parts, t: MedianTree): void {
  const stone = mesh(parts, 'stone');
  for (const [dx, dy, w, d] of [
    [0, -0.75, 1.6, 0.1],
    [0, 0.75, 1.6, 0.1],
    [-0.75, 0, 0.1, 1.6],
    [0.75, 0, 0.1, 1.6],
  ] as const) {
    const c = Math.cos(t.turn);
    const s = Math.sin(t.turn);
    stone.append(
      shapes.box(w, d, 0.1, GRANITE),
      place(t.x + dx * c - dy * s, t.y + dx * s + dy * c, t.z + BAND_LIFT, t.turn),
    );
  }
  mesh(parts, 'metal').append(
    shapes.box(1.4, 1.4, 0.05, STEEL),
    place(t.x, t.y, t.z + BAND_LIFT, t.turn),
  );
}
