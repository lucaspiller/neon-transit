import { PortableMath } from '@neon-transit/roadlab/portable-math.ts';
import type { RngState } from '@neon-transit/core';
import { CentreStyle, nextFloat, nextRange, StreetFlag, StreetKind } from '@neon-transit/core';
import type { Centre } from './centres.ts';
import type { Fields } from './fields.ts';
import { MAX_BUILD_SLOPE } from './fields.ts';
import type { Graph } from './graph.ts';
import { full, growStep } from './insert.ts';
import { MinHeap } from './terrain.ts';

/**
 * Minor streets grow out from the major roads one segment at a time. Each
 * growing tip carries on roughly straight, sometimes branches, and stops
 * when it joins another street, reaches thin density or meets water. The
 * local style comes from the nearest centre: winding lanes in the old core,
 * straighter long blocks in the later quarters, contour-following terraces
 * with stairs on hills.
 */

interface Tip {
  node: number;
  /** Heading in radians. */
  dir: number;
  kind: number;
  depth: number;
  /** Started by refill: carries on wherever density is above STOP, at the narrowest gap. */
  fill?: true;
}

interface Style {
  /** Segment length range in metres. */
  readonly step: readonly [number, number];
  /** Random turn per segment, radians. */
  readonly wander: number;
  /** Chance per segment to branch to each side. */
  readonly branch: number;
  /** Grid heading the street snaps toward, if any. */
  readonly grid: number | undefined;
}

const MIN_ANGLE = (32 * Math.PI) / 180;
/** Streets never come closer than this to a street they don't meet. */
const MIN_GAP = 16;
const MARGIN = 4;
/** Extra gap between streets where density is thinnest, metres. */
const OUTER_GAP = 30;
/** Density below which growth stops (plus a random 0 to 0.1). */
const STOP = 0.06;
/** Rounds of restarting growth towards land left far from any street. */
const REFILL_ROUNDS = 3;
/** Grid step of the search for such land, metres. */
const REFILL_STEP = 50;
/** Land this far from every street counts as left out, metres. */
const REFILL_GAP = 120;
/** How far away the street a new one starts from may be, metres. */
const REFILL_REACH = 400;

/** How far the old town's winding streets reach from its centre, metres. */
const OLD_TOWN_REACH = 560;

/**
 * The centre whose streets a point takes, by distance, the old core reaching 1.4 times as far
 * as the rest; and the distance to it.
 */
