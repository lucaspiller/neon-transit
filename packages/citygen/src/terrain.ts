import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { nextFloat, nextRange, sampleGrid, SEA_LEVEL } from '@neon-transit/core';
import type { Noise2 } from './noise.ts';
import { createNoise, fbm, ridged } from './noise.ts';

export type WaterKind = 'coast' | 'river' | 'both';

export interface TerrainResult {
  readonly samples: number;
  readonly heights: Float32Array;
  readonly water: WaterKind;
  /** The river's centre line, flat [x, y, ...], empty without a river. */
  readonly river: number[];
}

/** Height of land right at the water's edge. */
const SHORE = 1.5;
/**
 * Grade of the ground through the waterline. Heights cross sea level on a
 * ramp rather than a step so the bilinear shoreline follows the true line
 * instead of the sample grid.
 */
const RAMP = 0.15;

export function generateTerrain(rng: RngState, size: number, samples: number): TerrainResult {
  const noise = createNoise(rng);
  const roll = nextFloat(rng);
  const water: WaterKind = roll < 0.4 ? 'coast' : roll < 0.75 ? 'river' : 'both';
  const relief = nextRange(rng, 0.6, 1.4);
  const ridginess = nextRange(rng, 0.2, 1);
  const heights = new Float32Array(samples * samples);
  const step = size / (samples - 1);

  // Base: rolling ground, a few ridged hills, gentle tilt.
  const tiltAngle = nextRange(rng, 0, Math.PI * 2);
  const tilt = nextRange(rng, 0, 25);
  for (let j = 0; j < samples; j++) {
    for (let i = 0; i < samples; i++) {
      const x = i * step;
      const y = j * step;
      const u = x / 1400;
      const v = y / 1400;
      const rolling = (fbm(noise, u, v, 4) + 0.6) * 35;
      const hillMask = Math.max(0, fbm(noise, u * 0.7 + 40, v * 0.7 - 13, 3) + 0.15);
      const hills = ridged(noise, u * 1.3 + 7, v * 1.3 + 3, 4) * 110 * hillMask * ridginess;
      const tilted =
        (((x - size / 2) * PortableMath.cos(tiltAngle) +
          (y - size / 2) * PortableMath.sin(tiltAngle)) /
          size) *
        tilt;
      heights[j * samples + i] = Math.max(4, (rolling + hills + tilted) * relief + 8);
    }
  }

  // The sea comes in from one side; a river (if any) runs to it.
  const seaAngle = nextRange(rng, 0, Math.PI * 2);
  const seaNx = PortableMath.cos(seaAngle);
  const seaNy = PortableMath.sin(seaAngle);
  const coastOffset = size * nextRange(rng, 0.12, 0.32);
  let river: number[] = [];
  if (water !== 'coast') {
    river = traceRiver(rng, noise, heights, samples, size, water === 'both' ? seaAngle : undefined);
    carveRiver(rng, heights, samples, size, river);
  }
  if (water !== 'river') {
    for (let j = 0; j < samples; j++) {
      for (let i = 0; i < samples; i++) {
        const x = i * step;
        const y = j * step;
        // Distance inland from the coastline, bent into bays and headlands.
        const along = (x - size / 2) * -seaNy + (y - size / 2) * seaNx;
        const bend =
          fbm(noise, along / 900 + 91, 3.7, 3) * 260 + fbm(noise, x / 350, y / 350 + 50, 2) * 50;
        const inland =
          size / 2 - coastOffset - ((x - size / 2) * seaNx + (y - size / 2) * seaNy) + bend;
        const k = j * samples + i;
        const h = heights[k] ?? 0;
        if (inland < 0) {
          heights[k] = Math.min(Math.max(inland * RAMP, SEA_LEVEL - 2 + inland * 0.02), h);
        } else {
          // Low ground along the shore, the full relief further in.
          const t = smoothstep(0, 500, inland);
          heights[k] = Math.min(h, SHORE + (h - SHORE) * t, inland * RAMP);
        }
      }
    }
  }
  return { samples, heights, water, river };
}

