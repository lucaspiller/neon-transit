import type { ReflectSource, SourceBins } from './wet.ts';
import { CELL_SIZE, SECTORS, VIEW_SLOTS, binSources } from './wet.ts';

/** Past this share of the sources changed, binning them all again is as quick. */
const REBIN_MOST = 0.2;

/** Everything about a source binning reads. */
function fields(s: ReflectSource): number[] {
  return [s.x, s.y, s.z, ...s.normal, s.halfWidth, s.halfHeight, ...s.color, s.reach];
}

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer);

/** A hash of a source's fields, bit for bit: equal sources hash the same. */
function sourceHash(s: ReflectSource): number {
  let h = 0x811c9dc5;
  for (const v of fields(s)) {
    bits[0] = v;
    h = Math.imul(Math.imul(h ^ (words[0] ?? 0), 0x01000193) ^ (words[1] ?? 0), 0x01000193);
  }
  return h;
}

/** Whether two sources are the same to binning. */
function same(a: ReflectSource, b: ReflectSource): boolean {
  const fa = fields(a);
  const fb = fields(b);
  return fa.every((v, i) => Object.is(v, fb[i]));
}

/**
 * The lists binSources(`next`, size) makes, from `bins`, the lists of `prev`: a city edit keeps
 * nearly every lamp and sign, in the same order, and adds or drops a few. Those kept are matched
 * in order; a cell no added or dropped source reaches lists the same sources it did, by their new
 * numbers, and only the cells one does reach are binned again. Falls back to binning all when
 * the two don't match up like that.
 */
export function rebinSources(
  prev: readonly ReflectSource[],
  bins: SourceBins,
  next: readonly ReflectSource[],
  size: number,
): SourceBins {
  const side = Math.max(1, Math.ceil(size / CELL_SIZE));
  if (bins.side !== side || bins.count !== prev.length) {
    return binSources(next, size);
  }
  // Old index of each key, in order, then each new source matched to the first one past the last match.
  const olds = new Map<number, number[]>();
  prev.forEach((s, k) => {
    const key = sourceHash(s);
    const list = olds.get(key);
    if (list === undefined) {
      olds.set(key, [k]);
    } else {
      list.push(k);
    }
  });
  const newOf = new Int32Array(prev.length).fill(-1);
  const changed: ReflectSource[] = [];
  let last = -1;
  for (let n = 0; n < next.length; n++) {
    const s = next[n];
    if (s === undefined) {
      continue;
    }
    const list = olds.get(sourceHash(s));
    while (list !== undefined && list.length > 0 && (list[0] ?? 0) <= last) {
      list.shift();
    }
    // A hash match that isn't the same source: left unmatched, so binned again.
    const at = list?.findIndex((k) => same(prev[k] ?? s, s)) ?? -1;
    const k = at < 0 ? undefined : list?.splice(at, 1)[0];
    if (k === undefined) {
      changed.push(s);
    } else {
      newOf[k] = n;
      last = k;
    }
  }
  prev.forEach((s, k) => {
    if (newOf[k] === -1) {
      changed.push(s);
    }
  });
  if (changed.length > REBIN_MOST * Math.max(prev.length, next.length)) {
    return binSources(next, size);
  }
  // Every cell an added or dropped source can reach.
  const only = new Uint8Array(side * side);
  for (const s of changed) {
    const i0 = Math.max(0, Math.floor((s.x - s.reach) / CELL_SIZE));
    const i1 = Math.min(side - 1, Math.floor((s.x + s.reach) / CELL_SIZE));
    const j0 = Math.max(0, Math.floor((s.y - s.reach) / CELL_SIZE));
    const j1 = Math.min(side - 1, Math.floor((s.y + s.reach) / CELL_SIZE));
    for (let j = j0; j <= j1; j++) {
      only.fill(1, j * side + i0, j * side + i1 + 1);
    }
  }
  // The rest keep their lists, renumbered; those cells start empty.
  const slots = new Float32Array(bins.slots.length);
  const scores = bins.scores.slice();
  const counts = bins.counts.slice();
  const perCell = SECTORS * VIEW_SLOTS;
  for (let cell = 0; cell < side * side; cell++) {
    const from = cell * perCell;
    if (only[cell] === 1) {
      scores.fill(0, from, from + perCell);
      counts.fill(0, cell * SECTORS, (cell + 1) * SECTORS);
      continue;
    }
    for (let q = from; q < from + perCell; q++) {
      const slot = bins.slots[q] ?? 0;
      slots[q] = slot > 0 ? (newOf[slot - 1] ?? -1) + 1 : 0;
    }
  }
  return binSources(next, size, { side, slots, scores, counts, count: 0 }, only);
}