function nearestCentre(centres: readonly Centre[], x: number, y: number): [number, number] {
  let best = 0;
  let bestD = Infinity;
  centres.forEach((c, i) => {
    const d = Math.hypot(x - c.x, y - c.y) / (i === 0 ? 1.4 : 1);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return [best, bestD];
}

/** True where the streets grow as an old town's: winding and short, on narrow pavements. */
export function inOldTown(centres: readonly Centre[], x: number, y: number): boolean {
  const [best, d] = nearestCentre(centres, x, y);
  return centres[best]?.style === CentreStyle.medieval && d < OLD_TOWN_REACH;
}

/**
 * Old-town streets keep the old, narrower pavement (StreetFlag.oldPavement): every street whose
 * middle is in the old town. Where a street runs on out of it round a bend, fitting carries the
 * flag on along it (see fitRoadLab).
 */
export function markOldPavements(g: Graph, centres: readonly Centre[]): void {
  for (let e = 0; e < g.edgeCount; e++) {
    const a = g.a[e] ?? 0;
    const b = g.b[e] ?? 0;
    const x = ((g.x[a] ?? 0) + (g.x[b] ?? 0)) / 2;
    const y = ((g.y[a] ?? 0) + (g.y[b] ?? 0)) / 2;
    if (g.alive[e] === true && inOldTown(centres, x, y)) {
      g.flags[e] = (g.flags[e] ?? 0) | StreetFlag.oldPavement;
    }
  }
}

export function growStreets(
  rng: RngState,
  g: Graph,
  f: Fields,
  centres: readonly Centre[],
  density: (x: number, y: number) => number,
): void {
  const grids = centres.map(() => nextRange(rng, 0, Math.PI / 2));
  const styleAt = (x: number, y: number): Style => {
    const [best, bestD] = nearestCentre(centres, x, y);
    const c = centres[best];
    const dens = density(x, y);
    if (c?.style === CentreStyle.medieval && bestD < OLD_TOWN_REACH) {
      return { step: [26, 48], wander: 0.32, branch: 0.4, grid: undefined };
    }
    if (c?.style === CentreStyle.quarter) {
      const near = Math.max(0, 1 - bestD / 900);
      return {
        step: [55 - near * 10, 95 - dens * 25],
        wander: 0.06,
        branch: 0.45,
        grid: near > 0.15 ? grids[best] : undefined,
      };
    }
    return { step: [45 - dens * 12, 85 - dens * 25], wander: 0.16, branch: 0.35, grid: undefined };
  };

  const heap = new MinHeap();
  const tips: Tip[] = [];
  const push = (tip: Tip, delay: number): void => {
    tips.push(tip);
    heap.push(tips.length - 1, tip.depth + delay);
  };

  // Branches off every major road, both sides, spaced by local style.
  const majorEdges: number[] = [];
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.alive[e] === true && !((g.flags[e] ?? 0) & StreetFlag.bridge)) {
      majorEdges.push(e);
    }
  }
  for (const e of majorEdges) {
    if (g.alive[e] !== true) {
      continue;
    }
    const a = g.a[e] ?? 0;
    const b = g.b[e] ?? 0;
    const heading = PortableMath.atan2(
      (g.y[b] ?? 0) - (g.y[a] ?? 0),
      (g.x[b] ?? 0) - (g.x[a] ?? 0),
    );
    for (const n of [a, b]) {
      for (const side of [1, -1]) {
        if (nextFloat(rng) < 0.55) {
          push(
            {
              node: n,
              dir: heading + (side * Math.PI) / 2 + nextRange(rng, -0.15, 0.15),
              kind: StreetKind.street,
              depth: 0,
            },
            nextFloat(rng) * 2,
          );
        }
      }
    }
  }

  let budget = 40000;
  for (let round = 0; round <= REFILL_ROUNDS; round++) {
    if (round > 0 && !refill(g, f, density, push)) {
      break;
    }
    while (heap.size > 0 && budget-- > 0) {
      const tip = tips[heap.pop()];
      if (tip === undefined) {
        continue;
      }
      const fx = g.x[tip.node] ?? 0;
      const fy = g.y[tip.node] ?? 0;
      const dens = density(fx, fy);
      // Thin density stops growth, softly.
      if (dens < STOP + (tip.fill === true ? 0 : nextFloat(rng) * 0.1)) {
        continue;
      }
      const style = styleAt(fx, fy);
      let dir = tip.dir + nextRange(rng, -style.wander, style.wander);
      if (style.grid !== undefined) {
        dir = snapToGrid(dir, style.grid, 0.6);
      }
      // On slopes, turn along the contour.
      const slope = f.slope(fx, fy);
      if (slope > 0.06) {
        const gr = f.gradient(fx, fy);
        const contour = PortableMath.atan2(gr.gx, -gr.gy);
        const along = closestHeading(dir, [contour, contour + Math.PI]);
        const pull = Math.min((slope - 0.06) * 8, 0.85);
        dir = blendAngle(dir, along, pull);
      }
      const len = nextRange(rng, style.step[0], style.step[1]);
      let tx = fx + PortableMath.cos(dir) * len;
      let ty = fy + PortableMath.sin(dir) * len;
      if (tx < MARGIN || ty < MARGIN || tx > g.size - MARGIN || ty > g.size - MARGIN) {
        tx = Math.min(Math.max(tx, MARGIN), g.size - MARGIN);
        ty = Math.min(Math.max(ty, MARGIN), g.size - MARGIN);
        if (Math.hypot(tx - fx, ty - fy) < 15) {
          continue;
        }
      }
      // Thin areas get wider gaps between streets: bigger blocks, room for
      // tram and metro later.
      if (
        tooClose(
          g,
          tip.node,
          fx,
          fy,
          tx,
          ty,
          MIN_GAP + (tip.fill === true ? 0 : (1 - dens) * OUTER_GAP),
        )
      ) {
        continue;
      }
      const kind = tip.depth > 6 && style.step[0] < 30 ? StreetKind.lane : tip.kind;
      const step = growStep(g, f, tip.node, tx, ty, kind, len * 0.4, MIN_ANGLE);
      if (step === undefined || step.joined) {
        continue;
      }
      const heading = PortableMath.atan2((g.y[step.node] ?? 0) - fy, (g.x[step.node] ?? 0) - fx);
      push(
        {
          node: step.node,
          dir: heading,
          kind: tip.kind,
          depth: tip.depth + 1,
          ...(tip.fill === true ? { fill: true as const } : {}),
        },
        nextFloat(rng) * 0.5,
      );
      for (const side of [1, -1]) {
        if (nextFloat(rng) < style.branch * (0.55 + 0.45 * dens)) {
          push(
            {
              node: step.node,
              dir: heading + side * (Math.PI / 2 + nextRange(rng, -0.25, 0.25)),
              kind: tip.kind,
              depth: tip.depth + 1,
            },
            0.5 + nextFloat(rng),
          );
        }
      }
    }
  }
}

/**
 * Growth runs out of tips before it reaches every corner: most die because
 * they'd run too close beside another street, and a wedge of hillside can
 * end up with no street growing towards it. Buildable land far from any
 * street gets a new street started from the nearest node, heading its way.
 * Returns whether any were started.
 */
