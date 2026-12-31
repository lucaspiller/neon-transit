import type { AssetBuild, Paint, Vec3, Random } from '@neon-transit/assets';
import { light, place, scale, shapes, srgb, streetLamp } from '@neon-transit/assets';
import type { Centreline, XY } from './elevated-path.ts';
import { Parts, STEEL, tree, WARM } from './elevated-models.ts';
import { figure } from './person.ts';

/**
 * Street life round the elevated line: the open squares the map keeps free
 * of buildings, paved and furnished (trees with uplights, benches, kiosks,
 * bike racks, lanterns and people), and a planted strip under and beside the
 * viaduct wherever it stands clear of the carriageways. All of it goes into
 * one Parts, so it costs a draw per material like the rest of the street.
 */

/** A square kept free of buildings, city metres: x0, y0, x1, y1. */
export type Plaza = readonly [number, number, number, number];

/** Circles already used on the ground, so nothing is put through anything else. */
export class Taken {
  private readonly circles: { x: number; y: number; r: number }[] = [];

  add(x: number, y: number, r: number): void {
    this.circles.push({ x, y, r });
  }

  /** Marks circles of radius `r` every metre or so from a to b. */
  segment(a: XY, b: XY, r: number): void {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / r));
    for (let i = 0; i <= n; i++) {
      this.add(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, r);
    }
  }

  free(x: number, y: number, r: number): boolean {
    return this.circles.every((c) => Math.hypot(c.x - x, c.y - y) >= c.r + r);
  }
}

export interface Ground {
  readonly line: Centreline;
  readonly random: Random;
  readonly taken: Taken;
  heightAt(x: number, y: number): number;
  /** Is (x, y) at least `margin` metres off every carriageway (pavements are fine)? */
  clear(x: number, y: number, margin: number): boolean;
  /** Half the width of whatever deck is over metres `s` along the line. */
  deckHalf(s: number): number;
  /** A warm pool of light on the ground. */
  pool(x: number, y: number, z: number, r: number, color: readonly [number, number, number]): void;
}

const SLAB = 0.1;
const SLAB_PAINT: Paint = { color: scale(srgb(0x24252a), 0.7) };
const JOINT_PAINT: Paint = { color: scale(srgb(0x141518), 0.7) };
const EDGE_PAINT: Paint = { color: scale(srgb(0x3c3d42), 0.7) };
const WOOD: Paint = { color: scale(srgb(0x6a4a30), 0.7) };
const KIOSKS = [0x24403a, 0x3a2a24, 0x23304a];
const AWNINGS = [0x8a2a2a, 0x1f5a5a, 0x7a5a1a];
/** How high the deck's underside is above the street, less a margin for crowns. */
const UNDER_DECK_TREE = 4.4;

/** Is (x, y) under a deck, with `margin` metres to spare? */
function underDeck(ground: Ground, x: number, y: number, margin: number): boolean {
  const s = ground.line.nearest(x, y);
  const p = ground.line.at(s);
  const off = Math.hypot(p.x - x, p.y - y);
  return s > 0.5 && s < ground.line.length - 0.5 && off < ground.deckHalf(s) + margin;
}

/** Paves and furnishes every plaza, then plants the strip along the viaduct. */
export function furnish(
  parts: Parts,
  ground: Ground,
  plazas: readonly Plaza[],
  approaches: readonly Approach[] = [],
): void {
  // Pave them all first, so their slabs are under everything placed after,
  // and keep the ground in front of every door clear.
  for (const plaza of plazas) {
    pave(parts, ground, plaza);
  }
  for (const a of approaches) {
    paveApproach(parts, ground, a);
  }
  alongViaduct(parts, ground);
  for (const plaza of plazas) {
    fill(parts, ground, plaza);
  }
  for (const a of approaches) {
    furnishApproach(parts, ground, a);
  }
}

/**
 * The paved ground in front of a building's entrance: plainer than a plaza,
 * a forecourt rather than a square. `door` is the middle of the doorway on
 * one of the area's edges.
 */
export interface Approach {
  readonly area: Plaza;
  readonly door: XY;
}

