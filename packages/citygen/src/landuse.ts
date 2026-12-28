import type { City, LandUse, RngState } from '@neon-transit/core';
import { LAND_USES, nextFloat, nextRange, StreetKind } from '@neon-transit/core';
import type { Centre } from './centres.ts';
import type { Fields } from './fields.ts';
import { centroid, signedArea } from './geometry.ts';
import type { LotDraft } from './lots.ts';
import type { Noise2 } from './noise.ts';
import { fbm } from './noise.ts';

/**
 * Land use by agglomeration: each use has a smooth score field (shops along
 * main streets and in the centres, offices in a business quarter or two,
 * industry in one or two zones by the water or the edge, leisure by parks
 * and the waterfront, homes everywhere). Scores are blended across each
 * block so neighbours agree, then turned into capacities from floor area.
 */

/** Floor area per unit of capacity, square metres. */
const FLOOR_PER_UNIT: Readonly<Record<LandUse, number>> = {
  homes: 40,
  office: 20,
  industry: 70,
  school: 12,
  retail: 25,
  leisure: 30,
};

const SCHOOL_SPACING = 520;

export interface LandUseResult {
  density: Float32Array;
  accessibility: Float32Array;
  uses: Record<LandUse, Float32Array>;
}

interface Hub {
  x: number;
  y: number;
  r: number;
}

function gauss(hubs: readonly Hub[], x: number, y: number): number {
  let v = 0;
  for (const h of hubs) {
    const d2 = ((x - h.x) ** 2 + (y - h.y) ** 2) / (h.r * h.r);
    v = Math.max(v, Math.exp(-d2));
  }
  return v;
}