/** A river bed from one edge to another along low ground, as a smooth line. */
function traceRiver(
  rng: RngState,
  noise: Noise2,
  heights: Float32Array,
  samples: number,
  size: number,
  seaAngle: number | undefined,
): number[] {
  const n = 49;
  const cell = size / (n - 1);
  const h = (i: number, j: number): number =>
    sampleGrid(heights, samples, size, i * cell, j * cell);
  // Entry on one edge, exit on the opposite one (toward the sea if there is one).
  const angle = seaAngle ?? nextRange(rng, 0, Math.PI * 2);
  const edgePoint = (a: number, spread: number): [number, number] => {
    const dx = PortableMath.cos(a);
    const dy = PortableMath.sin(a);
    const scale = 0.5 / Math.max(Math.abs(dx), Math.abs(dy));
    const px = 0.5 + dx * scale - dy * spread;
    const py = 0.5 + dy * scale + dx * spread;
    return [
      Math.round(Math.min(Math.max(px, 0), 1) * (n - 1)),
      Math.round(Math.min(Math.max(py, 0), 1) * (n - 1)),
    ];
  };
  const [ei, ej] = edgePoint(
    angle + Math.PI + nextRange(rng, -0.4, 0.4),
    nextRange(rng, -0.25, 0.25),
  );
  const [xi, xj] = edgePoint(angle + nextRange(rng, -0.3, 0.3), nextRange(rng, -0.25, 0.25));

  // Dijkstra on the coarse grid; climbing is expensive, so the path finds valleys.
  const dist = new Float64Array(n * n).fill(Infinity);
  const prev = new Int32Array(n * n).fill(-1);
  const done = new Uint8Array(n * n);
  const start = ej * n + ei;
  const goal = xj * n + xi;
  dist[start] = 0;
  const heap = new MinHeap();
  heap.push(start, 0);
  while (heap.size > 0) {
    const cur = heap.pop();
    if (done[cur] === 1) {
      continue;
    }
    done[cur] = 1;
    if (cur === goal) {
      break;
    }
    const ci = cur % n;
    const cj = Math.floor(cur / n);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (di === 0 && dj === 0) {
          continue;
        }
        const ni = ci + di;
        const nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= n || nj >= n) {
          continue;
        }
        const k = nj * n + ni;
        const len = Math.hypot(di, dj);
        // Noise wanders the path; the pull to the middle keeps it in town.
        const wander = 1 + 0.9 * (noise(ni * 0.23 + 70, nj * 0.23 - 20) + 1);
        const middle = Math.hypot(ni - n / 2, nj - n / 2) / n;
        const cost =
          len * (wander + h(ni, nj) * 0.06 + Math.max(0, h(ni, nj) - h(ci, cj)) * 0.3 + middle * 3);
        const d = (dist[cur] ?? 0) + cost;
        if (d < (dist[k] ?? Infinity)) {
          dist[k] = d;
          prev[k] = cur;
          heap.push(k, d);
        }
      }
    }
  }
  const path: number[] = [];
  for (let k = goal; k !== -1; k = prev[k] ?? -1) {
    path.push((k % n) * cell, Math.floor(k / n) * cell);
  }
  path.reverse();
  // Stretch the ends past the map edge so the river leaves it cleanly.
  extendEnds(path, size * 0.1);
  let smooth = path;
  for (let r = 0; r < 3; r++) {
    smooth = chaikin(smooth);
  }
  // Meanders: push the line sideways by low-frequency noise along its length.
  const out: number[] = [];
  let along = 0;
  const amp = nextRange(rng, 60, 160);
  for (let k = 0; k < smooth.length; k += 2) {
    const p = Math.max(k - 2, 0);
    const q = Math.min(k + 2, smooth.length - 2);
    const dx = (smooth[q] ?? 0) - (smooth[p] ?? 0);
    const dy = (smooth[q + 1] ?? 0) - (smooth[p + 1] ?? 0);
    const len = Math.hypot(dx, dy) || 1;
    if (k > 0) {
      along += Math.hypot(
        (smooth[k] ?? 0) - (smooth[k - 2] ?? 0),
        (smooth[k + 1] ?? 0) - (smooth[k - 1] ?? 0),
      );
    }
    const off = fbm(noise, along / 700 + 300, 11.1, 2) * amp;
    out.push((smooth[k] ?? 0) - (dy / len) * off, (smooth[k + 1] ?? 0) + (dx / len) * off);
  }
  return chaikin(chaikin(out));
}