/** Lower than a plaza's slabs, so where the two overlap the plaza is on top. */
const APPROACH_SLAB = 0.06;
const APPROACH_PAINT: Paint = { color: scale(srgb(0x2a2a2e), 0.7) };
const BOLLARD: Paint = { color: scale(srgb(0x2a2e36), 1.2) };

/** Which way is into the area from its door: the unit step away from the door's edge. */
function inward([x0, y0, x1, y1]: Plaza, [dx, dy]: XY): XY {
  const gaps: [number, XY][] = [
    [Math.abs(dy - y0), [0, 1]],
    [Math.abs(dy - y1), [0, -1]],
    [Math.abs(dx - x0), [1, 0]],
    [Math.abs(dx - x1), [-1, 0]],
  ];
  gaps.sort((a, b) => a[0] - b[0]);
  return gaps[0]?.[1] ?? [0, -1];
}

function paveApproach(parts: Parts, ground: Ground, { area, door }: Approach): void {
  const [x0, y0, x1, y1] = area;
  const w = x1 - x0;
  const d = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const z = ground.heightAt(cx, cy);
  parts.add('paving', shapes.box(w, d, APPROACH_SLAB, APPROACH_PAINT), place(cx, cy, z));
  // Narrow slabs laid away from the frontage, so the paving leads to the door.
  const [ix, iy] = inward(area, door);
  if (ix === 0) {
    for (let x = x0 + 1.5; x < x1 - 0.5; x += 1.5) {
      parts.add('paving', shapes.box(0.05, d, APPROACH_SLAB + 0.004, JOINT_PAINT), place(x, cy, z));
    }
  } else {
    for (let y = y0 + 1.5; y < y1 - 0.5; y += 1.5) {
      parts.add('paving', shapes.box(w, 0.05, APPROACH_SLAB + 0.004, JOINT_PAINT), place(cx, y, z));
    }
  }
  // A kerb on the edge opposite the door's, and nothing in the door's way.
  ground.taken.segment(door, [door[0] + ix * 9, door[1] + iy * 9], 3);
}