export function assignLandUse(
  rng: RngState,
  lots: readonly LotDraft[],
  edges: City['edges'],
  centres: readonly Centre[],
  parks: readonly { x: number; y: number }[],
  f: Fields,
  density: (x: number, y: number) => number,
  noise: Noise2,
): LandUseResult {
  const n = lots.length;
  const cx = new Float64Array(n);
  const cy = new Float64Array(n);
  const area = new Float64Array(n);
  const dens = new Float32Array(n);
  const access = new Float32Array(n);
  const core = centres[0] ?? { x: f.size / 2, y: f.size / 2, radius: 800 };
  for (let i = 0; i < n; i++) {
    const lot = lots[i];
    if (lot === undefined) {
      continue;
    }
    const c = centroid(lot.ring);
    cx[i] = c.x;
    cy[i] = c.y;
    area[i] = signedArea(lot.ring);
    dens[i] = Math.min(Math.max(density(c.x, c.y), 0), 1);
    const kind = edges.kind[lot.frontEdge] ?? 0;
    let centrality = 0;
    for (const ce of centres) {
      centrality = Math.max(
        centrality,
        Math.exp(-Math.hypot(c.x - ce.x, c.y - ce.y) / (ce.radius * 0.9)),
      );
    }
    access[i] = Math.min(Math.max(0.35 * (kind / StreetKind.arterial) + 0.65 * centrality, 0), 1);
  }

  // Hubs.
  const officeHubs: Hub[] = [];
  const offAngle = nextRange(rng, 0, Math.PI * 2);
  const offDist = nextRange(rng, 280, 480);
  officeHubs.push({
    x: core.x + Math.cos(offAngle) * offDist,
    y: core.y + Math.sin(offAngle) * offDist,
    r: nextRange(rng, 170, 240),
  });
  const youngest = centres[centres.length - 1];
  if (centres.length > 1 && youngest !== undefined && nextFloat(rng) < 0.75) {
    officeHubs.push({ x: youngest.x, y: youngest.y, r: nextRange(rng, 150, 210) });
  }
  const retailHubs: Hub[] = centres.map((c, i) => ({ x: c.x, y: c.y, r: i === 0 ? 380 : 240 }));
  const industryHubs: Hub[] = [];
  const zones = 1 + (nextFloat(rng) < 0.6 ? 1 : 0);
  for (let z = 0; z < zones; z++) {
    let best = -1;
    let bestScore = -Infinity;
    for (let i = 0; i < n; i += 3) {
      const x = cx[i] ?? 0;
      const y = cy[i] ?? 0;
      const dCore = Math.hypot(x - core.x, y - core.y);
      if (dCore < 650 || industryHubs.some((h) => Math.hypot(x - h.x, y - h.y) < 900)) {
        continue;
      }
      const wd = f.waterDistance(x, y);
      const score =
        (wd < 150 ? 1.2 : 0) -
        f.slope(x, y) * 15 -
        Math.abs((dens[i] ?? 0) - 0.35) * 2 +
        (edges.kind[lots[i]?.frontEdge ?? 0] ?? 0) * 0.15 +
        nextFloat(rng) * 0.8;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best >= 0) {
      industryHubs.push({ x: cx[best] ?? 0, y: cy[best] ?? 0, r: nextRange(rng, 220, 340) });
    }
  }
  const nearPark = (x: number, y: number): number => {
    let v = 0;
    for (const p of parks) {
      v = Math.max(v, Math.exp(-((x - p.x) ** 2 + (y - p.y) ** 2) / (140 * 140)));
    }
    return v;
  };

  // Raw scores per lot.
  const k = LAND_USES.length;
  const score = new Float64Array(n * k);
  const idx = (use: LandUse): number => LAND_USES.indexOf(use);
  for (let i = 0; i < n; i++) {
    const x = cx[i] ?? 0;
    const y = cy[i] ?? 0;
    const d = dens[i] ?? 0;
    const kind = edges.kind[lots[i]?.frontEdge ?? 0] ?? 0;
    const main = kind >= StreetKind.avenue ? 1 : 0;
    const wobble = (u: number): number => fbm(noise, x / 260 + u * 17, y / 260 - u * 9, 2);
    score[i * k + idx('homes')] = 0.55 + wobble(1) * 0.2;
    score[i * k + idx('retail')] =
      gauss(retailHubs, x, y) * 0.75 + main * d * 0.55 + wobble(2) * 0.2 - 0.1;
    score[i * k + idx('office')] = gauss(officeHubs, x, y) * (0.4 + d) * 0.8 + wobble(3) * 0.15;
    score[i * k + idx('industry')] = gauss(industryHubs, x, y) * 1.3 + wobble(4) * 0.15;
    score[i * k + idx('leisure')] =
      nearPark(x, y) * 0.55 + (f.waterDistance(x, y) < 70 ? 0.4 : 0) * d + wobble(5) * 0.25 - 0.12;
    score[i * k + idx('school')] = 0;
  }

  // Neighbours in a block agree: blend each lot halfway toward its block mean.
  const sums = new Map<number, { count: number; s: Float64Array }>();
  for (let i = 0; i < n; i++) {
    const b = lots[i]?.block ?? 0;
    let entry = sums.get(b);
    if (entry === undefined) {
      entry = { count: 0, s: new Float64Array(k) };
      sums.set(b, entry);
    }
    entry.count++;
    for (let u = 0; u < k; u++) {
      entry.s[u] = (entry.s[u] ?? 0) + (score[i * k + u] ?? 0);
    }
  }
  for (let i = 0; i < n; i++) {
    const entry = sums.get(lots[i]?.block ?? 0);
    if (entry === undefined) {
      continue;
    }
    for (let u = 0; u < k; u++) {
      score[i * k + u] = 0.5 * (score[i * k + u] ?? 0) + (0.5 * (entry.s[u] ?? 0)) / entry.count;
    }
  }

  // Schools: spaced out across the homes, on roomy lots.
  const schools = new Set<number>();
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (p, q) => (area[q] ?? 0) - (area[p] ?? 0) || p - q,
  );
  const placed: { x: number; y: number }[] = [];
  for (const i of order) {
    const d = dens[i] ?? 0;
    if ((area[i] ?? 0) < 500 || d < 0.2) {
      continue;
    }
    if (argmax(score, i, k) !== idx('homes')) {
      continue;
    }
    const x = cx[i] ?? 0;
    const y = cy[i] ?? 0;
    if (placed.some((p) => Math.hypot(p.x - x, p.y - y) < SCHOOL_SPACING)) {
      continue;
    }
    placed.push({ x, y });
    schools.add(i);
  }

  const uses = Object.fromEntries(LAND_USES.map((u) => [u, new Float32Array(n)])) as Record<
    LandUse,
    Float32Array
  >;
  for (let i = 0; i < n; i++) {
    const d = dens[i] ?? 0;
    const floors = 1 + Math.round(d ** 1.4 * 7);
    const floorArea = (area[i] ?? 0) * (0.45 + 0.35 * d) * floors;
    if (schools.has(i)) {
      uses.school[i] = floorArea / FLOOR_PER_UNIT.school;
      continue;
    }
    // Sharpen: the top use takes most of the floor area, others share the rest.
    let total = 0;
    const w = new Float64Array(k);
    for (let u = 0; u < k; u++) {
      const v = Math.max(score[i * k + u] ?? 0, 0) ** 3;
      w[u] = v;
      total += v;
    }
    if (total === 0) {
      w[idx('homes')] = 1;
      total = 1;
    }
    LAND_USES.forEach((use, u) => {
      uses[use][i] = (floorArea * ((w[u] ?? 0) / total)) / FLOOR_PER_UNIT[use];
    });
  }
  return { density: dens, accessibility: access, uses };
}

function argmax(score: Float64Array, i: number, k: number): number {
  let best = 0;
  for (let u = 1; u < k; u++) {
    if ((score[i * k + u] ?? 0) > (score[i * k + best] ?? 0)) {
      best = u;
    }
  }
  return best;
}