function refill(
  g: Graph,
  f: Fields,
  density: (x: number, y: number) => number,
  push: (tip: Tip, delay: number) => void,
): boolean {
  const targets: [number, number][] = [];
  const used = new Set<number>();
  for (let y = REFILL_STEP / 2; y < g.size; y += REFILL_STEP) {
    for (let x = REFILL_STEP / 2; x < g.size; x += REFILL_STEP) {
      if (
        f.water(x, y) ||
        f.reserved(x, y) ||
        f.slope(x, y) > MAX_BUILD_SLOPE ||
        density(x, y) < STOP ||
        g.nearestEdge(x, y, REFILL_GAP) !== undefined ||
        targets.some(([tx, ty]) => Math.hypot(tx - x, ty - y) < REFILL_GAP)
      ) {
        continue;
      }
      const from = g.nearestNode(
        x,
        y,
        REFILL_REACH,
        (n) => g.degree(n) === 0 || full(g, n) || used.has(n),
      );
      if (from < 0) {
        continue;
      }
      used.add(from);
      targets.push([x, y]);
      const dir = PortableMath.atan2(y - (g.y[from] ?? 0), x - (g.x[from] ?? 0));
      push({ node: from, dir, kind: StreetKind.street, depth: 0, fill: true }, 0);
    }
  }
  return targets.length > 0;
}

/** True when the segment's middle stretch runs too close beside another street. */
function tooClose(
  g: Graph,
  from: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  gap: number,
): boolean {
  for (const t of [0.5, 0.8, 1]) {
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    const near = g.nearestEdge(x, y, gap, (e) => g.a[e] === from || g.b[e] === from);
    if (near !== undefined) {
      // Close to the end is fine when it's a T-junction (handled by snapping).
      if (t === 1) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function snapToGrid(dir: number, grid: number, strength: number): number {
  const quarter = Math.PI / 2;
  const k = Math.round((dir - grid) / quarter);
  return blendAngle(dir, grid + k * quarter, strength);
}

function closestHeading(dir: number, options: readonly number[]): number {
  let best = options[0] ?? dir;
  let bestD = Infinity;
  for (const o of options) {
    const d = Math.abs(wrap(o - dir));
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

function blendAngle(a: number, b: number, t: number): number {
  return a + wrap(b - a) * t;
}

function wrap(a: number): number {
  return PortableMath.atan2(PortableMath.sin(a), PortableMath.cos(a));
}

/**
 * Most dead ends join up: each is carried forward to the street ahead or
 * linked to a junction nearby. Short stubs that can't join are removed;
 * longer ones stay as cul-de-sacs.
 */
export function closeDeadEnds(g: Graph, f: Fields): void {
  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (let n = 0; n < g.nodeCount; n++) {
      if (g.degree(n) !== 1) {
        continue;
      }
      const e = g.adj[n]?.[0] ?? 0;
      if ((g.kind[e] ?? 0) >= StreetKind.avenue) {
        continue; // major roads end at the map edge or a bridge on purpose
      }
      const m = g.other(e, n);
      const nx = g.x[n] ?? 0;
      const ny = g.y[n] ?? 0;
      const dx = nx - (g.x[m] ?? 0);
      const dy = ny - (g.y[m] ?? 0);
      const len = Math.hypot(dx, dy) || 1;
      const kind = g.kind[e] ?? StreetKind.street;
      const reach = 80;
      const hit = g.firstCrossing(nx, ny, nx + (dx / len) * reach, ny + (dy / len) * reach, n);
      if (hit !== undefined) {
        const t = hit.t * reach + 0.5;
        const step = growStep(
          g,
          f,
          n,
          nx + (dx / len) * t,
          ny + (dy / len) * t,
          kind,
          4,
          MIN_ANGLE,
        );
        if (step !== undefined) {
          changed = true;
          continue;
        }
      }
      // A junction ahead within 60 m and 55 degrees.
      let best = -1;
      let bestScore = Infinity;
      for (let r = 20; r <= 60 && best < 0; r += 20) {
        for (let k = -2; k <= 2; k++) {
          const a = PortableMath.atan2(dy, dx) + k * 0.45;
          const c = g.nearestNode(
            nx + PortableMath.cos(a) * r,
            ny + PortableMath.sin(a) * r,
            20,
            (o) => o === n || o === m || full(g, o),
          );
          if (c < 0) {
            continue;
          }
          const cx = (g.x[c] ?? 0) - nx;
          const cy = (g.y[c] ?? 0) - ny;
          const cl = Math.hypot(cx, cy);
          const cos = (cx * dx + cy * dy) / (cl * len || 1);
          if (cos > 0.57 && cl < bestScore) {
            bestScore = cl;
            best = c;
          }
        }
      }
      if (best >= 0) {
        const step = growStep(g, f, n, g.x[best] ?? 0, g.y[best] ?? 0, kind, 2, MIN_ANGLE);
        if (step !== undefined) {
          changed = true;
          continue;
        }
      }
      if (len < 35) {
        g.removeEdge(e);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
}