function furnishApproach(parts: Parts, ground: Ground, { area, door }: Approach): void {
  const [x0, y0, x1, y1] = area;
  const { random, taken } = ground;
  const [ix, iy] = inward(area, door);
  const floor = (x: number, y: number): number => ground.heightAt(x, y) + APPROACH_SLAB;
  const inside = (x: number, y: number, inset: number): boolean =>
    x > x0 + inset && x < x1 - inset && y > y0 + inset && y < y1 - inset;
  // Along the frontage: x on the door's edge runs (fx, fy); out from it (ix, iy).
  const fx = iy;
  const fy = -ix;
  const along = ix === 0 ? x1 - x0 : y1 - y0;
  const doorAt = ix === 0 ? door[0] - x0 : door[1] - y0;

  // Light at the door, on the paving where the canopy throws it.
  ground.pool(door[0] + ix * 3, door[1] + iy * 3, floor(...door), 6, light(WARM, 0.32));

  // A low line of lit bollards and a few trees along the frontage, 4.5 m out,
  // broken in front of the door.
  const row = 4.5;
  const start: XY = [ix === 0 ? x0 : door[0] + ix * row, ix === 0 ? door[1] + iy * row : y0];
  let n = 0;
  for (let t = 1.5; t < along - 1; t += 2) {
    const x = start[0] + Math.abs(fx) * t;
    const y = start[1] + Math.abs(fy) * t;
    n++;
    if (Math.abs(t - doorAt) < 5 || !inside(x, y, 0.5) || !ground.clear(x, y, 0.5)) {
      continue;
    }
    if (n % 6 === 3 && taken.free(x, y, 1.6)) {
      const z = floor(x, y);
      parts.include(tree(random, random.range(5, 6)), place(x, y, z, random.range(0, 6)));
      ground.pool(x, y, z, 3.5, light(WARM, 0.14));
      taken.add(x, y, 1.3);
    } else if (taken.free(x, y, 0.3)) {
      const lit = n % 3 === 0;
      parts.add('metal', shapes.cylinder(0.11, 0.9, BOLLARD, 8), place(x, y, floor(x, y)));
      if (lit) {
        parts.add(
          'glow',
          shapes.cylinder(0.1, 0.08, { color: light(WARM, 3) }, 8),
          place(x, y, floor(x, y) + 0.78),
        );
        ground.pool(x, y, floor(x, y), 2.2, light(WARM, 0.12));
      }
      taken.add(x, y, 0.3);
    }
  }

  // Two lamps either side of the door, out by the bollards.
  for (const side of [-1, 1]) {
    const x = door[0] + ix * (row + 1.2) + fx * side * 9;
    const y = door[1] + iy * (row + 1.2) + fy * side * 9;
    if (inside(x, y, 0.5) && ground.clear(x, y, 0.8) && taken.free(x, y, 0.6)) {
      const z = floor(x, y);
      parts.include(streetLamp(random.seed(), 'lantern'), place(x, y, z, 0));
      ground.pool(x, y, z, 6, light(WARM, 0.18));
      taken.add(x, y, 0.6);
    }
  }

  // A rack against the frontage, off to one side of the door.
  const rackT = doorAt + (doorAt > along / 2 ? -1 : 1) * 14;
  const rx = (ix === 0 ? x0 + rackT : door[0]) + ix * 1.6;
  const ry = (ix === 0 ? door[1] : y0 + rackT) + iy * 1.6;
  if (inside(rx, ry, 1) && taken.free(rx, ry, 2.4)) {
    parts.include(bikeRack(random), place(rx, ry, floor(rx, ry), Math.atan2(fy, fx) + Math.PI / 2));
    taken.add(rx, ry, 2.4);
  }

  // A few people: some going in or coming out, a pair talking, a walker.
  const spots: { x: number; y: number; turn: number }[] = [];
  for (let k = 0; k < 3; k++) {
    const out = random.range(1.5, 6);
    const off = random.range(-2, 2);
    const x = door[0] + ix * out + fx * off;
    const y = door[1] + iy * out + fy * off;
    const toDoor = Math.atan2(door[1] - y, door[0] - x);
    spots.push({ x, y, turn: random.chance(0.5) ? toDoor : toDoor + Math.PI });
  }
  for (let k = 0; k < 4; k++) {
    const x = random.range(x0 + 1, x1 - 1);
    const y = random.range(y0 + 1, y1 - 1);
    spots.push({ x, y, turn: random.range(0, Math.PI * 2) });
  }
  for (const p of spots) {
    if (
      inside(p.x, p.y, 0.4) &&
      ground.clear(p.x, p.y, 0.4) &&
      (taken.free(p.x, p.y, 0.35) || Math.hypot(p.x - door[0], p.y - door[1]) < 7)
    ) {
      parts.include(figure(random, random.chance(0.25)), place(p.x, p.y, floor(p.x, p.y), p.turn));
    }
  }
}

function pave(parts: Parts, ground: Ground, [x0, y0, x1, y1]: Plaza): void {
  const w = x1 - x0;
  const d = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const z = ground.heightAt(cx, cy);
  parts.add('paving', shapes.box(w, d, SLAB, SLAB_PAINT), place(cx, cy, z));
  // A lighter kerb round it, and dark joints every 3 m: big slabs, read from above.
  for (const [ex, ey, ew, ed] of [
    [cx, y0 + 0.15, w, 0.3],
    [cx, y1 - 0.15, w, 0.3],
    [x0 + 0.15, cy, 0.3, d],
    [x1 - 0.15, cy, 0.3, d],
  ] as const) {
    parts.add('stone', shapes.box(ew, ed, SLAB + 0.04, EDGE_PAINT), place(ex, ey, z));
  }
  for (let x = x0 + 3; x < x1 - 1; x += 3) {
    parts.add('paving', shapes.box(0.06, d - 0.6, SLAB + 0.004, JOINT_PAINT), place(x, cy, z));
  }
  for (let y = y0 + 3; y < y1 - 1; y += 3) {
    parts.add('paving', shapes.box(w - 0.6, 0.06, SLAB + 0.004, JOINT_PAINT), place(cx, y, z));
  }
}

