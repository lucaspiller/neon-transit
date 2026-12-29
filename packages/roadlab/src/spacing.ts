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
/** Grid cell for the search, metres: at least the widest pair's reach plus its room. */
const CELL = 36;

/** Every how many samples (2 m apart) the check looks. */
const STEP = 3;
/** Indices of every STEP-th of n samples, and the last. */
function coarse(n: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < n - 1; k += STEP) {
    out.push(k);
  }
  if (n > 0) {
    out.push(n - 1);
  }
  return out;
}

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

/**
 * Each road's centreline as laid out, `s` still measured from its start: through a bend node the
 * road is rounded off, so each road takes its half of the bend in place of its straight end.
 */
function centrelines(
  samples: readonly Station[][],
  bends: readonly Bent[],
): { p: Point; s: number }[][] {
  const lines: { p: Point; s: number }[][] = samples.map((rows) =>
    rows.map(({ p, s }) => ({ p, s })),
  );
  for (const { rows, ends } of bends) {
    const middle = (rows.at(-1)?.s ?? 0) / 2;
    const halves = [
      rows.filter(({ s }) => s <= middle),
      rows.filter(({ s }) => s >= middle).toReversed(),
    ];
    ends.forEach(({ road, start, s: seam }, side) => {
      const line = lines[road];
      const half = halves[side];
      if (line === undefined || half === undefined || half.length === 0) {
        return;
      }
      // The half runs from the road's trimmed end to the middle of the bend: spread it over the
      // trimmed stretch, so the middle of the bend counts as the road's end.
      const total = line.at(-1)?.s ?? 0;
      const trim = start ? seam : total - seam;
      const out = half.map(({ p }, k) => {
        const along = trim * (1 - k / Math.max(1, half.length - 1));
        return { p, s: start ? along : total - along };
      });
      lines[road] = start
        ? [...out.toReversed(), ...line.filter(({ s }) => s > seam)]
        : [...line.filter(({ s }) => s < seam), ...out];
    });
  }
  return lines;
}

type Fail = (message: string, where: { nodes?: number[]; roads?: number[] }) => void;

