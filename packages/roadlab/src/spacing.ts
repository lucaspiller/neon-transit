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

/**
 * What the check looks at on one road, kept for as long as its samples and bend ends last: every
 * STEP-th sample of its centreline and the last, the box of each chord between them and of each
 * block of chords, and what it found beside it.
 */
interface Line {
  ends: readonly BendEnd[];
  xs: Float64Array;
  ys: Float64Array;
  ss: Float64Array;
  cl: Float64Array;
  cr: Float64Array;
  cb: Float64Array;
  ct: Float64Array;
  bl: Float64Array;
  br: Float64Array;
  bb: Float64Array;
  bt: Float64Array;
  left: number;
  right: number;
  bottom: number;
  top: number;
  /** The length of its road. */
  length: number;
  reach: number;
  room: number;
  /** The last check it was in, and its road then. */
  round: number;
  road: number;
  /** In this check: searched in full, near a line come or gone. */
  whole: number;
  beside: number;
  /** The last search that visited it, so each visits it once. */
  seen: number;
  inGrid: boolean;
  /** What it found beside it, in the check `found`. */
  hits: Hits | undefined;
  found: number;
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
 * its road), the other road's line, the distance to its nearest point and how far along it that
 * is, and where the scan round the sample first came within reach of it.
 */
interface Hits {
  a: Int32Array;
  other: Line[];
  d: Float64Array;
  t: Float64Array;
  rank: Int32Array;
  /** What the report made of them, kept while the roads' ends stay the same. */
  report?: Report;
}

/**
 * The hits the report doesn't let off as part of a junction. Which those are rests on the hits
 * and on which nodes the roads join, so it holds while every road joins the same nodes.
 */
interface Report {
  /** The memo's count of changes to the nodes roads join, when it was made. */
  joins: number;
  open: Int32Array;
}

const NONE: Hits = {
  a: new Int32Array(0),
  other: [],
  d: new Float64Array(0),
  t: new Float64Array(0),
  rank: new Int32Array(0),
};

/**
 * The hits of `old` against lines still here, and `added`, in order along the road. Within one
 * sample their order doesn't matter: the report sorts what is new there.
 */
function merged(old: Hits, added: Hits, round: number): Hits {
  const here = (line: Line): boolean => line.round === round;
  let n = added.a.length;
  for (const line of old.other) {
    n += here(line) ? 1 : 0;
  }
  const out: Hits = {
    a: new Int32Array(n),
    other: [],
    d: new Float64Array(n),
    t: new Float64Array(n),
    rank: new Int32Array(n),
  };
  let p = 0;
  let q = 0;
  for (let at = 0; at < n;) {
    while (p < old.a.length && !here(required(old.other[p]))) {
      p++;
    }
    const fromOld =
      q >= added.a.length || (p < old.a.length && (old.a[p] ?? 0) <= (added.a[q] ?? 0));
    const from = fromOld ? old : added;
    const h = fromOld ? p++ : q++;
    out.a[at] = from.a[h] ?? 0;
    out.other.push(required(from.other[h]));
    out.d[at] = from.d[h] ?? 0;
    out.t[at] = from.t[h] ?? 0;
    out.rank[at] = from.rank[h] ?? 0;
    at++;
  }
  return out;
}

/**
 * The search kept between checks: each road's line, by its samples; the lines of the last check,
 * filed by grid cell; and the corner and reach their hits were found with. A line unchanged, with
 * no line come or gone within reach of it, finds the same again, so only roads near a change are
 * searched. Only the last check's lines are held.
 */
export interface SpacingMemo {
  round: number;
  lines: WeakMap<readonly Station[], Line>;
  current: Line[];
  grid: Map<number, Line[]>;
  key: string;
  stamp: number;
  /** The nodes at the ends of each road in the last check, and how often they changed. */
  ends: Int32Array;
  joins: number;
}

export function spacingMemo(): SpacingMemo {
  return {
    round: 0,
    lines: new WeakMap(),
    current: [],
    grid: new Map(),
    key: '',
    stamp: 0,
    ends: new Int32Array(0),
    joins: 0,
  };
}