function fill(parts: Parts, ground: Ground, plaza: Plaza): void {
  const [x0, y0, x1, y1] = plaza;
  const { random, taken } = ground;
  const area = (x1 - x0) * (y1 - y0);
  const floor = (x: number, y: number): number => ground.heightAt(x, y) + SLAB;
  const inside = (x: number, y: number, inset: number): boolean =>
    x > x0 + inset && x < x1 - inset && y > y0 + inset && y < y1 - inset;

  // A row of trees round the edge, every 8 m, with benches between them
  // facing in and a lantern every third gap; the middle stays open.
  const inset = Math.min(2.8, Math.min(x1 - x0, y1 - y0) / 3);
  const corners: XY[] = [
    [x0 + inset, y0 + inset],
    [x1 - inset, y0 + inset],
    [x1 - inset, y1 - inset],
    [x0 + inset, y1 - inset],
  ];
  for (let c = 0; c < 4; c++) {
    const [ax, ay] = corners[c] ?? [0, 0];
    const [bx, by] = corners[(c + 1) % 4] ?? [0, 0];
    const edge = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(edge / 8));
    for (let i = 0; i < n; i++) {
      const tx = ax + ((bx - ax) * i) / n;
      const ty = ay + ((by - ay) * i) / n;
      if (ground.clear(tx, ty, 2) && !underDeck(ground, tx, ty, 2.5) && taken.free(tx, ty, 2)) {
        const z = floor(tx, ty);
        parts.include(tree(random, random.range(5.5, 7)), place(tx, ty, z, random.range(0, 6)));
        ground.pool(tx, ty, z, 4.5, light(WARM, 0.2));
        taken.add(tx, ty, 1.3);
      }
      // Halfway to the next tree: a bench facing the middle, or a lantern.
      const mx = ax + ((bx - ax) * (i + 0.5)) / n;
      const my = ay + ((by - ay) * (i + 0.5)) / n;
      if (!ground.clear(mx, my, 1) || !taken.free(mx, my, 1)) {
        continue;
      }
      const z = floor(mx, my);
      if (i % 3 === 1 && area > 600 && !underDeck(ground, mx, my, 1)) {
        parts.include(streetLamp(random.seed(), 'lantern'), place(mx, my, z, 0));
        ground.pool(mx, my, z, 7, light(WARM, 0.24));
        taken.add(mx, my, 0.6);
      } else if (random.chance(0.7)) {
        // The bench's sitter faces +x: turn it to face across the square.
        const inward = c === 0 ? Math.PI / 2 : c === 1 ? Math.PI : c === 2 ? -Math.PI / 2 : 0;
        parts.include(bench(), place(mx, my, z, inward));
        taken.add(mx, my, 1);
        if (random.chance(0.45)) {
          const sx = mx + Math.cos(inward) * 0.5;
          const sy = my + Math.sin(inward) * 0.5;
          parts.include(figure(random, false), place(sx, sy, z, inward));
        }
      }
    }
  }

  // A kiosk and bike racks in the bigger squares.
  const kiosks = area > 4000 ? 2 : area > 1000 ? 1 : 0;
  for (let k = 0; k < kiosks; k++) {
    const spot = findSpot(ground, plaza, 3.2, 2.5, 60);
    if (spot !== undefined) {
      const turn = random.range(0, 4) | 0;
      const z = floor(spot[0], spot[1]);
      parts.include(kiosk(random), place(spot[0], spot[1], z, (turn * Math.PI) / 2));
      ground.pool(spot[0], spot[1], z, 7, light(WARM, 0.3));
      taken.add(spot[0], spot[1], 3.2);
    }
  }
  const racks = area > 4000 ? 3 : area > 1000 ? 1 : 0;
  for (let k = 0; k < racks; k++) {
    const spot = findSpot(ground, plaza, 2.8, 1.5, 60);
    if (spot !== undefined) {
      parts.include(
        bikeRack(random),
        place(spot[0], spot[1], floor(spot[0], spot[1]), random.range(0, Math.PI)),
      );
      taken.add(spot[0], spot[1], 2.8);
    }
  }

  // People, in ones, twos and threes: busier in the big squares.
  const people = Math.round(area / (area > 3000 ? 40 : 60));
  let placed = 0;
  for (let tries = 0; tries < people * 6 && placed < people; tries++) {
    const gx = random.range(x0 + 1, x1 - 1);
    const gy = random.range(y0 + 1, y1 - 1);
    const group = random.chance(0.45) ? 1 : random.chance(0.6) ? 2 : 3;
    const facing = random.range(0, Math.PI * 2);
    for (let g = 0; g < group && placed < people; g++) {
      const px = gx + random.range(-0.9, 0.9);
      const py = gy + random.range(-0.9, 0.9);
      if (!inside(px, py, 0.5) || !ground.clear(px, py, 0.4) || !taken.free(px, py, 0.35)) {
        continue;
      }
      // A group turns to each other; a single walker any way.
      const turn = group === 1 ? facing : Math.atan2(gy - py, gx - px) + random.range(-0.4, 0.4);
      parts.include(figure(random, random.chance(0.35)), place(px, py, floor(px, py), turn));
      taken.add(px, py, 0.35);
      placed++;
    }
  }
}

