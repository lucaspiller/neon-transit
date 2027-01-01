// Moving-camera check for `yarn shot city --poses ... --motion N`.
// A camera path (keyframes of eye and target) is stepped frame by frame on the
// page; each frame is timed (CPU plus GPU) and screenshotted, and consecutive
// frames are compared so shimmer and popping become a number and an image.
//
// How a frame pair is compared: the camera moved, so pixels move. Each 16 px
// block of the new frame is matched to the old frame within +-3 px (the best
// whole-pixel shift, which follows parallax), and what is left after that
// shift is the residual. Real flicker (a shadow edge crawling, AO noise, a
// level of detail popping, specular sparkle) survives the match; smooth
// motion does not. Whole-pixel matching leaves some resampling noise on
// edges, so the number to watch is the flat one, on pixels with no edge.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import type { Stats } from './measure.ts';
import { stats } from './measure.ts';

type Vec3 = readonly [number, number, number];

export interface Key {
  readonly eye: Vec3;
  readonly target: Vec3;
}

/** A camera path: frames between each pair of keyframes, in a straight line. */
export interface PosePath {
  readonly keys: readonly Key[];
  /** Frames between one key and the next (default 24). */
  readonly steps?: number;
  /** Names for the segments, in order, for the report (pan, zoom-in, zoom-out). */
  readonly segments?: readonly string[];
}

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Every camera of a path, first key to last, with the segment each belongs to. */
export function pathFrames(path: PosePath): { key: Key; segment: number }[] {
  const steps = path.steps ?? 24;
  const frames: { key: Key; segment: number }[] = [];
  for (let s = 0; s + 1 < path.keys.length; s++) {
    const a = path.keys[s];
    const b = path.keys[s + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    for (let i = s === 0 ? 0 : 1; i <= steps; i++) {
      const t = i / steps;
      frames.push({
        key: { eye: lerp(a.eye, b.eye, t), target: lerp(a.target, b.target, t) },
        segment: s,
      });
    }
  }
  return frames;
}

/**
 * The standard slow move for a pose: pan sideways about 1.7 px a frame, zoom in
 * about 2 px a frame at the screen's edge, and zoom back out. Three segments
 * of `steps` frames.
 */
export function defaultPath(pose: Key, steps: number): PosePath {
  const { eye, target } = pose;
  const dx = target[0] - eye[0];
  const dy = target[1] - eye[1];
  const dz = target[2] - eye[2];
  const distance = Math.hypot(dx, dy, dz);
  const flat = Math.hypot(dx, dy) || 1;
  // Right of the view, on the ground plane.
  const pan = 0.0012 * distance * steps;
  const right: Vec3 = [(dy / flat) * pan, (-dx / flat) * pan, 0];
  const moved = (v: Vec3): Vec3 => [v[0] + right[0], v[1] + right[1], v[2] + right[2]];
  const panned: Key = { eye: moved(eye), target: moved(target) };
  // Zoom: the eye moves along the view line towards the target.
  const zoomed: Key = {
    eye: lerp(panned.eye, panned.target, 0.0025 * steps),
    target: panned.target,
  };
  return {
    keys: [pose, panned, zoomed, panned],
    steps,
    segments: ['pan', 'zoom-in', 'zoom-out'],
  };
}

/** The analysis, run in a blank page of the browser (no DOM types in this package). */
const ANALYSER = `
window.analyser = (() => {
  const R = 3;
  const B = 16;
  let prev = null;
  let w = 0;
  let h = 0;
  let heat = null;
  let pairs = 0;
  let worst = { score: -1, img: null, at: -1 };
  async function decode(b64) {
    const blob = await (await fetch('data:image/png;base64,' + b64)).blob();
    const bmp = await createImageBitmap(blob);
    w = bmp.width;
    h = bmp.height;
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const d = g.getImageData(0, 0, w, h).data;
    const luma = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      luma[i] = 0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2];
    }
    return luma;
  }
  // Shifts tried nearest first, so a tie keeps the smallest move.
  const shifts = [];
  for (let sy = -R; sy <= R; sy++) for (let sx = -R; sx <= R; sx++) shifts.push([sx, sy]);
  shifts.sort((p, q) => p[0] * p[0] + p[1] * p[1] - (q[0] * q[0] + q[1] * q[1]));
  return {
    async add(b64) {
      const cur = await decode(b64);
      if (prev === null) {
        prev = cur;
        heat = new Float32Array(w * h);
        return null;
      }
      const res = new Float32Array(w * h);
      const flat = new Uint8Array(w * h);
      for (let by = R; by + B + R <= h; by += B) {
        for (let bx = R; bx + B + R <= w; bx += B) {
          let best = Infinity;
          let bsx = 0;
          let bsy = 0;
          for (const [sx, sy] of shifts) {
            let sad = 0;
            for (let y = by; y < by + B; y += 2) {
              const row = y * w;
              const prow = (y - sy) * w - sx;
              for (let x = bx; x < bx + B; x += 2) sad += Math.abs(cur[row + x] - prev[prow + x]);
            }
            if (sad < best - 1) {
              best = sad;
              bsx = sx;
              bsy = sy;
            }
          }
          for (let y = by; y < by + B; y++) {
            for (let x = bx; x < bx + B; x++) {
              const i = y * w + x;
              res[i] = Math.abs(cur[i] - prev[i - bsy * w - bsx]);
              const gx = Math.abs(cur[i + 1] - cur[i - 1]);
              const gy = Math.abs(cur[i + w] - cur[i - w]);
              flat[i] = gx < 6 && gy < 6 ? 1 : 0;
            }
          }
        }
      }
      let n = 0, sum = 0, nf = 0, sumf = 0, pop = 0, big = 0;
      const hist = new Uint32Array(256);
      for (let by = R; by + B + R <= h; by += B) {
        for (let bx = R; bx + B + R <= w; bx += B) {
          for (let y = by; y < by + B; y++) {
            for (let x = bx; x < bx + B; x++) {
              const i = y * w + x;
              const r = res[i];
              heat[i] += r;
              n++;
              sum += r;
              if (r > 24) big++;
              if (flat[i] === 1) {
                nf++;
                sumf += r;
                hist[Math.min(255, Math.round(r))]++;
                if (r > 8) pop++;
              }
            }
          }
        }
      }
      let acc = 0;
      let p99 = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc >= nf * 0.99) { p99 = v; break; }
      }
      const out = {
        mean: sum / n,
        flatMean: nf === 0 ? 0 : sumf / nf,
        flatP99: p99,
        flatPop: nf === 0 ? 0 : pop / nf,
        big: big / n,
        flatShare: nf / n,
      };
      if (out.flatMean > worst.score) worst = { score: out.flatMean, img: res, at: pairs };
      pairs++;
      prev = cur;
      return out;
    },
    async images() {
      const png = async (values, gain) => {
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d');
        const img = g.createImageData(w, h);
        for (let i = 0; i < w * h; i++) {
          const v = Math.min(255, values[i] * gain);
          img.data[i * 4] = v;
          img.data[i * 4 + 1] = v;
          img.data[i * 4 + 2] = v;
          img.data[i * 4 + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
        let s = '';
        for (let i = 0; i < buf.length; i += 8192) s += String.fromCharCode(...buf.subarray(i, i + 8192));
        return btoa(s);
      };
      const mean = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) mean[i] = heat[i] / Math.max(1, pairs);
      return {
        heat: await png(mean, 16),
        worst: worst.img === null ? null : await png(worst.img, 16),
        worstAt: worst.at,
      };
    },
  };
})();
`;

/** One frame pair's residuals: see the top of this file. */
export interface PairDiff {
  /** Mean residual over all matched pixels, 0..255 luma. */
  readonly mean: number;
  /** Mean residual on pixels with no edge. */
  readonly flatMean: number;
  readonly flatP99: number;
  /** Share of edge-free pixels whose residual is above 8/255: pops. */
  readonly flatPop: number;
  /** Share of all pixels whose residual is above 24/255. */
  readonly big: number;
  /** Share of pixels that are edge-free. */
  readonly flatShare: number;
}

export interface MotionResult {
  readonly frames: number;
  readonly segments: readonly string[];
  readonly totalMs: Stats;
  readonly cpuMs: Stats;
  readonly perFrameMs: readonly number[];
  /** Per segment: the mean of each pair's numbers, and the worst pair's flat mean. */
  readonly bySegment: readonly {
    readonly name: string;
    readonly pairs: number;
    readonly mean: number;
    readonly flatMean: number;
    readonly flatP99: number;
    readonly flatPop: number;
    readonly worstFlatMean: number;
  }[];
  readonly overall: {
    readonly mean: number;
    readonly flatMean: number;
    readonly flatP99: number;
    readonly flatPop: number;
    readonly worstFlatMean: number;
  };
  readonly pairs: readonly PairDiff[];
  readonly files: readonly string[];
}

const avg = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
const r4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/**
 * Steps `page` along `path`, timing every frame, and compares consecutive
 * frames. Writes `<name>-path-<i>.png` for the first frame and the end of each
 * segment, `<name>-shimmer-heat.png` (mean residual of all pairs, x16) and
 * `<name>-shimmer-worst.png` (the worst pair's residual, x16).
 */
export async function runMotion(
  browser: Browser,
  page: Page,
  name: string,
  path: PosePath,
  out: string,
): Promise<MotionResult> {
  const frames = pathFrames(path);
  const segmentNames = path.segments ?? path.keys.slice(1).map((_, i) => `segment-${String(i)}`);
  const analysis = await browser.newPage({ viewport: { width: 64, height: 64 } });
  const totals: number[] = [];
  const cpus: number[] = [];
  const pairs: PairDiff[] = [];
  const pairSegment: number[] = [];
  const files: string[] = [];
  try {
    await analysis.setContent('<!doctype html><title>shimmer</title>');
    await analysis.evaluate(ANALYSER);
    const keep = new Set<number>([0]);
    frames.forEach((f, i) => {
      if (f.segment !== frames[i + 1]?.segment) {
        keep.add(i);
      }
    });
    for (const [i, { key, segment }] of frames.entries()) {
      const t = await page.evaluate<{ cpuMs: number; totalMs: number }>(
        `cityPage.step(${JSON.stringify(key.eye)}, ${JSON.stringify(key.target)})`,
      );
      totals.push(t.totalMs);
      cpus.push(t.cpuMs);
      const png = await page.screenshot();
      if (keep.has(i)) {
        const file = join(out, `${name}-path-${String(i).padStart(3, '0')}.png`);
        await writeFile(file, png);
        files.push(file);
      }
      const diff = await analysis.evaluate<PairDiff | null>(
        `analyser.add(${JSON.stringify(png.toString('base64'))})`,
      );
      if (diff !== null) {
        pairs.push(diff);
        pairSegment.push(segment);
      }
    }
    const images = await analysis.evaluate<{ heat: string; worst: string | null; worstAt: number }>(
      'analyser.images()',
    );
    const heat = join(out, `${name}-shimmer-heat.png`);
    await writeFile(heat, Buffer.from(images.heat, 'base64'));
    files.push(heat);
    if (images.worst !== null) {
      const worst = join(out, `${name}-shimmer-worst.png`);
      await writeFile(worst, Buffer.from(images.worst, 'base64'));
      files.push(worst);
    }
  } finally {
    await analysis.close();
  }
  const summary = (list: readonly PairDiff[]): MotionResult['overall'] => ({
    mean: r4(avg(list.map((p) => p.mean))),
    flatMean: r4(avg(list.map((p) => p.flatMean))),
    flatP99: r4(avg(list.map((p) => p.flatP99))),
    flatPop: r4(avg(list.map((p) => p.flatPop))),
    worstFlatMean: r4(Math.max(0, ...list.map((p) => p.flatMean))),
  });
  return {
    frames: frames.length,
    segments: segmentNames,
    totalMs: stats(totals),
    cpuMs: stats(cpus),
    perFrameMs: totals.map((t) => Math.round(t * 100) / 100),
    bySegment: segmentNames.map((segName, s) => ({
      name: segName,
      pairs: pairSegment.filter((p) => p === s).length,
      ...summary(pairs.filter((_, i) => pairSegment[i] === s)),
    })),
    overall: summary(pairs),
    pairs,
    files,
  };
}

export function motionLines(name: string, m: MotionResult): string[] {
  const row = (label: string, v: MotionResult['overall']): string =>
    `shimmer  ${name.padEnd(18)} ${label.padEnd(9)} residual ${v.mean.toFixed(3)} · flat mean ${v.flatMean.toFixed(3)} p99 ${v.flatP99.toFixed(1)} pops>8 ${(v.flatPop * 100).toFixed(3)}% · worst pair ${v.worstFlatMean.toFixed(3)}`;
  return [
    `motion   ${name.padEnd(18)} ${String(m.frames)} frames, mean ${m.totalMs.mean.toFixed(2)} ms p95 ${m.totalMs.p95.toFixed(2)} max ${m.totalMs.max.toFixed(2)}`,
    row('all', m.overall),
    ...m.bySegment.map((s) => row(s.name, s)),
  ];
}