function sameInts(p: Int32Array, q: Int32Array): boolean {
  if (p.length !== q.length) return false;
  for (let k = 0; k < p.length; k++) {
    if (p[k] !== q[k]) return false;
  }
  return true;
}

/** How many of n samples the check looks at: every STEP-th, and the last. */
const coarseCount = (n: number): number => (n <= 0 ? 0 : Math.ceil((n - 1) / STEP) + 1);

function makeLine(
  ends: readonly BendEnd[],
  own: readonly Station[],
  type: RoadType,
  halves: Map<readonly Station[], Station[][]>,
): Line {
  let line: readonly { p: Point; s: number }[] = own;
  for (const { rows, side, start, seam } of ends) {
    let both = halves.get(rows);
    if (both === undefined) {
      both = [halfOf(rows, 0), halfOf(rows, 1)];
      halves.set(rows, both);
    }
    line = bent(line, both[side] ?? [], start, seam);
  }
  const n = coarseCount(line.length);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const ss = new Float64Array(n);
  for (let index = 0, k = 0; k < n; index = Math.min(index + STEP, line.length - 1), k++) {
    const { p, s } = required(line[index]);
    xs[k] = p.x;
    ys[k] = p.y;
    ss[k] = s;
  }
  // The box of the chord from each sample to the next, and of each run of BLOCK chords, to pass
  // over a long road's far stretches at once.
  const chords = Math.max(0, n - 1);
  const cl = new Float64Array(chords);
  const cr = new Float64Array(chords);
  const cb = new Float64Array(chords);
  const ct = new Float64Array(chords);
  const blocks = (chords >> BLOCK_BITS) + 1;
  const bl = new Float64Array(blocks).fill(Infinity);
  const br = new Float64Array(blocks).fill(-Infinity);
  const bb = new Float64Array(blocks).fill(Infinity);
  const bt = new Float64Array(blocks).fill(-Infinity);
  for (let k = 0; k < chords; k++) {
    cl[k] = Math.min(xs[k] ?? 0, xs[k + 1] ?? 0);
    cr[k] = Math.max(xs[k] ?? 0, xs[k + 1] ?? 0);
    cb[k] = Math.min(ys[k] ?? 0, ys[k + 1] ?? 0);
    ct[k] = Math.max(ys[k] ?? 0, ys[k + 1] ?? 0);
    const block = k >> BLOCK_BITS;
    bl[block] = Math.min(bl[block] ?? 0, cl[k] ?? 0);
    br[block] = Math.max(br[block] ?? 0, cr[k] ?? 0);
    bb[block] = Math.min(bb[block] ?? 0, cb[k] ?? 0);
    bt[block] = Math.max(bt[block] ?? 0, ct[k] ?? 0);
  }
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (let k = 0; k < n; k++) {
    left = Math.min(left, xs[k] ?? 0);
    right = Math.max(right, xs[k] ?? 0);
    bottom = Math.min(bottom, ys[k] ?? 0);
    top = Math.max(top, ys[k] ?? 0);
  }
  return {
    ends,
    xs,
    ys,
    ss,
    cl,
    cr,
    cb,
    ct,
    bl,
    br,
    bb,
    bt,
    left,
    right,
    bottom,
    top,
    length: own.at(-1)?.s ?? 0,
    reach: reach(type),
    room: roomBeside(type),
    round: 0,
    road: -1,
    whole: 0,
    beside: 0,
    seen: 0,
    inGrid: false,
    hits: undefined,
    found: 0,
  };
}

