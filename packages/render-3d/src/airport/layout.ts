import type { Vec2 } from '@neon-transit/assets';
import { polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import { BlockKind, polygonRange } from '@neon-transit/core';
import { AIRLINER_LENGTH, AIRLINER_SPAN } from '@neon-transit/assets';

/**
 * Where the airfield's runway, apron and parked aircraft go: found from the
 * airport block and its lots alone, so it is the same in every thread. Works
 * in the runway's frame: `a` runs along the runway, `b` across it toward the
 * terminal, origin at the block's middle.
 */
export interface Airfield {
  readonly block: number;
  /** Which way `across` points relative to the plain perpendicular: 1, or -1 if the terminal lies the other way. */
  readonly side: 1 | -1;
  readonly origin: Vec2;
  /** World direction of `a`, and of `b` (unit). */
  readonly along: Vec2;
  readonly across: Vec2;
  /** The runway's strip: `a` from `a0` to `a1`, centred on `b`. */
  readonly runway: { a0: number; a1: number; b: number; width: number };
  /** The apron beside the terminal, and a taxiway joining it to the runway; none when there is no room. */
  readonly apron?: { a0: number; a1: number; b0: number; b1: number };
  /** Paving from the apron's far edge on to the terminal lot's edge, which runs at `slope` from `b1` at `a0`. */
  readonly forecourt?: { a0: number; a1: number; b0: number; b1: number; slope: number };
  readonly taxiway?: { a: number; b0: number; b1: number; width: number };
  /** A taxiway beside the runway with connectors to it, when the field is wide enough. */
  readonly parallel?: { a0: number; a1: number; b: number; width: number };
  readonly connectors?: readonly { a: number; b0: number; b1: number; width: number }[];
  /** How far along the runway's line the block reaches, `a` from `lo` to `hi`: room for approach lights. */
  readonly reach: { lo: number; hi: number };
  /** Parked aircraft's centres; they face +b. */
  readonly aircraft: readonly { a: number; b: number }[];
}

/** Raster cell, metres. */
const CELL = 4;
/** Kept clear of lots, and of the block's edge, metres. */
const LOT_MARGIN = 8;
const EDGE_MARGIN = 14;
/** Clear ground left past each end of the runway, metres. */
const END_CLEAR = 20;
const WIDTHS = [30, 24, 20] as const;
/** Apron cleared from the runway edge, metres (taxiing room). */
const RUNWAY_GAP = 14;
const TAXIWAY_WIDTH = 14;
const SLOT = AIRLINER_SPAN + 8;

/** The block's ring, counter-clockwise. */
function ringOf(polygons: City['blocks']['polygons'], i: number): Vec2[] {
  const [begin, end] = polygonRange(polygons, i);
  const ring: Vec2[] = [];
  for (let k = begin; k < end; k++) {
    ring.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
  }
  return [...polygon.ccw(ring)];
}

function distToRing(ring: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return best;
}

/** The airport's layout, or undefined if the city has no airport or no room for a runway. */
export function airfield(city: City): Airfield | undefined {
  const block = city.blocks.kind.findIndex((k) => k === BlockKind.airport);
  if (block < 0) {
    return undefined;
  }
  const ring = ringOf(city.blocks.polygons, block);
  // The runway runs along the block's long axis: the main axis of its outline (its edges are short pieces, so no one edge says).
  const [cx, cy] = polygon.centroid(ring);
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const w = Math.hypot(bx - ax, by - ay);
    const dx = (ax + bx) / 2 - cx;
    const dy = (ay + by) / 2 - cy;
    sxx += w * dx * dx;
    syy += w * dy * dy;
    sxy += w * dx * dy;
  }
  const angle = Math.atan2(2 * sxy, sxx - syy) / 2;
  let longest = 0;
  for (const [x, y] of ring) {
    longest = Math.max(
      longest,
      Math.abs((x - cx) * Math.cos(angle) + (y - cy) * Math.sin(angle)) * 2,
    );
  }
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);

  // The lots of the block, and the terminal among them.
  const lots: Vec2[][] = [];
  let terminal: Vec2 | undefined;
  let terminalLot: Vec2[] | undefined;
  const { polygons } = city.lots;
  for (let l = 0; l < city.lots.block.length; l++) {
    if (city.lots.block[l] !== block) {
      continue;
    }
    const [begin, end] = polygonRange(polygons, l);
    const lot: Vec2[] = [];
    for (let k = begin; k < end; k++) {
      lot.push([polygons.x[k] ?? 0, polygons.y[k] ?? 0]);
    }
    lots.push(lot);
    if ((city.lots.uses.retail[l] ?? 0) > 0) {
      terminal = polygon.centroid(lot);
      terminalLot = lot;
    }
  }

  // Free cells of the field in the runway's frame.
  const hl = Math.ceil(longest / 2 / CELL) + 2;
  const hw = Math.ceil(400 / 2 / CELL);
  const cols = hl * 2;
  const rows = hw * 2;
  const free = new Uint8Array(cols * rows);
  const world = (a: number, b: number): Vec2 => [cx + ux * a - uy * b, cy + uy * a + ux * b];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const [x, y] = world((i - hl + 0.5) * CELL, (j - hw + 0.5) * CELL);
      let ok = polygon.contains(ring, x, y) && distToRing(ring, x, y) > EDGE_MARGIN;
      for (let k = 0; ok && k < lots.length; k++) {
        const lot = lots[k] ?? [];
        ok = !polygon.contains(lot, x, y) && distToRing(lot, x, y) > LOT_MARGIN;
      }
      free[j * cols + i] = ok ? 1 : 0;
    }
  }

  // Which way the terminal lies across the runway: +b.
  let side = 1;
  if (terminal !== undefined) {
    side = (terminal[0] - cx) * -uy + (terminal[1] - cy) * ux >= 0 ? 1 : -1;
  }
  const flip = side < 0;
  const at = (i: number, j: number): number => free[(flip ? rows - 1 - j : j) * cols + i] ?? 0;

  for (const width of WIDTHS) {
    const half = Math.ceil(width / 2 / CELL);
    let best: { len: number; i0: number; j: number } | undefined;
    for (let j = half; j < rows - half; j++) {
      let run = 0;
      for (let i = 0; i <= cols; i++) {
        let ok = i < cols;
        for (let r = -half; ok && r <= half; r++) {
          ok = at(i, j + r) === 1;
        }
        if (ok) {
          run++;
          continue;
        }
        // Among about equally long strips, take the one furthest from the terminal (lowest j).
        const len = run * CELL;
        if (len > 0 && (best === undefined || len > best.len + 40)) {
          best = { len, i0: i - run, j };
        }
        run = 0;
      }
    }
    if (best === undefined || (best.len < 250 && width !== 20)) {
      continue;
    }
    const a0 = (best.i0 - hl) * CELL + END_CLEAR;
    const a1 = (best.i0 + best.len / CELL - hl) * CELL - END_CLEAR;
    if (a1 - a0 < 150) {
      continue;
    }
    const b = (best.j + 0.5 - hw) * CELL;
    const runway = { a0, a1, b, width };
    const across: Vec2 = [-uy * side, ux * side];
    const origin: Vec2 = [cx, cy];
    // Approach lights run out over the lots to the block's edge, so find where that is.
    const inside = (a: number): boolean => {
      const [x, y] = world(a, runway.b);
      return polygon.contains(ring, x, y) && distToRing(ring, x, y) > 12;
    };
    let hi = a1;
    while (inside(hi + 3)) {
      hi += 3;
    }
    let lo = a0;
    while (inside(lo - 3)) {
      lo -= 3;
    }
    return {
      block,
      reach: { lo, hi },
      origin,
      along: [ux, uy],
      across,
      runway,
      side: side > 0 ? 1 : -1,
      ...apronFor(at, runway, hl, hw, terminal, origin, [ux, uy], (a, bb) => {
        const [x, y] = toWorld({ origin, along: [ux, uy], across }, a, bb);
        return terminalLot !== undefined && polygon.contains(terminalLot, x, y);
      }),
    };
  }
  return undefined;
}