/** A free spot for something `r` across, at least `inset` metres inside the plaza. */
function findSpot(
  ground: Ground,
  [x0, y0, x1, y1]: Plaza,
  r: number,
  inset: number,
  tries: number,
): XY | undefined {
  for (let i = 0; i < tries; i++) {
    const x = ground.random.range(x0 + inset + r, x1 - inset - r);
    const y = ground.random.range(y0 + inset + r, y1 - inset - r);
    if (x0 + inset + r > x1 - inset - r || y0 + inset + r > y1 - inset - r) {
      return undefined;
    }
    if (ground.clear(x, y, r) && ground.taken.free(x, y, r)) {
      return [x, y];
    }
  }
  return undefined;
}

/**
 * Under the deck, between the piers: low planters, benches and racks on the
 * centreline wherever it is off the carriageways; beside it, a row of trees.
 */
function alongViaduct(parts: Parts, ground: Ground): void {
  const { line, random, taken } = ground;
  let item = 0;
  for (let s = 8; s < line.length - 8; s += 6.5) {
    const p = line.at(s);
    const turn = Math.atan2(p.dy, p.dx);
    if (ground.clear(p.x, p.y, 2) && taken.free(p.x, p.y, 1.6)) {
      const z = ground.heightAt(p.x, p.y);
      const kind = item++ % 4;
      if (kind === 0 || kind === 2) {
        parts.include(
          tree(random, random.range(3.6, UNDER_DECK_TREE)),
          place(p.x, p.y, z, random.range(0, 6)),
        );
        ground.pool(p.x, p.y, z, 3.5, light(WARM, 0.16));
      } else if (kind === 1) {
        parts.include(bench(), place(p.x, p.y, z, turn + Math.PI / 2));
        parts.include(bench(), place(p.x, p.y, z, turn - Math.PI / 2));
      } else {
        parts.include(bikeRack(random), place(p.x, p.y, z, turn));
      }
      taken.add(p.x, p.y, 1.6);
      if (random.chance(0.4)) {
        const side = random.chance(0.5) ? 1 : -1;
        const [fx, fy] = line.side(s + random.range(-1.5, 1.5), side * random.range(1.8, 2.6));
        if (ground.clear(fx, fy, 0.4) && taken.free(fx, fy, 0.35)) {
          parts.include(
            figure(random, random.chance(0.35)),
            place(fx, fy, ground.heightAt(fx, fy), random.range(0, 6)),
          );
          taken.add(fx, fy, 0.35);
        }
      }
    }
  }
  // Trees either side, just clear of the deck's edge.
  for (let s = 10; s < line.length - 10; s += 13) {
    for (const side of [1, -1]) {
      const at = s + (side > 0 ? 0 : 6.5);
      const [x, y] = line.side(at, side * (ground.deckHalf(at) + 3.2));
      if (!ground.clear(x, y, 2) || underDeck(ground, x, y, 2.2) || !taken.free(x, y, 2.2)) {
        continue;
      }
      const z = ground.heightAt(x, y);
      parts.include(tree(random, random.range(5.5, 7)), place(x, y, z, random.range(0, 6)));
      ground.pool(x, y, z, 4.5, light(WARM, 0.18));
      taken.add(x, y, 1.3);
    }
  }
}