/** The grid cells a box covers, on a grid fixed in space so it can be kept between checks. */
function cellsOf(l: number, r: number, b: number, t: number, visit: (cell: number) => void): void {
  for (let cy = Math.floor(b / ROAD_CELL); cy <= Math.floor(t / ROAD_CELL); cy++) {
    for (let cx = Math.floor(l / ROAD_CELL); cx <= Math.floor(r / ROAD_CELL); cx++) {
      visit((cy + 32768) * 65536 + cx + 32768);
    }
  }
}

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
  const round = ++memo.round;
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

  // Each road's line. Two roads alike share their samples: the second gets a copy of its own,
  // kept for this check only.
  const lineOf: (Line | undefined)[] = [];
  const current: Line[] = [];
  let maxReach = 0;
  let maxRoom = 0;
  let minX = Infinity;
  let minY = Infinity;
  for (let id = 0; id < count; id++) {
    const road = required(roads[id]);
    const own = samples[id] ?? [];
    const ends = endsOf[id] ?? [];
    let line = memo.lines.get(own);
    if (
      line?.reach !== reach(road.type) ||
      line.room !== roomBeside(road.type) ||
      !same(line.ends, ends)
    ) {
      line = makeLine(ends, own, road.type, halves);
      memo.lines.set(own, line);
    }
    // Railways and raised roads aren't checked, but still set the scan's corner and reach.
    maxReach = Math.max(maxReach, line.reach);
    maxRoom = Math.max(maxRoom, line.room);
    if (line.xs.length > 0) {
      minX = Math.min(minX, line.left);
      minY = Math.min(minY, line.bottom);
    }
    const raised = (graph.nodes[road.a]?.h ?? 0) !== 0 || (graph.nodes[road.b]?.h ?? 0) !== 0;
    if (road.type === 'rail' || raised) {
      lineOf.push(undefined);
      continue;
    }
    if (line.round === round) {
      line = { ...line, round: 0, inGrid: false, hits: undefined, found: 0 };
    }
    line.round = round;
    line.road = id;
    lineOf.push(line);
    current.push(line);
  }
  const key = `${String(minX)},${String(minY)},${String(maxReach)},${String(maxRoom)}`;
  const keep = key === memo.key;
  memo.key = key;

  // The lines of the last check that are gone drop out of the grid, and the new ones go in.
  const grid = memo.grid;
  const gone: Line[] = [];
  for (const line of memo.current) {
    if (line.round === round) continue;
    gone.push(line);
    line.hits = undefined;
    if (line.inGrid) {
      line.inGrid = false;
      cellsOf(line.left, line.right, line.bottom, line.top, (cell) => {
        const list = grid.get(cell);
        if (list === undefined) return;
        const at = list.indexOf(line);
        if (at >= 0) list.splice(at, 1);
        if (list.length === 0) grid.delete(cell);
      });
    }
  }
  for (const line of current) {
    if (line.inGrid || line.xs.length === 0) continue;
    line.inGrid = true;
    cellsOf(line.left, line.right, line.bottom, line.top, (cell) => {
      const list = grid.get(cell);
      if (list === undefined) grid.set(cell, [line]);
      else list.push(line);
    });
  }
  memo.current = current;
  let stamp = 0;
  /** Each line whose box comes within pad of the box l..r, b..t. */
  const linesNear = (
    l: number,
    r: number,
    b: number,
    t: number,
    pad: number,
    visit: (line: Line) => void,
  ): void => {
    stamp = ++memo.stamp;
    cellsOf(l - pad, r + pad, b - pad, t + pad, (cell) => {
      for (const line of grid.get(cell) ?? []) {
        if (
          line.left - r <= pad &&
          l - line.right <= pad &&
          line.bottom - t <= pad &&
          b - line.top <= pad
        ) {
          visit(line);
        }
      }
    });
  };
  // A line in several cells is visited once per call.
  const once = (visit: (line: Line) => void) => (line: Line) => {
    if (line.seen === stamp) return;
    line.seen = stamp;
    visit(line);
  };

  // Searched in full: lines with nothing found last time. Searched again beside those: lines
  // within reach of one. What a line found beside a line now gone is dropped.
  const reachAll = 2 * maxReach + maxRoom;
  const whole: Line[] = [];
  for (const line of current) {
    if (!keep || line.found !== round - 1 || line.hits === undefined) {
      whole.push(line);
    }
  }
  const besides = new Set<Line>();
  for (const line of [...whole, ...gone]) {
    linesNear(
      line.left,
      line.right,
      line.bottom,
      line.top,
      reachAll,
      once((other) => besides.add(other)),
    );
  }
  for (const line of whole) line.whole = round;
  for (const line of besides) line.beside = round;

  const orderX = (x: number): number => Math.floor((x - minX) / CELL);
  const orderY = (y: number): number => Math.floor((y - minY) / CELL);
  const near: Line[] = [];
  for (const line of current) {
    const all = line.whole === round;
    const old = all ? NONE : (line.hits ?? NONE);
    line.found = round;
    if (!all && line.beside !== round) {
      continue;
    }
    const reachI = line.reach;
    const roomI = line.room;
    // No road can break the rule beside this one from farther than this.
    const far = reachI + maxReach + maxRoom;
    near.length = 0;
    linesNear(
      line.left,
      line.right,
      line.bottom,
      line.top,
      far,
      once((other) => {
        if (other !== line && (all || other.whole === round)) near.push(other);
      }),
    );
    const hitA: number[] = [];
    const hitOther: Line[] = [];
    const hitD: number[] = [];
    const hitT: number[] = [];
    const hitRank: number[] = [];
    const { xs, ys } = line;
    for (let a = 0; a < xs.length; a++) {
      const px = xs[a] ?? 0;
      const py = ys[a] ?? 0;
      const ox = orderX(px);
      const oy = orderY(py);
      for (const j of near) {
        // Past this the pair keeps its room; a little over, so the rule itself decides.
        const limit = (reachI + j.reach + Math.max(roomI, j.room)) * (1 + 1e-9);
        if (
          px - j.right >= limit ||
          j.left - px >= limit ||
          py - j.top >= limit ||
          j.bottom - py >= limit
        ) {
          continue;
        }
        const { cl, cr, cb, ct, bl, br, bb, bt } = j;
        // The first of the nine cells round the sample, row by row, that holds chord k of j,
        // then k along j: where the scan met it.
        const rankOf = (k: number): number => {
          const x = Math.max(orderX(cl[k] ?? 0), ox - 1);
          const y = Math.max(orderY(cb[k] ?? 0), oy - 1);
          return ((y - oy + 1) * 3 + x - ox + 1) * RANKS + k;
        };
        let bestD = Infinity;
        let bestT = 0;
        let bestRank = Infinity;
        // Where the scan first came within reach of j: the order pairs are reported in.
        let firstRank = Infinity;
        for (let k = 0; k < cl.length; k++) {
          if ((k & ((1 << BLOCK_BITS) - 1)) === 0) {
            const block = k >> BLOCK_BITS;
            if (
              px - (br[block] ?? 0) >= far ||
              (bl[block] ?? 0) - px >= far ||
              py - (bt[block] ?? 0) >= far ||
              (bb[block] ?? 0) - py >= far
            ) {
              k += (1 << BLOCK_BITS) - 1;
              continue;
            }
          }
          if (
            px - (cr[k] ?? 0) >= far ||
            (cl[k] ?? 0) - px >= far ||
            py - (ct[k] ?? 0) >= far ||
            (cb[k] ?? 0) - py >= far
          ) {
            continue;
          }
          const ax = j.xs[k] ?? 0;
          const ay = j.ys[k] ?? 0;
          const abx = (j.xs[k + 1] ?? 0) - ax;
          const aby = (j.ys[k + 1] ?? 0) - ay;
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
            firstRank = Math.min(firstRank, rankOf(k));
            continue;
          }
          const d = Math.hypot(dx, dy);
          if (d >= far) {
            continue;
          }
          const rank = rankOf(k);
          firstRank = Math.min(firstRank, rank);
          // Of two equally near, the one the scan met first.
          if (d < limit && (d < bestD || (d === bestD && rank < bestRank))) {
            bestD = d;
            bestRank = rank;
            bestT = (j.ss[k] ?? 0) + ((j.ss[k + 1] ?? 0) - (j.ss[k] ?? 0)) * u;
          }
        }
        if (bestRank === Infinity) {
          continue;
        }
        hitA.push(a);
        hitOther.push(j);
        hitD.push(bestD);
        hitT.push(bestT);
        hitRank.push(firstRank);
      }
    }
    const added: Hits = {
      a: Int32Array.from(hitA),
      other: hitOther,
      d: Float64Array.from(hitD),
      t: Float64Array.from(hitT),
      rank: Int32Array.from(hitRank),
    };
    line.hits = all ? added : merged(old, added, round);
  }

  // Which nodes are joined, only worked out when some pair is too close.
  let neighbours: number[][] | undefined;
  const joined = (n: number, m: number): boolean => {
    if (neighbours === undefined) {
      const list = graph.nodes.map((): number[] => []);
      for (const road of roads) {
        list[road.a]?.push(road.b);
        list[road.b]?.push(road.a);
      }
      neighbours = list;
    }
    return neighbours[n]?.includes(m) === true;
  };
  // Reports hold while every road joins the same nodes.
  const ends = new Int32Array(2 * count);
  roads.forEach(({ a, b }, id) => {
    ends[2 * id] = a;
    ends[2 * id + 1] = b;
  });
  if (!sameInts(ends, memo.ends)) {
    memo.joins++;
  }
  memo.ends = ends;
  const reportOf = (line: Line, hits: Hits, ia: number, ib: number): Report => {
    if (hits.report?.joins === memo.joins) {
      return hits.report;
    }
    const length = line.length;
    const open: number[] = [];
    for (let h = 0; h < hits.a.length; h++) {
      const other = required(hits.other[h]);
      const j = other.road;
      const room = Math.max(line.room, other.room);
      const span = line.reach + other.reach;
      if ((hits.d[h] ?? 0) - span >= room) {
        continue;
      }
      // How far this sample is from each end of its road, and the nearest point from each end
      // of the other: a junction may be tight close to itself.
      const s = line.ss[hits.a[h] ?? 0] ?? 0;
      const t = hits.t[h] ?? 0;
      const { a: ja, b: jb } = required(roads[j]);
      let close = false;
      for (let e = 0; e < 2; e++) {
        const n = e === 0 ? ia : ib;
        const from = e === 0 ? s : length - s;
        if (n === ja || n === jb) {
          close ||= from < OPENING * (span + room);
          continue;
        }
        close ||=
          (from < span + room && t < span + room && joined(n, ja)) ||
          (from < span + room && other.length - t < span + room && joined(n, jb));
      }
      if (!close) {
        open.push(h);
      }
    }
    hits.report = { joins: memo.joins, open: Int32Array.from(open) };
    return hits.report;
  };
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
    const line = lineOf[i];
    const hits = line?.hits;
    if (line === undefined || hits === undefined || hits.a.length === 0) {
      continue;
    }
    const { a: ia, b: ib } = required(roads[i]);
    const report = reportOf(line, hits, ia, ib);
    let at = -1;
    for (const h of report.open) {
      const a = hits.a[h] ?? 0;
      if (a !== at) {
        if (fresh.length > 0) {
          flush();
        }
        at = a;
      }
      const other = required(hits.other[h]);
      const j = other.road;
      const room = Math.max(line.room, other.room);
      const gap = (hits.d[h] ?? 0) - line.reach - other.reach;
      const { a: ja, b: jb } = required(roads[j]);
      const shared = ia === ja || ia === jb ? ia : -1;
      const node = ib === ja || ib === jb ? ib : shared;
      const pair = Math.min(i, j) * count + Math.max(i, j);
      const seen = worst.get(pair);
      if (seen === undefined) {
        fresh.push({ j, rank: hits.rank[h] ?? 0, pair, closest: { gap, room, node } });
      } else if (gap < seen.gap) {
        worst.set(pair, { gap, room, node });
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