/** The apron between the runway and the terminal, if the free ground is deep and long enough. */
function apronFor(
  at: (i: number, j: number) => number,
  runway: Airfield['runway'],
  hl: number,
  hw: number,
  terminal: Vec2 | undefined,
  origin: Vec2,
  along: Vec2,
  inLot: (a: number, b: number) => boolean,
): Pick<Airfield, 'apron' | 'taxiway' | 'aircraft' | 'forecourt' | 'parallel' | 'connectors'> {
  const none = { aircraft: [] };
  if (terminal === undefined) {
    return none;
  }
  // Where the terminal is along the runway, clamped inside it.
  const ta = (terminal[0] - origin[0]) * along[0] + (terminal[1] - origin[1]) * along[1];
  const cell = (a: number, b: number): number =>
    at(Math.floor(a / CELL) + hl, Math.floor(b / CELL) + hw);
  const edge = runway.b + runway.width / 2;
  // Is the strip beside the runway, where a parallel taxiway would go, free at `a`?
  const clear = (a: number): boolean => {
    for (let b = edge + 2; b <= edge + PARALLEL_DEPTH - 2; b += CELL) {
      if (cell(a, b) !== 1) {
        return false;
      }
    }
    return true;
  };
  // A parallel taxiway is worth it only if two or more aircraft still fit on the apron.
  const wide = apronAt(runway, edge + PARALLEL_DEPTH, clear, cell, ta, inLot);
  if (wide !== undefined && wide.aircraft.length >= 2) {
    return wide;
  }
  return apronAt(runway, edge + RUNWAY_GAP, undefined, cell, ta, inLot) ?? wide ?? none;
}