function carveRiver(
  rng: RngState,
  heights: Float32Array,
  samples: number,
  size: number,
  river: number[],
): void {
  const halfWidth = nextRange(rng, 28, 55);
  const valley = nextRange(rng, 350, 700);
  const step = size / (samples - 1);
  const reach = halfWidth + valley;
  const dist = polylineDistanceGrid(river, samples, step, reach);
  for (let k = 0; k < dist.length; k++) {
    const d = dist[k] ?? Infinity;
    const h = heights[k] ?? 0;
    if (d < halfWidth) {
      heights[k] = Math.max((d - halfWidth) * RAMP, SEA_LEVEL - 3);
    } else if (d < reach) {
      // Flat banks, then the valley sides rise to the original ground.
      const t = smoothstep(halfWidth, reach, d);
      heights[k] = Math.min(
        h,
        SHORE + (h - SHORE) * t * t * (0.6 + 0.4 * t),
        (d - halfWidth) * RAMP,
      );
    }
  }
}

/** Segments of the polyline that share one scan of the grid. */
const CHUNK = 8;

/**
 * Distance from each grid sample to a polyline, Infinity beyond `reach`.
 * Segments are short next to `reach`, so runs of them share a box, and a
 * sample skips a run whose box is further than the nearest segment so far.
 */
function polylineDistanceGrid(
  line: number[],
  samples: number,
  step: number,
  reach: number,
): Float64Array {
  const d2 = new Float64Array(samples * samples).fill(Infinity);
  for (let start = 0; start + 3 < line.length; start += CHUNK * 2) {
    const end = Math.min(line.length, start + CHUNK * 2 + 2);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let k = start; k + 1 < end; k += 2) {
      minX = Math.min(minX, line[k] ?? 0);
      maxX = Math.max(maxX, line[k] ?? 0);
      minY = Math.min(minY, line[k + 1] ?? 0);
      maxY = Math.max(maxY, line[k + 1] ?? 0);
    }
    const i0 = Math.max(0, Math.floor((minX - reach) / step));
    const i1 = Math.min(samples - 1, Math.ceil((maxX + reach) / step));
    const j0 = Math.max(0, Math.floor((minY - reach) / step));
    const j1 = Math.min(samples - 1, Math.ceil((maxY + reach) / step));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = i * step;
        const y = j * step;
        const idx = j * samples + i;
        let best = d2[idx] ?? Infinity;
        // Nothing in this run's box can beat what's found already.
        const ox = Math.max(minX - x, 0, x - maxX);
        const oy = Math.max(minY - y, 0, y - maxY);
        if (ox * ox + oy * oy > best * (1 + 1e-9)) {
          continue;
        }
        for (let k = start; k + 3 < end; k += 2) {
          const ax = line[k] ?? 0;
          const ay = line[k + 1] ?? 0;
          const dx = (line[k + 2] ?? 0) - ax;
          const dy = (line[k + 3] ?? 0) - ay;
          const len2 = dx * dx + dy * dy;
          const t =
            len2 === 0 ? 0 : Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / len2, 0), 1);
          const v = (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2;
          if (v < best) {
            best = v;
          }
        }
        d2[idx] = best;
      }
    }
  }
  for (let k = 0; k < d2.length; k++) {
    d2[k] = Math.sqrt(d2[k] ?? Infinity);
  }
  return d2;
}

