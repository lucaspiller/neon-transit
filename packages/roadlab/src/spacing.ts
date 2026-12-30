import { required } from './math.ts';
import type { Point, Station } from './math.ts';
import { types, verge } from './network.ts';
import type { Network, RoadType } from './network.ts';

/**
 * Room a road wants between its pavement and the pavement of another road beside it, in metres:
 * enough for a row of buildings, more beside a wide road. A pair takes the larger of the two.
 */
export const roomBeside = (type: RoadType): number =>
  types[type].lanes >= 6 ? 9 : types[type].lanes >= 4 ? 7 : 5;
/**
 * Two arms of a junction must have that room between their pavements this many times the room
 * plus both pavement half widths from the junction: about 24° between them, whatever their width.
 */
const OPENING = 2.4;
/**
 * Cell of the grid that orders the search, metres: at least the widest pair's reach plus its
 * room. Which of two equally near points on a road counts, and the order pairs are reported in
 * (which the fixes follow), are as a scan of the nine cells round each sample, row by row, meets
 * them.
 */
const CELL = 36;
/** Cell of the grid roads are found by, metres. */
const ROAD_CELL = 64;
/** Chords run in blocks of 2 ** BLOCK_BITS. */
const BLOCK_BITS = 3;
/** Rank of a chord in the scan round a sample: its cell's place in the scan, then its index. */
const RANKS = 2 ** 20;

/** Every how many samples (2 m apart) the check looks. */
const STEP = 3;
/** Pavement half width: centreline to the back of the pavement. */
const reach = (type: RoadType): number => types[type].half + verge(type);

/** A rounded bend: its centreline, from the first road's end to the second's. */
interface Bent {
  rows: Station[];
  ends: readonly [
    { road: number; start: boolean; s: number },
    { road: number; start: boolean; s: number },
  ];
}

/** A bend end on a road: the bend's rows, which half of them, the road's end and its seam. */
interface BendEnd {
  rows: readonly Station[];
  side: number;
  start: boolean;
  seam: number;
}

/** The bend's first half, or (side 1) its second half from the far end. */
function halfOf(rows: readonly Station[], side: number): Station[] {
  const middle = (rows.at(-1)?.s ?? 0) / 2;
  const half: Station[] = [];
  if (side === 0) {
    for (const row of rows) {
      if (row.s <= middle) {
        half.push(row);
      }
    }
  } else {
    for (let k = rows.length - 1; k >= 0; k--) {
      const row = required(rows[k]);
      if (row.s >= middle) {
        half.push(row);
      }
    }
  }
  return half;
}

/**
 * A road's centreline through a bend node, `s` still measured from its start: the road is
 * rounded off, so it takes its half of the bend in place of its straight end.
 */
function bent(
  line: readonly { p: Point; s: number }[],
  half: readonly Station[],
  start: boolean,
  seam: number,
): readonly { p: Point; s: number }[] {
  const n = half.length;
  if (n === 0) {
    return line;
  }
  // The half runs from the road's trimmed end to the middle of the bend: spread it over the
  // trimmed stretch, so the middle of the bend counts as the road's end.
  const total = line.at(-1)?.s ?? 0;
  const trim = start ? seam : total - seam;
  const along = (k: number): number => trim * (1 - k / Math.max(1, n - 1));
  const next: { p: Point; s: number }[] = [];
  if (start) {
    for (let k = n - 1; k >= 0; k--) {
      next.push({ p: required(half[k]).p, s: along(k) });
    }
    for (const row of line) {
      if (row.s > seam) {
        next.push(row);
      }
    }
  } else {
    for (const row of line) {
      if (row.s < seam) {
        next.push(row);
      }
    }
    for (let k = 0; k < n; k++) {
      next.push({ p: required(half[k]).p, s: total - along(k) });
    }
  }
  return next;
}

/** What the check looks at on one road, kept for as long as its samples and bend ends last. */
interface Coarse {
  ends: readonly BendEnd[];
  /** Every STEP-th sample of its centreline and the last: x, y, s. */
  data: Float64Array;
  reach: number;
  room: number;
  shape: number;
  /** The memo generation the shape number belongs to. */
  generation: number;
}

type Fail = (message: string, where: { nodes?: number[]; roads?: number[] }) => void;

interface Closest {
  gap: number;
  room: number;
  /** The junction, for a wedge; -1 for roads that don't meet. */
  node: number;
}

