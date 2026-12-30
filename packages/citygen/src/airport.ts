import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { nextRange, SEA_LEVEL, StreetKind } from '@neon-transit/core';
import type { Centre } from './centres.ts';
import type { Fields } from './fields.ts';
import type { Ring } from './geometry.ts';
import type { Graph } from './graph.ts';
import { drawRoad, through } from './insert.ts';
import type { Noise2 } from './noise.ts';
import { Router } from './roads.ts';

/**
 * One airport per city: a flat, dry rectangle out past the later centres,
 * levelled, ringed by a perimeter road and tied to the network by an access
 * arterial. Streets never grow inside it; its block holds a ring of terminal
 * and hangar lots around the open runway field.
 */

export interface AirportSite {
  readonly x: number;
  readonly y: number;
  /** Runway direction, radians. */
  readonly angle: number;
  readonly length: number;
  readonly width: number;
  /** Corners, counter-clockwise. */
  readonly ring: Ring;
}

/**
 * shortcut: a regional airfield squeezed onto a 3 km map; a real runway
 * alone is longer than this whole site.
 */
const SIZES: readonly (readonly [number, number])[] = [
  [1100, 300],
  [900, 260],
  [700, 230],
  [600, 200],
];
/** Ground levelled to the site height this far around the perimeter. */
const BLEND = 90;
const MARGIN = 50;

function corners(x: number, y: number, angle: number, length: number, width: number): Ring {
  const ux = PortableMath.cos(angle);
  const uy = PortableMath.sin(angle);
  const hl = length / 2;
  const hw = width / 2;
  const ring: number[] = [];
  for (const [s, t] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const) {
    ring.push(x + ux * hl * s - uy * hw * t, y + uy * hl * s + ux * hw * t);
  }
  return ring;
}

/** Signed distance outside the site's rectangle (negative inside). */
export function siteDistance(site: AirportSite, x: number, y: number): number {
  const ux = PortableMath.cos(site.angle);
  const uy = PortableMath.sin(site.angle);
  const dx = x - site.x;
  const dy = y - site.y;
  const a = Math.abs(dx * ux + dy * uy) - site.length / 2;
  const b = Math.abs(-dx * uy + dy * ux) - site.width / 2;
  return a > 0 || b > 0 ? Math.hypot(Math.max(a, 0), Math.max(b, 0)) : Math.max(a, b);
}

/** The flattest dry site well away from every centre, or undefined. */
export function findAirportSite(
  rng: RngState,
  f: Fields,
  centres: readonly Centre[],
): AirportSite | undefined {
  const core = centres[0];
  if (core === undefined) {
    return undefined;
  }
  const onCoreLand = landFrom(f, core.x, core.y);
  for (const [length, width] of SIZES) {
    let best: AirportSite | undefined;
    let bestScore = -Infinity;
    for (let tries = 0; tries < 500; tries++) {
      const x = nextRange(rng, 0, f.size);
      const y = nextRange(rng, 0, f.size);
      const angle = nextRange(rng, 0, Math.PI);
      const ring = corners(x, y, angle, length, width);
      if (ring.some((v) => v < MARGIN || v > f.size - MARGIN)) {
        continue;
      }
      if (!onCoreLand(x, y)) {
        continue;
      }
      const site: AirportSite = { x, y, angle, length, width, ring };
      if (centres.some((c, i) => siteDistance(site, c.x, c.y) < (i === 0 ? 600 : 100))) {
        continue;
      }
      // Sample the site and its blend band: dry, and as level as possible.
      let lo = Infinity;
      let hi = -Infinity;
      let wet = false;
      const ux = PortableMath.cos(angle);
      const uy = PortableMath.sin(angle);
      const hl = length / 2 + BLEND;
      const hw = width / 2 + BLEND;
      for (let s = -hl; s <= hl && !wet; s += 40) {
        for (let t = -hw; t <= hw; t += 40) {
          const px = x + ux * s - uy * t;
          const py = y + uy * s + ux * t;
          if (f.water(px, py)) {
            wet = true;
            break;
          }
          const h = f.height(px, py);
          lo = Math.min(lo, h);
          hi = Math.max(hi, h);
        }
      }
      if (wet) {
        continue;
      }
      const dCore = Math.hypot(x - core.x, y - core.y);
      const score = -(hi - lo) - Math.abs(dCore - 1250) / 40;
      if (score > bestScore) {
        bestScore = score;
        best = site;
      }
    }
    if (best !== undefined) {
      return best;
    }
  }
  return undefined;
}