interface Closest {
  gap: number;
  room: number;
  /** The junction, for a wedge; -1 for roads that don't meet. */
  node: number;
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
): void {
  const lines = centrelines(samples, bends);
  const lengths = samples.map((rows) => rows.at(-1)?.s ?? 0);
  const roads = graph.roads;
  const count = roads.length;
  const skip = new Uint8Array(count);
  const reachOf = new Float64Array(count);
  const roomOf = new Float64Array(count);
  const first = new Int32Array(count + 1);
  let maxReach = 0;
  let maxRoom = 0;
  roads.forEach((road, id) => {
    const raised = (graph.nodes[road.a]?.h ?? 0) !== 0 || (graph.nodes[road.b]?.h ?? 0) !== 0;
    skip[id] = road.type === 'rail' || raised ? 1 : 0;
    reachOf[id] = reach(road.type);
    roomOf[id] = roomBeside(road.type);
    maxReach = Math.max(maxReach, reachOf[id] ?? 0);
    maxRoom = Math.max(maxRoom, roomOf[id] ?? 0);
    first[id + 1] = (first[id] ?? 0) + coarse(lines[id]?.length ?? 0).length;
  });
  // Every STEP-th sample and the last, in flat arrays: where it is, how far along its road, and
  // the road. Chords between them stand for the road, within a few centimetres on a bend.
  const total = first[count] ?? 0;
  const xs = new Float64Array(total);
  const ys = new Float64Array(total);
  const ss = new Float64Array(total);
  const owner = new Int32Array(total);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  lines.forEach((rows, id) => {
    let k = first[id] ?? 0;
    for (const index of coarse(rows.length)) {
      const { p, s } = required(rows[index]);
      xs[k] = p.x;
      ys[k] = p.y;
      ss[k] = s;
      owner[k] = id;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
      k++;
    }
  });
  if (total === 0) {
    return;
  }
  // The chord from each sample to the next on its road, by grid cell (counting sort).
  const cols = Math.floor((maxX - minX) / CELL) + 1;
  const rowsOfGrid = Math.floor((maxY - minY) / CELL) + 1;
  const cellX = (x: number): number => Math.floor((x - minX) / CELL);
  const cellY = (y: number): number => Math.floor((y - minY) / CELL);
  const start = new Int32Array(cols * rowsOfGrid + 1);
  const eachCell = (k: number, visit: (cell: number) => void): void => {
    const x0 = cellX(Math.min(xs[k] ?? 0, xs[k + 1] ?? 0));
    const x1 = cellX(Math.max(xs[k] ?? 0, xs[k + 1] ?? 0));
    const y0 = cellY(Math.min(ys[k] ?? 0, ys[k + 1] ?? 0));
    const y1 = cellY(Math.max(ys[k] ?? 0, ys[k + 1] ?? 0));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        visit(cy * cols + cx);
      }
    }
  };
  const chords = (visit: (k: number) => void): void => {
    for (let id = 0; id < count; id++) {
      if (skip[id] === 0) {
        for (let k = first[id] ?? 0; k + 1 < (first[id + 1] ?? 0); k++) {
          visit(k);
        }
      }
    }
  };
  chords((k) => {
    eachCell(k, (cell) => {
      start[cell + 1] = (start[cell + 1] ?? 0) + 1;
    });
  });
  for (let c = 0; c < cols * rowsOfGrid; c++) {
    start[c + 1] = (start[c + 1] ?? 0) + (start[c] ?? 0);
  }
  const fill = start.slice(0, -1);
  const inCell = new Int32Array(start[cols * rowsOfGrid] ?? 0);
  chords((k) => {
    eachCell(k, (cell) => {
      const at = fill[cell] ?? 0;
      inCell[at] = k;
      fill[cell] = at + 1;
    });
  });

  const neighbours = graph.nodes.map((): number[] => []);
  for (const road of roads) {
    neighbours[road.a]?.push(road.b);
    neighbours[road.b]?.push(road.a);
  }
  const bestD = new Float64Array(count).fill(Infinity);
  const bestS = new Float64Array(count);
  const touched: number[] = [];
  const worst = new Map<number, Closest>();
  for (let i = 0; i < count; i++) {
    if (skip[i] === 1) {
      continue;
    }
    const road = required(roads[i]);
    const length = required(lengths[i]);
    const far = (reachOf[i] ?? 0) + maxReach + maxRoom;
    for (let a = first[i] ?? 0; a < (first[i + 1] ?? 0); a++) {
      const px = xs[a] ?? 0;
      const py = ys[a] ?? 0;
      const cx = cellX(px);
      const cy = cellY(py);
      for (let y = Math.max(0, cy - 1); y <= Math.min(rowsOfGrid - 1, cy + 1); y++) {
        for (let x = Math.max(0, cx - 1); x <= Math.min(cols - 1, cx + 1); x++) {
          const cell = y * cols + x;
          for (let c = start[cell] ?? 0; c < (start[cell + 1] ?? 0); c++) {
            const k = inCell[c] ?? 0;
            const j = owner[k] ?? 0;
            if (j === i) {
              continue;
            }
            const ax = xs[k] ?? 0;
            const ay = ys[k] ?? 0;
            const abx = (xs[k + 1] ?? 0) - ax;
            const aby = (ys[k + 1] ?? 0) - ay;
            const l2 = abx * abx + aby * aby;
            const u =
              l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / l2)) : 0;
            const d = Math.hypot(ax + abx * u - px, ay + aby * u - py);
            if (d >= far || d >= (bestD[j] ?? 0)) {
              continue;
            }
            if (bestD[j] === Infinity) {
              touched.push(j);
            }
            bestD[j] = d;
            bestS[j] = (ss[k] ?? 0) + ((ss[k + 1] ?? 0) - (ss[k] ?? 0)) * u;
          }
        }
      }
      const s = ss[a] ?? 0;
      for (const j of touched) {
        const d = bestD[j] ?? 0;
        const t = bestS[j] ?? 0;
        bestD[j] = Infinity;
        const other = required(roads[j]);
        const room = Math.max(roomOf[i] ?? 0, roomOf[j] ?? 0);
        const span = (reachOf[i] ?? 0) + (reachOf[j] ?? 0);
        const gap = d - span;
        if (gap >= room) {
          continue;
        }
        // How far this sample is from each end of its road, and the nearest point from each end
        // of the other: a junction may be tight close to itself.
        const ends = [road.a, s, road.b, length - s];
        const otherEnds = [other.a, t, other.b, required(lengths[j]) - t];
        let shared = -1;
        let near = false;
        for (let e = 0; e < 4; e += 2) {
          const n = ends[e] ?? 0;
          const from = ends[e + 1] ?? 0;
          if (n === other.a || n === other.b) {
            shared = n;
            near ||= from < OPENING * (span + room);
            continue;
          }
          for (let f = 0; f < 4; f += 2) {
            const m = otherEnds[f] ?? 0;
            near ||=
              from < span + room &&
              (otherEnds[f + 1] ?? 0) < span + room &&
              neighbours[n]?.includes(m) === true;
          }
        }
        if (near) {
          continue;
        }
        const pair = Math.min(i, j) * count + Math.max(i, j);
        const seen = worst.get(pair);
        if (seen === undefined || gap < seen.gap) {
          worst.set(pair, { gap, room, node: shared });
        }
      }
      touched.length = 0;
    }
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