/**
 * What one road found beside it: for each sample near another road, the sample (counted along
 * its road), the other road's shape, the distance to its nearest point and how far along it that
 * is, and where the scan round the sample first came within reach of it.
 */
interface Hits {
  a: Int32Array;
  shape: Int32Array;
  d: Float64Array;
  t: Float64Array;
  rank: Int32Array;
}

const NONE: Hits = {
  a: new Int32Array(0),
  shape: new Int32Array(0),
  d: new Float64Array(0),
  t: new Float64Array(0),
  rank: new Int32Array(0),
};

/**
 * The hits of `old` against roads still here, and `added`, in order along the road. Within one
 * sample their order doesn't matter: the report sorts what is new there.
 */
function merged(old: Hits, added: Hits, here: (shape: number) => boolean): Hits {
  let n = added.a.length;
  for (let h = 0; h < old.a.length; h++) {
    n += here(old.shape[h] ?? 0) ? 1 : 0;
  }
  const out: Hits = {
    a: new Int32Array(n),
    shape: new Int32Array(n),
    d: new Float64Array(n),
    t: new Float64Array(n),
    rank: new Int32Array(n),
  };
  let p = 0;
  let q = 0;
  for (let at = 0; at < n;) {
    while (p < old.a.length && !here(old.shape[p] ?? 0)) {
      p++;
    }
    const fromOld =
      q >= added.a.length || (p < old.a.length && (old.a[p] ?? 0) <= (added.a[q] ?? 0));
    const from = fromOld ? old : added;
    const h = fromOld ? p++ : q++;
    out.a[at] = from.a[h] ?? 0;
    out.shape[at] = from.shape[h] ?? 0;
    out.d[at] = from.d[h] ?? 0;
    out.t[at] = from.t[h] ?? 0;
    out.rank[at] = from.rank[h] ?? 0;
    at++;
  }
  return out;
}

/**
 * The search kept between layouts: each road shape seen, as its pavement and room and its
 * samples (x, y, s), and what each road shape found beside it last time. A road whose shape is
 * unchanged, with no shape come or gone within reach of it, finds the same again, so only roads
 * near a change are searched.
 */
export interface SpacingMemo {
  buckets: Map<number, number[]>;
  shapes: Float64Array[];
  found: Map<number, Hits>;
  /** What the check looks at on each road, by its samples. */
  coarse: WeakMap<readonly Station[], Coarse>;
  /** The grid and reach the hits were found with. */
  key: string;
  /** Counts the times the shapes were forgotten, which renumbers them. */
  generation: number;
}

export function spacingMemo(): SpacingMemo {
  return {
    buckets: new Map(),
    shapes: [],
    found: new Map(),
    coarse: new WeakMap(),
    key: '',
    generation: 0,
  };
}

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer);
const mix = (h: number, v: number): number => {
  bits[0] = v;
  return Math.imul(Math.imul(h ^ (words[0] ?? 0), 0x01000193) ^ (words[1] ?? 0), 0x01000193);
};

/** A number for the road's shape: its pavement, room and samples from..to. Equal shapes share it. */
function shapeOf(
  memo: SpacingMemo,
  reach: number,
  room: number,
  xs: Float64Array,
  ys: Float64Array,
  ss: Float64Array,
  from: number,
  to: number,
): number {
  let h = mix(mix(0x811c9dc5 ^ (to - from), reach), room);
  for (let k = from; k < to; k++) {
    h = mix(mix(mix(h, xs[k] ?? 0), ys[k] ?? 0), ss[k] ?? 0);
  }
  const bucket = memo.buckets.get(h) ?? [];
  for (const id of bucket) {
    const data = memo.shapes[id];
    if (data?.length !== 2 + 3 * (to - from) || !Object.is(data[0], reach)) {
      continue;
    }
    let same = Object.is(data[1], room);
    for (let k = from, at = 2; same && k < to; k++, at += 3) {
      same =
        Object.is(data[at], xs[k]) &&
        Object.is(data[at + 1], ys[k]) &&
        Object.is(data[at + 2], ss[k]);
    }
    if (same) {
      return id;
    }
  }
  const data = new Float64Array(2 + 3 * (to - from));
  data[0] = reach;
  data[1] = room;
  for (let k = from, at = 2; k < to; k++, at += 3) {
    data[at] = xs[k] ?? 0;
    data[at + 1] = ys[k] ?? 0;
    data[at + 2] = ss[k] ?? 0;
  }
  const id = memo.shapes.length;
  memo.shapes.push(data);
  bucket.push(id);
  memo.buckets.set(h, bucket);
  return id;
}