/** Metres from the runway edge to the apron when a parallel taxiway lies between. */
const PARALLEL_DEPTH = 20;
/** Width of the parallel taxiway, its connectors and the apron stub off it. */
const NARROW = 10;

function apronAt(
  runway: Airfield['runway'],
  b0: number,
  clear: ((a: number) => boolean) | undefined,
  cell: (a: number, b: number) => number,
  ta0: number,
  inLot: (a: number, b: number) => boolean,
):
  | Pick<Airfield, 'apron' | 'taxiway' | 'aircraft' | 'forecourt' | 'parallel' | 'connectors'>
  | undefined {
  const edge = runway.b + runway.width / 2;
  let ta = ta0;
  // Depth: free ground ahead of the runway, along the terminal's stretch.
  const span = (a: number): number => {
    let b = b0;
    while (b < 200 && cell(a, b) === 1) {
      b += CELL;
    }
    return b - CELL;
  };
  /** Where the terminal lot's edge crosses the line at `a`, found up from the free ground's end. */
  const lotEdge = (a: number): number | undefined => {
    for (let e = span(a) - CELL; e <= span(a) + LOT_MARGIN + 3 * CELL; e += 0.25) {
      if (inLot(a, e)) {
        return e - 0.3;
      }
    }
    return undefined;
  };
  // Where the terminal lot's edge lies along the runway; the stands centre on it.
  const lotHits: [number, number][] = [];
  for (let a = runway.a0; a <= runway.a1; a += CELL) {
    const hit = lotEdge(a);
    if (hit !== undefined) {
      lotHits.push([a, hit]);
    }
  }
  if (lotHits.length >= 3) {
    ta = ((lotHits[0]?.[0] ?? ta) + (lotHits[lotHits.length - 1]?.[0] ?? ta)) / 2;
  }
  for (const n of [3, 2, 1]) {
    const width = n * SLOT + TAXIWAY_WIDTH + 10;
    let a0 = Math.max(runway.a0 + 6, Math.min(ta - width / 2, runway.a1 - 6 - width));
    a0 = Math.round(a0 / CELL) * CELL;
    const a1 = a0 + width;
    if (a1 > runway.a1 - 6) {
      continue;
    }
    let b1 = Infinity;
    for (let a = a0; a <= a1; a += CELL) {
      b1 = Math.min(b1, span(a));
    }
    if (b1 - b0 < AIRLINER_LENGTH + 5) {
      continue;
    }
    const apron = { a0, a1, b0, b1 };
    // Past the apron's edge, over the stretch where the terminal lot lies: a forecourt up to the
    // lot's edge, which is a little askew of the runway, so a line through the crossings.
    let forecourt: Airfield['forecourt'];
    const hits = lotHits.filter(([a]) => a >= a0 && a <= a1);
    if (hits.length >= 3) {
      const n = hits.length;
      const ma = hits.reduce((t, [a]) => t + a, 0) / n;
      const mb = hits.reduce((t, [, h]) => t + h, 0) / n;
      let num = 0;
      let den = 0;
      for (const [a, h] of hits) {
        num += (a - ma) * (h - mb);
        den += (a - ma) ** 2;
      }
      const slope = num / (den || 1);
      const fa0 = hits[0]?.[0] ?? a0;
      const fa1 = hits[n - 1]?.[0] ?? a1;
      // Pulled back until clear of the lot at every crossing.
      const base = Math.min(...hits.map(([a, h]) => h - slope * (a - fa0)));
      if (Math.min(base, base + slope * (fa1 - fa0)) > b1 + 1) {
        forecourt = { a0: fa0, a1: fa1, b0: b1, b1: base, slope };
      }
    }
    const aircraft = [];
    for (let k = 0; k < n; k++) {
      const a = a0 + 5 + SLOT * (k + 0.5);
      const f = forecourt;
      const edgeAt =
        f !== undefined && a - 14 >= f.a0 && a + 14 <= f.a1 ? f.b1 + f.slope * (a - f.a0) : b1;
      aircraft.push({ a, b: edgeAt - 3 - AIRLINER_LENGTH / 2 });
    }
    const taxiway = {
      a: a1 - TAXIWAY_WIDTH / 2 - 2,
      b0: clear === undefined ? edge : edge + 10,
      b1: b0 + 2,
      width: clear === undefined ? TAXIWAY_WIDTH : NARROW,
    };
    if (clear === undefined) {
      return { apron, taxiway, aircraft, ...(forecourt && { forecourt }) };
    }
    // A parallel taxiway needs the strip free under the whole apron; it runs as far as it stays free.
    let p0 = a0;
    let p1 = a1;
    for (let a = a0; a <= a1; a += CELL) {
      if (!clear(a)) {
        return undefined;
      }
    }
    while (p0 - CELL >= runway.a0 + 10 && clear(p0 - CELL)) {
      p0 -= CELL;
    }
    while (p1 + CELL <= runway.a1 - 10 && clear(p1 + CELL)) {
      p1 += CELL;
    }
    if (p1 - p0 < 100) {
      return undefined;
    }
    return {
      apron,
      taxiway,
      aircraft,
      ...(forecourt && { forecourt }),
      parallel: { a0: p0, a1: p1, b: edge + 10, width: NARROW },
      connectors: [p0 + 30, p1 - 30].map((a) => ({
        a,
        b0: edge,
        b1: edge + 10,
        width: NARROW,
      })),
    };
  }
  return undefined;
}

/** World point of runway-frame (a, b). */
export function toWorld(
  field: Pick<Airfield, 'origin' | 'along' | 'across'>,
  a: number,
  b: number,
): Vec2 {
  return [
    field.origin[0] + field.along[0] * a + field.across[0] * b,
    field.origin[1] + field.along[1] * a + field.across[1] * b,
  ];
}