export function distanceToPolyline(line: number[], x: number, y: number): number {
  let best = Infinity;
  for (let k = 0; k + 3 < line.length; k += 2) {
    const ax = line[k] ?? 0;
    const ay = line[k + 1] ?? 0;
    const bx = line[k + 2] ?? 0;
    const by = line[k + 3] ?? 0;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / len2, 0), 1);
    best = Math.min(best, (x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2);
  }
  return Math.sqrt(best);
}

function extendEnds(path: number[], by: number): void {
  if (path.length < 4) {
    return;
  }
  const extend = (ax: number, ay: number, bx: number, by2: number): [number, number] => {
    const dx = ax - bx;
    const dy = ay - by2;
    const len = Math.hypot(dx, dy) || 1;
    return [ax + (dx / len) * by, ay + (dy / len) * by];
  };
  const head = extend(path[0] ?? 0, path[1] ?? 0, path[2] ?? 0, path[3] ?? 0);
  const m = path.length;
  const tail = extend(path[m - 2] ?? 0, path[m - 1] ?? 0, path[m - 4] ?? 0, path[m - 3] ?? 0);
  path.unshift(...head);
  path.push(...tail);
}

export function chaikin(line: number[]): number[] {
  if (line.length < 6) {
    return line;
  }
  const out = [line[0] ?? 0, line[1] ?? 0];
  for (let k = 0; k + 3 < line.length; k += 2) {
    const ax = line[k] ?? 0;
    const ay = line[k + 1] ?? 0;
    const bx = line[k + 2] ?? 0;
    const by = line[k + 3] ?? 0;
    out.push(
      ax * 0.75 + bx * 0.25,
      ay * 0.75 + by * 0.25,
      ax * 0.25 + bx * 0.75,
      ay * 0.25 + by * 0.75,
    );
  }
  out.push(line[line.length - 2] ?? 0, line[line.length - 1] ?? 0);
  return out;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Binary min-heap of (id, priority); ties pop in insertion order. Sifts move
 * a hole rather than swapping, and compare (key, order) pairs directly: it
 * sits in the inner loop of every route and shortest path.
 */
export class MinHeap {
  private readonly ids: number[] = [];
  private readonly keys: number[] = [];
  private readonly order: number[] = [];
  private counter = 0;

  get size(): number {
    return this.ids.length;
  }

  push(id: number, key: number): void {
    const { ids, keys, order } = this;
    const o = this.counter++;
    let k = ids.length;
    ids.push(id);
    keys.push(key);
    order.push(o);
    while (k > 0) {
      const p = (k - 1) >> 1;
      const kp = keys[p] ?? 0;
      if (key > kp || (key === kp && o > (order[p] ?? 0))) {
        break;
      }
      ids[k] = ids[p] ?? 0;
      keys[k] = kp;
      order[k] = order[p] ?? 0;
      k = p;
    }
    ids[k] = id;
    keys[k] = key;
    order[k] = o;
  }

  peekKey(): number {
    return this.keys[0] ?? Infinity;
  }

  pop(): number {
    const { ids, keys, order } = this;
    const top = ids[0] ?? -1;
    const id = ids.pop() ?? -1;
    const key = keys.pop() ?? 0;
    const o = order.pop() ?? 0;
    const n = ids.length;
    if (n === 0) {
      return top;
    }
    let k = 0;
    for (;;) {
      const l = k * 2 + 1;
      if (l >= n) {
        break;
      }
      const r = l + 1;
      let m = l;
      if (r < n) {
        const kl = keys[l] ?? 0;
        const kr = keys[r] ?? 0;
        if (kr < kl || (kr === kl && (order[r] ?? 0) < (order[l] ?? 0))) {
          m = r;
        }
      }
      const km = keys[m] ?? 0;
      if (key < km || (key === km && o < (order[m] ?? 0))) {
        break;
      }
      ids[k] = ids[m] ?? 0;
      keys[k] = km;
      order[k] = order[m] ?? 0;
      k = m;
    }
    ids[k] = id;
    keys[k] = key;
    order[k] = o;
    return top;
  }
}