/** True where land joins (x0, y0) without crossing water, on a 30 m grid. */
function landFrom(f: Fields, x0: number, y0: number): (x: number, y: number) => boolean {
  const cell = 30;
  const n = Math.floor(f.size / cell) + 1;
  const seen = new Uint8Array(n * n);
  const at = (v: number): number => Math.min(Math.max(Math.round(v / cell), 0), n - 1);
  const start = at(y0) * n + at(x0);
  const queue = [start];
  seen[start] = 1;
  // for-of also visits cells pushed while it runs: a breadth-first fill.
  for (const k of queue) {
    const i = k % n;
    const j = Math.floor(k / n);
    for (const [di, dj] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const ni = i + di;
      const nj = j + dj;
      const nk = nj * n + ni;
      if (
        ni >= 0 &&
        nj >= 0 &&
        ni < n &&
        nj < n &&
        seen[nk] === 0 &&
        !f.water(ni * cell, nj * cell)
      ) {
        seen[nk] = 1;
        queue.push(nk);
      }
    }
  }
  return (x, y) => seen[at(y) * n + at(x)] === 1;
}

/** Levels the ground under the site (in place), blending out at the edges. */
export function levelSite(
  heights: Float32Array,
  samples: number,
  size: number,
  site: AirportSite,
  f: Fields,
): void {
  const level = Math.max(f.height(site.x, site.y), SEA_LEVEL + 2);
  const step = size / (samples - 1);
  for (let j = 0; j < samples; j++) {
    for (let i = 0; i < samples; i++) {
      const d = siteDistance(site, i * step, j * step);
      if (d >= BLEND) {
        continue;
      }
      const k = j * samples + i;
      const h = heights[k] ?? 0;
      const t = d <= 0 ? 1 : 1 - (d / BLEND) ** 2 * (3 - 2 * (d / BLEND));
      heights[k] = Math.max(h + (level - h) * t, Math.min(h, SEA_LEVEL + 0.5));
    }
  }
}

/**
 * The perimeter road round the site. Laid before the major roads so they
 * meet it with proper junctions. Returns the perimeter nodes.
 */
export function layAirportLoop(g: Graph, site: AirportSite): number[] {
  const loop: number[] = [];
  const spacing = 70;
  for (let c = 0; c < 4; c++) {
    const ax = site.ring[c * 2] ?? 0;
    const ay = site.ring[c * 2 + 1] ?? 0;
    const bx = site.ring[((c + 1) % 4) * 2] ?? 0;
    const by = site.ring[((c + 1) % 4) * 2 + 1] ?? 0;
    const steps = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / spacing));
    for (let s = 0; s < steps; s++) {
      loop.push(g.addNode(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps));
    }
  }
  loop.forEach((v, i) => {
    g.addEdge(v, loop[(i + 1) % loop.length] ?? v, StreetKind.avenue);
  });
  return loop;
}