/** How many of n samples the check looks at: every STEP-th, and the last. */
const coarseCount = (n: number): number => (n <= 0 ? 0 : Math.ceil((n - 1) / STEP) + 1);

/**
 * Roads too close together: two roads that don't meet keep a building's depth between their
 * pavements, and two arms of a junction open to that room within a short way of it, wider roads
 * needing more. Railways and roads with a raised end (passing over or under) are left out.
 */
export function checkSpacing(
  graph: Network,
  samples: readonly Station[][],
  bends: readonly Bent[],
  fail: Fail,
  memo: SpacingMemo = spacingMemo(),
): void {
  const roads = graph.roads;
  const count = roads.length;
  // Shapes of roads long gone pile up as a network is edited: once they far outnumber the roads,
  // start again, which costs one search in full.
  if (memo.shapes.length > 8 * count + 64) {
    memo.buckets.clear();
    memo.shapes = [];
    memo.found = new Map();
    memo.key = '';
    memo.generation++;
  }
  // The bend ends on each road, in the order they round it off.
  const endsOf: BendEnd[][] = [];
  const halves = new Map<readonly Station[], Station[][]>();
  for (const { rows, ends } of bends) {
    ends.forEach(({ road, start, s: seam }, side) => {
      (endsOf[road] ??= []).push({ rows, side, start, seam });
    });
  }
  const same = (p: readonly BendEnd[], q: readonly BendEnd[]): boolean =>
    p.length === q.length &&
    p.every(
      (e, k) =>
        e.rows === q[k]?.rows &&
        e.side === q[k].side &&
        e.start === q[k].start &&
        Object.is(e.seam, q[k].seam),
    );
  const coarse: Coarse[] = [];
  const skip = new Uint8Array(count);
  const reachOf = new Float64Array(count);
  const roomOf = new Float64Array(count);
  const lengths = new Float64Array(count);
  const first = new Int32Array(count + 1);
  let maxReach = 0;
  let maxRoom = 0;
  for (let id = 0; id < count; id++) {
    const road = required(roads[id]);
    const raised = (graph.nodes[road.a]?.h ?? 0) !== 0 || (graph.nodes[road.b]?.h ?? 0) !== 0;
    skip[id] = road.type === 'rail' || raised ? 1 : 0;
    reachOf[id] = reach(road.type);
    roomOf[id] = roomBeside(road.type);
    const own = samples[id] ?? [];
    lengths[id] = own.at(-1)?.s ?? 0;
    maxReach = Math.max(maxReach, reachOf[id] ?? 0);
    maxRoom = Math.max(maxRoom, roomOf[id] ?? 0);
    const ends = endsOf[id] ?? [];
    let known = memo.coarse.get(own);
    if (known === undefined || !same(known.ends, ends)) {
      let line: readonly { p: Point; s: number }[] = own;
      for (const { rows, side, start, seam } of ends) {
        let both = halves.get(rows);
        if (both === undefined) {
          both = [halfOf(rows, 0), halfOf(rows, 1)];
          halves.set(rows, both);
        }
        line = bent(line, both[side] ?? [], start, seam);
      }
      const data = new Float64Array(3 * coarseCount(line.length));
      for (
        let index = 0, at = 0;
        at < data.length;
        index = Math.min(index + STEP, line.length - 1)
      ) {
        const { p, s } = required(line[index]);
        data[at++] = p.x;
        data[at++] = p.y;
        data[at++] = s;
      }
      known = { ends, data, reach: 0, room: 0, shape: -1, generation: memo.generation };
      memo.coarse.set(own, known);
    }
    coarse[id] = known;
    first[id + 1] = (first[id] ?? 0) + known.data.length / 3;
  }
  // Every STEP-th sample and the last, in flat arrays: where it is and how far along its road.
  // Chords between them stand for the road, within a few centimetres on a bend.
  const total = first[count] ?? 0;
  if (total === 0) {
    return;
  }
  const xs = new Float64Array(total);
  const ys = new Float64Array(total);
  const ss = new Float64Array(total);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let id = 0; id < count; id++) {
    const data = required(coarse[id]).data;
    for (let k = first[id] ?? 0, at = 0; at < data.length; k++, at += 3) {
      const x = data[at] ?? 0;
      const y = data[at + 1] ?? 0;
      xs[k] = x;
      ys[k] = y;
      ss[k] = data[at + 2] ?? 0;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  // The box of the chord from each sample to the next.
  const cl = new Float64Array(total);
  const cr = new Float64Array(total);
  const cb = new Float64Array(total);
  const ct = new Float64Array(total);
  for (let k = 0; k + 1 < total; k++) {
    cl[k] = Math.min(xs[k] ?? 0, xs[k + 1] ?? 0);
    cr[k] = Math.max(xs[k] ?? 0, xs[k + 1] ?? 0);
    cb[k] = Math.min(ys[k] ?? 0, ys[k + 1] ?? 0);
    ct[k] = Math.max(ys[k] ?? 0, ys[k + 1] ?? 0);
  }
  // The box of each run of BLOCK chords, to pass over a long road's far stretches at once.
  const blocks = (total >> BLOCK_BITS) + 1;
  const bl = new Float64Array(blocks).fill(Infinity);
  const br = new Float64Array(blocks).fill(-Infinity);
  const bb = new Float64Array(blocks).fill(Infinity);
  const bt = new Float64Array(blocks).fill(-Infinity);
  for (let k = 0; k + 1 < total; k++) {
    const block = k >> BLOCK_BITS;
    bl[block] = Math.min(bl[block] ?? 0, cl[k] ?? 0);
    br[block] = Math.max(br[block] ?? 0, cr[k] ?? 0);
    bb[block] = Math.min(bb[block] ?? 0, cb[k] ?? 0);
    bt[block] = Math.max(bt[block] ?? 0, ct[k] ?? 0);
  }
  /** True when no chord of k's block comes within reach of (x, y). */
  const blockOut = (k: number, x: number, y: number, reach: number): boolean => {
    const block = k >> BLOCK_BITS;
    return (
      x - (br[block] ?? 0) >= reach ||
      (bl[block] ?? 0) - x >= reach ||
      y - (bt[block] ?? 0) >= reach ||
      (bb[block] ?? 0) - y >= reach
    );
  };
  const blockEnd = (k: number): number => (((k >> BLOCK_BITS) + 1) << BLOCK_BITS) - 1;

  // Each road's shape, and the road with each shape now. Two roads alike can't be told apart:
  // then each counts as its own shape, and nothing is kept for next time.
  const shape = new Int32Array(count).fill(-1);
  const roadOf = new Map<number, number>();
  let alike = false;
  for (let id = 0; id < count && !alike; id++) {
    if (skip[id] === 0) {
      const known = required(coarse[id]);
      if (
        known.shape < 0 ||
        known.generation !== memo.generation ||
        known.reach !== reachOf[id] ||
        known.room !== roomOf[id]
      ) {
        known.generation = memo.generation;
        known.reach = reachOf[id] ?? 0;
        known.room = roomOf[id] ?? 0;
        known.shape = shapeOf(
          memo,
          known.reach,
          known.room,
          xs,
          ys,
          ss,
          first[id] ?? 0,
          first[id + 1] ?? 0,
        );
      }
      const own = known.shape;
      alike = roadOf.has(own);
      shape[id] = own;
      roadOf.set(own, id);
    }
  }
  if (alike) {
    roadOf.clear();
    for (let id = 0; id < count; id++) {
      if (skip[id] === 0) {
        shape[id] = -1 - id;
        roadOf.set(-1 - id, id);
      }
    }
  }
  const key = `${String(minX)},${String(minY)},${String(maxReach)},${String(maxRoom)}`;
  const kept = !alike && key === memo.key ? memo.found : new Map<number, Hits>();

  // Each road's box, and the roads by grid cell (counting sort).
  const left = new Float64Array(count);
  const right = new Float64Array(count);
  const bottom = new Float64Array(count);
  const top = new Float64Array(count);
  const cols = Math.floor((maxX - minX) / ROAD_CELL) + 1;
  const rowsOfGrid = Math.floor((maxY - minY) / ROAD_CELL) + 1;
  const cellX = (x: number): number =>
    Math.max(0, Math.min(cols - 1, Math.floor((x - minX) / ROAD_CELL)));
  const cellY = (y: number): number =>
    Math.max(0, Math.min(rowsOfGrid - 1, Math.floor((y - minY) / ROAD_CELL)));
  const start = new Int32Array(cols * rowsOfGrid + 1);
  const cells = (
    l: number,
    r: number,
    b: number,
    t: number,
    visit: (cell: number) => void,
  ): void => {
    for (let cy = cellY(b); cy <= cellY(t); cy++) {
      for (let cx = cellX(l); cx <= cellX(r); cx++) {
        visit(cy * cols + cx);
      }
    }
  };
  for (let id = 0; id < count; id++) {
    let l = Infinity;
    let r = -Infinity;
    let b = Infinity;
    let t = -Infinity;
    for (let k = first[id] ?? 0; k < (first[id + 1] ?? 0); k++) {
      l = Math.min(l, xs[k] ?? 0);
      r = Math.max(r, xs[k] ?? 0);
      b = Math.min(b, ys[k] ?? 0);
      t = Math.max(t, ys[k] ?? 0);
    }
    left[id] = l;
    right[id] = r;
    bottom[id] = b;
    top[id] = t;
    if (skip[id] === 0 && l <= r) {
      cells(l, r, b, t, (cell) => {
        start[cell + 1] = (start[cell + 1] ?? 0) + 1;
      });
    }
  }
  for (let c = 0; c < cols * rowsOfGrid; c++) {
    start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
  }
  const fill = start.slice(0, -1);
  const inCell = new Int32Array(start[cols * rowsOfGrid] ?? 0);
  for (let id = 0; id < count; id++) {
    if (skip[id] === 0 && (left[id] ?? 0) <= (right[id] ?? 0)) {
      cells(left[id] ?? 0, right[id] ?? 0, bottom[id] ?? 0, top[id] ?? 0, (cell) => {
        const at = fill[cell] ?? 0;
        inCell[at] = id;
        fill[cell] = at + 1;
      });
    }
  }
  /** Each road whose box comes within pad of the box l..r, b..t. */
  const roadsNear = (
    l: number,
    r: number,
    b: number,
    t: number,
    pad: number,
    visit: (j: number) => void,
  ): void => {
    cells(l - pad, r + pad, b - pad, t + pad, (cell) => {
      for (let c = start[cell] ?? 0; c < (start[cell + 1] ?? 0); c++) {
        const j = inCell[c] ?? 0;
        if (
          (left[j] ?? 0) - r <= pad &&
          l - (right[j] ?? 0) <= pad &&
          (bottom[j] ?? 0) - t <= pad &&
          b - (top[j] ?? 0) <= pad
        ) {
          visit(j);
        }
      }
    });
  };

  // Searched in full: roads of a new shape. Searched again beside those: roads within reach of
  // one. What a road found beside a road now gone is dropped.
  const roadAt = new Int32Array(memo.shapes.length).fill(-1);
  for (const [own, id] of roadOf) {
    if (own >= 0) {
      roadAt[own] = id;
    }
  }
  const isNew = new Uint8Array(count);
  const beside = new Uint8Array(count);
  const reachAll = 2 * maxReach + maxRoom;
  const mark = (j: number): void => {
    beside[j] = 1;
  };
  for (let id = 0; id < count; id++) {
    if (skip[id] === 0 && !kept.has(shape[id] ?? 0)) {
      isNew[id] = 1;
      roadsNear(left[id] ?? 0, right[id] ?? 0, bottom[id] ?? 0, top[id] ?? 0, reachAll, mark);
    }
  }

  const orderX = (x: number): number => Math.floor((x - minX) / CELL);
  const orderY = (y: number): number => Math.floor((y - minY) / CELL);
  const stamp = new Int32Array(count).fill(-1);
  const near: number[] = [];
  const keep = new Map<number, Hits>();
  const found: Hits[] = [];
  for (let i = 0; i < count; i++) {
    if (skip[i] === 1) {
      continue;
    }
    const whole = isNew[i] === 1;
    const old = whole ? NONE : (kept.get(shape[i] ?? 0) ?? NONE);
    let stale = false;
    for (let h = 0; h < old.shape.length && !stale; h++) {
      stale = (roadAt[old.shape[h] ?? 0] ?? -1) < 0;
    }
    if (!whole && beside[i] === 0 && !stale) {
      keep.set(shape[i] ?? 0, old);
      found[i] = old;
      continue;
    }
    const reachI = reachOf[i] ?? 0;
    const roomI = roomOf[i] ?? 0;
    // No road can break the rule beside this one from farther than this.
    const far = reachI + maxReach + maxRoom;
    near.length = 0;
    if (whole || beside[i] === 1) {
      roadsNear(left[i] ?? 0, right[i] ?? 0, bottom[i] ?? 0, top[i] ?? 0, far, (j) => {
        if (j !== i && stamp[j] !== i && (whole || isNew[j] === 1)) {
          stamp[j] = i;
          near.push(j);
        }
      });
    }
    const hitA: number[] = [];
    const hitShape: number[] = [];
    const hitD: number[] = [];
    const hitT: number[] = [];
    const hitRank: number[] = [];
    for (let a = first[i] ?? 0; a < (first[i + 1] ?? 0); a++) {
      const px = xs[a] ?? 0;
      const py = ys[a] ?? 0;
      const ox = orderX(px);
      const oy = orderY(py);
      // The first of the nine cells round the sample, row by row, that holds chord k of road j,
      // then k along j: where the scan met it.
      const rankOf = (k: number, from: number): number => {
        const x = Math.max(orderX(cl[k] ?? 0), ox - 1);
        const y = Math.max(orderY(cb[k] ?? 0), oy - 1);
        return ((y - oy + 1) * 3 + x - ox + 1) * RANKS + k - from;
      };
      for (const j of near) {
        // Past this the pair keeps its room; a little over, so the rule itself decides.
        const limit = (reachI + (reachOf[j] ?? 0) + Math.max(roomI, roomOf[j] ?? 0)) * (1 + 1e-9);
        if (
          px - (right[j] ?? 0) >= limit ||
          (left[j] ?? 0) - px >= limit ||
          py - (top[j] ?? 0) >= limit ||
          (bottom[j] ?? 0) - py >= limit
        ) {
          continue;
        }
        const from = first[j] ?? 0;
        const to = (first[j + 1] ?? 0) - 1;
        let bestD = Infinity;
        let bestT = 0;
        let bestRank = Infinity;
        // Where the scan first came within reach of j: the old order pairs are reported in.
        let firstRank = Infinity;
        for (let k = from; k < to; k++) {
          if ((k === from || (k & ((1 << BLOCK_BITS) - 1)) === 0) && blockOut(k, px, py, far)) {
            k = blockEnd(k);
            continue;
          }
          if (
            px - (cr[k] ?? 0) >= far ||
            (cl[k] ?? 0) - px >= far ||
            py - (ct[k] ?? 0) >= far ||
            (cb[k] ?? 0) - py >= far
          ) {
            continue;
          }
          const ax = xs[k] ?? 0;
          const ay = ys[k] ?? 0;
          const abx = (xs[k + 1] ?? 0) - ax;
          const aby = (ys[k + 1] ?? 0) - ay;
          const l2 = abx * abx + aby * aby;
          const u = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2)) : 0;
          const dx = ax + abx * u - px;
          const dy = ay + aby * u - py;
          // Squared first, a little over: the root is only taken near the edge or for near ones.
          const dd = dx * dx + dy * dy;
          if (dd > far * far * (1 + 1e-9)) {
            continue;
          }
          const most = Math.min(limit, far, bestD);
          const sure = dd < far * far * (1 - 1e-9);
          if (sure && dd > most * most * (1 + 1e-9)) {
            firstRank = Math.min(firstRank, rankOf(k, from));
            continue;
          }
          const d = Math.hypot(dx, dy);
          if (d >= far) {
            continue;
          }
          const rank = rankOf(k, from);
          firstRank = Math.min(firstRank, rank);
          // Of two equally near, the one the scan met first.
          if (d < limit && (d < bestD || (d === bestD && rank < bestRank))) {
            bestD = d;
            bestRank = rank;
            bestT = (ss[k] ?? 0) + ((ss[k + 1] ?? 0) - (ss[k] ?? 0)) * u;
          }
        }
        if (bestRank === Infinity) {
          continue;
        }
        hitA.push(a - (first[i] ?? 0));
        hitShape.push(shape[j] ?? 0);
        hitD.push(bestD);
        hitT.push(bestT);
        hitRank.push(firstRank);
      }
    }
    const added: Hits = {
      a: Int32Array.from(hitA),
      shape: Int32Array.from(hitShape),
      d: Float64Array.from(hitD),
      t: Float64Array.from(hitT),
      rank: Int32Array.from(hitRank),
    };
    const hits = whole ? added : merged(old, added, (other) => (roadAt[other] ?? -1) >= 0);
    keep.set(shape[i] ?? 0, hits);
    found[i] = hits;
  }
  memo.found = alike ? new Map<number, Hits>() : keep;
  memo.key = alike ? '' : key;

  const neighbours = graph.nodes.map((): number[] => []);
  for (const road of roads) {
    neighbours[road.a]?.push(road.b);
    neighbours[road.b]?.push(road.a);
  }
  const endA = Int32Array.from(roads, (road) => road.a);
  const endB = Int32Array.from(roads, (road) => road.b);
  const worst = new Map<number, Closest>();
  const fresh: { j: number; rank: number; pair: number; closest: Closest }[] = [];
  // Pairs new at a sample are reported in the order the scan round it came within reach of each.
  const flush = (): void => {
    if (fresh.length > 1) {
      fresh.sort(
        (p, q) =>
          Math.floor(p.rank / RANKS) - Math.floor(q.rank / RANKS) || p.j - q.j || p.rank - q.rank,
      );
    }
    for (const { pair, closest } of fresh) {
      worst.set(pair, closest);
    }
    fresh.length = 0;
  };
  for (let i = 0; i < count; i++) {
    const hits = found[i];
    if (hits === undefined || hits.a.length === 0) {
      continue;
    }
    const ia = endA[i] ?? 0;
    const ib = endB[i] ?? 0;
    const length = lengths[i] ?? 0;
    const reachI = reachOf[i] ?? 0;
    const roomI = roomOf[i] ?? 0;
    let at = -1;
    for (let h = 0; h < hits.a.length; h++) {
      const a = hits.a[h] ?? 0;
      if (a !== at) {
        if (fresh.length > 0) {
          flush();
        }
        at = a;
      }
      const other = hits.shape[h] ?? 0;
      const j = other < 0 ? -1 - other : (roadAt[other] ?? -1);
      const room = Math.max(roomI, roomOf[j] ?? 0);
      const span = reachI + (reachOf[j] ?? 0);
      const gap = (hits.d[h] ?? 0) - span;
      if (gap >= room) {
        continue;
      }
      // How far this sample is from each end of its road, and the nearest point from each end
      // of the other: a junction may be tight close to itself.
      const s = ss[(first[i] ?? 0) + a] ?? 0;
      const t = hits.t[h] ?? 0;
      const ja = endA[j] ?? 0;
      const jb = endB[j] ?? 0;
      const otherLength = lengths[j] ?? 0;
      let shared = -1;
      let close = false;
      for (let e = 0; e < 2; e++) {
        const n = e === 0 ? ia : ib;
        const from = e === 0 ? s : length - s;
        if (n === ja || n === jb) {
          shared = n;
          close ||= from < OPENING * (span + room);
          continue;
        }
        close ||=
          (from < span + room && t < span + room && neighbours[n]?.includes(ja) === true) ||
          (from < span + room &&
            otherLength - t < span + room &&
            neighbours[n]?.includes(jb) === true);
      }
      if (close) {
        continue;
      }
      const pair = Math.min(i, j) * count + Math.max(i, j);
      const seen = worst.get(pair);
      if (seen === undefined) {
        fresh.push({ j, rank: hits.rank[h] ?? 0, pair, closest: { gap, room, node: shared } });
      } else if (gap < seen.gap) {
        worst.set(pair, { gap, room, node: shared });
      }
    }
    flush();
  }
  for (const [pair, { gap, room, node }] of worst) {
    const ids = [Math.floor(pair / count), pair % count];
    if (node >= 0) {
      fail(
        `Roads too close: open the angle so ${String(room)} m fits between the pavements near the junction (now ${gap.toFixed(1)} m).`,
        { nodes: [node], roads: ids },
      );
    } else {
      fail(
        `Roads too close: leave ${String(room)} m between the pavements of roads that don't meet, or join them (now ${gap.toFixed(1)} m).`,
        { roads: ids },
      );
    }
  }
}