/** A park bench, its sitter facing +x, its middle at the origin. */
export function bench(): AssetBuild {
  const parts = new Parts();
  parts.add('paint', shapes.box(0.45, 1.7, 0.06, WOOD), place(0, 0, 0.42));
  parts.add('paint', shapes.box(0.06, 1.7, 0.4, WOOD), place(-0.24, 0, 0.5));
  for (const y of [-0.7, 0.7]) {
    parts.add('metal', shapes.box(0.5, 0.06, 0.42, STEEL), place(-0.02, y, 0));
  }
  return { parts: parts.meshes, lights: [] };
}

/** A news kiosk: a dark box with a lit hatch and an awning on its +x face. */
export function kiosk(random: Random): AssetBuild {
  const parts = new Parts();
  const body: Paint = { color: scale(srgb(random.pick(KIOSKS)), 0.8) };
  parts.add('paint', shapes.box(2.4, 3, 2.5, body), place(0, 0, 0));
  parts.add('metal', shapes.box(2.7, 3.3, 0.16, STEEL), place(0, 0, 2.5));
  parts.add('glow', shapes.box(0.04, 2.4, 1, { color: light(WARM, 1.3) }), place(1.21, 0, 1));
  parts.add('paint', shapes.box(0.5, 2.6, 0.08, body), place(1.3, 0, 0.92));
  parts.add(
    'paint',
    shapes.box(0.9, 3.1, 0.06, { color: scale(srgb(random.pick(AWNINGS)), 0.9) }),
    place(1.6, 0, 2.15),
  );
  parts.add('glow', shapes.box(0.04, 2, 0.3, { color: light(WARM, 2.4) }), place(1.36, 0, 2.6));
  return { parts: parts.meshes, lights: [] };
}

/** Five steel hoops in a row along y, with a bike or two locked to them. */
export function bikeRack(random: Random): AssetBuild {
  const parts = new Parts();
  for (let i = 0; i < 5; i++) {
    const y = (i - 2) * 0.9;
    const hoop: Vec3[] = [];
    for (let k = 0; k <= 8; k++) {
      const a = (k / 8) * Math.PI;
      hoop.push([Math.cos(a) * 0.35, y, 0.45 + Math.sin(a) * 0.4]);
    }
    hoop.unshift([0.35, y, 0]);
    hoop.push([-0.35, y, 0]);
    parts.add('metal', shapes.tube(hoop, 0.03, STEEL, 4));
    if (random.chance(0.5)) {
      const frame: Paint = {
        color: scale(srgb(random.pick([0x1a1a20, 0x8a2020, 0x2a5ad0, 0xd0d0d0])), 0.8),
      };
      for (const x of [-0.55, 0.55]) {
        const wheel: Vec3[] = [];
        for (let k = 0; k <= 10; k++) {
          const a = (k / 10) * Math.PI * 2;
          wheel.push([x + Math.cos(a) * 0.33, y + 0.12, 0.33 + Math.sin(a) * 0.33]);
        }
        parts.add('rubber', shapes.tube(wheel, 0.025, { color: srgb(0x111114) }, 3));
      }
      parts.add(
        'paint',
        shapes.tube(
          [
            [-0.55, y + 0.12, 0.33],
            [-0.1, y + 0.12, 0.75],
            [0.45, y + 0.12, 0.8],
            [0.55, y + 0.12, 0.33],
          ],
          0.025,
          frame,
          3,
        ),
      );
    }
  }
  return { parts: parts.meshes, lights: [] };
}