/** An access arterial from the perimeter's side facing the core to the nearest major street. */
export function layAirportAccess(
  g: Graph,
  f: Fields,
  noise: Noise2,
  loop: readonly number[],
  core: Centre,
): void {
  // Access: from the perimeter node nearest the core (not a corner), out
  // square to the fence for a stub, then routed to the nearest major street.
  let mx = 0;
  let my = 0;
  for (const v of loop) {
    mx += (g.x[v] ?? 0) / loop.length;
    my += (g.y[v] ?? 0) / loop.length;
  }
  let gate = -1;
  let gateD = Infinity;
  let outX = 0;
  let outY = 0;
  loop.forEach((v, i) => {
    const p = loop[(i + loop.length - 1) % loop.length] ?? v;
    const q = loop[(i + 1) % loop.length] ?? v;
    const tx = (g.x[q] ?? 0) - (g.x[p] ?? 0);
    const ty = (g.y[q] ?? 0) - (g.y[p] ?? 0);
    const vx = g.x[v] ?? 0;
    const vy = g.y[v] ?? 0;
    const straight =
      Math.abs(tx * (vy - (g.y[p] ?? 0)) - ty * (vx - (g.x[p] ?? 0))) < 1e-6 * (tx * tx + ty * ty);
    const d = Math.hypot(vx - core.x, vy - core.y);
    if (straight && d < gateD) {
      gateD = d;
      gate = v;
      const len = Math.hypot(tx, ty) || 1;
      // The normal that points away from the site's middle.
      const flip = -ty * (vx - mx) + tx * (vy - my) < 0 ? -1 : 1;
      outX = (-ty / len) * flip;
      outY = (tx / len) * flip;
    }
  });
  if (gate < 0) {
    return;
  }
  const fence = gate;
  const sx = (g.x[fence] ?? 0) + outX * STUB;
  const sy = (g.y[fence] ?? 0) + outY * STUB;
  if (f.water(sx, sy)) {
    return;
  }
  // Through, not a bare edge: a major road may pass this close to the fence.
  gate = through(g, f, fence, sx, sy, StreetKind.sixLane);
  const onLoop = new Set(loop);
  // Only streets joined to the core count: a radial stub across the water
  // may be cut off and dropped later.
  let coreNode = -1;
  let coreD = Infinity;
  for (let v = 0; v < g.nodeCount; v++) {
    const d = Math.hypot((g.x[v] ?? 0) - core.x, (g.y[v] ?? 0) - core.y);
    if (g.degree(v) > 0 && !onLoop.has(v) && d < coreD) {
      coreD = d;
      coreNode = v;
    }
  }
  const main = reachable(g, coreNode);
  const candidates: { v: number; d: number }[] = [];
  const seen = new Set<number>();
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] !== true || (g.kind[e] ?? 0) < StreetKind.avenue) {
      continue;
    }
    for (const v of [g.a[e] ?? 0, g.b[e] ?? 0]) {
      if (onLoop.has(v) || seen.has(v) || !main.has(v)) {
        continue;
      }
      seen.add(v);
      const d = Math.hypot((g.x[v] ?? 0) - (g.x[gate] ?? 0), (g.y[v] ?? 0) - (g.y[gate] ?? 0));
      candidates.push({ v, d });
    }
  }
  candidates.sort((p, q) => p.d - q.d || p.v - q.v);
  const router = new Router(f, noise);
  // The nearest major street the router reaches without too long a crossing.
  for (const { v: target } of candidates.slice(0, 8)) {
    const line = router.route(g.x[gate] ?? 0, g.y[gate] ?? 0, g.x[target] ?? 0, g.y[target] ?? 0, {
      waterCost: 60,
      maxGrade: 0.08,
      repel: 1,
    });
    if (line === undefined || longestWet(f, line) > MAX_BRIDGE) {
      continue;
    }
    const nodes = drawRoad(g, f, line, {
      kind: StreetKind.sixLane,
      maxBridge: MAX_BRIDGE,
      spacing: 50,
    });
    const first = nodes.find((v) => v >= 0);
    if (first !== undefined && first !== gate) {
      through(g, f, first, g.x[gate] ?? 0, g.y[gate] ?? 0, StreetKind.sixLane);
    }
    const last = [...nodes].reverse().find((v) => v >= 0);
    if (last !== undefined && last !== target) {
      through(g, f, last, g.x[target] ?? 0, g.y[target] ?? 0, StreetKind.sixLane);
    }
    // A road can stop short (a crossing it can't junction with); then try
    // the next street. Stubs left behind are cleared with the other strays.
    if (connected(g, gate, target)) {
      return;
    }
  }
}

/** True when a path of streets joins a to b. */
function connected(g: Graph, a: number, b: number): boolean {
  return reachable(g, a).has(b);
}

/** Every node a path of streets reaches from `start`. */
function reachable(g: Graph, start: number): Set<number> {
  const seen = new Set<number>();
  if (start < 0) {
    return seen;
  }
  seen.add(start);
  const stack = [start];
  while (stack.length > 0) {
    const n = stack.pop() ?? 0;
    for (const e of g.adj[n] ?? []) {
      const o = g.other(e, n);
      if (!seen.has(o)) {
        seen.add(o);
        stack.push(o);
      }
    }
  }
  return seen;
}

const MAX_BRIDGE = 300;
/** Straight run of the access road out from the fence, metres. */
const STUB = 40;

/** Longest stretch of a polyline over water, metres (sampled every 5 m). */
function longestWet(f: Fields, line: readonly number[]): number {
  let longest = 0;
  let run = 0;
  for (let k = 0; k + 3 < line.length; k += 2) {
    const ax = line[k] ?? 0;
    const ay = line[k + 1] ?? 0;
    const bx = line[k + 2] ?? 0;
    const by = line[k + 3] ?? 0;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 5));
    for (let i = 0; i < n; i++) {
      run = f.water(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n) ? run + 5 : 0;
      longest = Math.max(longest, run);
    }
  }
  return longest;
}
