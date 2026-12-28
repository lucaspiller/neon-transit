import type { City } from '@neon-transit/core';
import { createRng, heightAt, nextRange, nextInt } from '@neon-transit/core';

/**
 * A stand-in city for G0: hills, a centre, rings and radial streets. It
 * exists so saves, the map and the simulation have something real to work
 * on. The European street generator replaces it in G1.
 */
const SIZE = 3000;
const TERRAIN_SAMPLES = 65;
const RINGS = [
  { radius: 220, nodes: 6 },
  { radius: 560, nodes: 12 },
  { radius: 950, nodes: 18 },
  { radius: 1350, nodes: 26 },
];

export function generatePlaceholderCity(seed: number): City {
  const rng = createRng(seed);
  const heights = new Float32Array(TERRAIN_SAMPLES * TERRAIN_SAMPLES);
  const hillCount = 3 + nextInt(rng, 3);
  for (let h = 0; h < hillCount; h++) {
    const cx = nextRange(rng, 0, SIZE);
    const cy = nextRange(rng, 0, SIZE);
    const radius = nextRange(rng, 500, 1300);
    const peak = nextRange(rng, 20, 70);
    for (let j = 0; j < TERRAIN_SAMPLES; j++) {
      for (let i = 0; i < TERRAIN_SAMPLES; i++) {
        const x = (i / (TERRAIN_SAMPLES - 1)) * SIZE;
        const y = (j / (TERRAIN_SAMPLES - 1)) * SIZE;
        const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / radius ** 2;
        if (d2 < 1) {
          const index = j * TERRAIN_SAMPLES + i;
          heights[index] = (heights[index] ?? 0) + peak * (1 - d2) ** 2;
        }
      }
    }
  }

  const xs: number[] = [];
  const ys: number[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const centreX = SIZE / 2 + nextRange(rng, -150, 150);
  const centreY = SIZE / 2 + nextRange(rng, -150, 150);
  xs.push(centreX);
  ys.push(centreY);

  let previousRing = [0];
  for (const ring of RINGS) {
    const first = xs.length;
    const turn = nextRange(rng, 0, Math.PI * 2);
    for (let n = 0; n < ring.nodes; n++) {
      const angle = turn + ((n + nextRange(rng, -0.3, 0.3)) / ring.nodes) * Math.PI * 2;
      const radius = ring.radius * nextRange(rng, 0.85, 1.15);
      xs.push(clamp(centreX + Math.cos(angle) * radius));
      ys.push(clamp(centreY + Math.sin(angle) * radius));
    }
    const current: number[] = [];
    for (let n = 0; n < ring.nodes; n++) {
      const a = first + n;
      current.push(a);
      from.push(a);
      to.push(first + ((n + 1) % ring.nodes));
      // A radial street to the nearest node on the ring inside.
      if (previousRing.length === 1 || nextRange(rng, 0, 1) < 0.6) {
        from.push(a);
        to.push(nearest(xs, ys, a, previousRing));
      }
    }
    previousRing = current;
  }

  const nodeX = Float64Array.from(xs);
  const nodeY = Float64Array.from(ys);
  const nodeZ = new Float64Array(xs.length);
  const city: City = {
    seed,
    size: SIZE,
    terrain: { samples: TERRAIN_SAMPLES, heights },
    nodes: { x: nodeX, y: nodeY, z: nodeZ },
    edges: { from: Int32Array.from(from), to: Int32Array.from(to) },
  };
  for (let n = 0; n < nodeZ.length; n++) {
    nodeZ[n] = heightAt(city, nodeX[n] ?? 0, nodeY[n] ?? 0);
  }
  return city;
}

function clamp(v: number): number {
  return Math.min(Math.max(v, 50), SIZE - 50);
}

function nearest(xs: number[], ys: number[], node: number, candidates: number[]): number {
  let best = candidates[0] ?? 0;
  let bestDistance = Infinity;
  for (const c of candidates) {
    const d = ((xs[c] ?? 0) - (xs[node] ?? 0)) ** 2 + ((ys[c] ?? 0) - (ys[node] ?? 0)) ** 2;
    if (d < bestDistance) {
      bestDistance = d;
      best = c;
    }
  }
  return best;
}
