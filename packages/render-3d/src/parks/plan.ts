import type { LightSpec, Polygon, Vec2 } from '@neon-transit/assets';
import { polygon, Random, srgb } from '@neon-transit/assets';
import { lineDistance, lineLength, pointAlong, resample, within } from './ground.ts';
import type { ParkSite, ParkStyle, TerrainGrid } from './site.ts';
import type { ParkTreeSetting, ParkTreeSpec } from './trees.ts';
import { parkTreeSize, pickParkTree } from './trees.ts';
import { PathGrid, shapePath } from './routes.ts';

/**
 * Laying out a park: where its paths, trees, benches, lamps, kiosks and
 * people go, worked out once from the site and its seed and kept apart from
 * the geometry, so every level of detail builds the same park.
 */

export interface ParkPath {
  /** From its entrance (or first hub) on, city metres. */
  readonly line: readonly Vec2[];
  readonly width: number;
  /** Paths between hubs, and from entrances: what still shows from far off. */
  readonly main: boolean;
}

/** A thing stood on the ground, facing `turn` radians from +x. */
export interface Spot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly turn: number;
  readonly seed: number;
}

export interface TreeSpot {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly spec: ParkTreeSpec;
  /** Crown radius, metres. */
  readonly crown: number;
}

/** A paved round: where paths meet, or a lookout on a slope. */
export interface Round {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly fountain: boolean;
}

export interface ParkPlan {
  readonly block: number;
  readonly kind: ParkSite['kind'];
  readonly style: ParkStyle;
  readonly seed: number;
  /** Counter-clockwise. */
  readonly ring: Polygon;
  readonly heightAt: (x: number, y: number) => number;
  /** The terrain mesh's grid, when the site gave it: the ground is laid on its triangles. */
  readonly terrain?: TerrainGrid;
  /** m². */
  readonly area: number;
  /** Mean ground slope, rise over run. */
  readonly slope: number;
  readonly paths: readonly ParkPath[];
  readonly rounds: readonly Round[];
  readonly trees: readonly TreeSpot[];
  readonly benches: readonly Spot[];
  readonly lamps: readonly Spot[];
  readonly kiosks: readonly Spot[];
  readonly racks: readonly Spot[];
  readonly people: readonly (Spot & { readonly umbrella: boolean })[];
  /** Lamp and kiosk light, the same at every level. */
  readonly lights: readonly LightSpec[];
  /** City space: min x, y, z, then max x, y, z. */
  readonly bounds: readonly [number, number, number, number, number, number];
}

/** Under this a park is a green; over it, a park with hubs and meadows. m². */
const GREEN_UNTIL = 9000;
/** A park this much bigger gets two hubs. m². */
const TWO_HUBS = 20_000;
/** Mean slope at which a park is left wooded. */
const WOODED_SLOPE = 0.16;
/** A park with fewer m² than this is paved over as a square. */
const SQUARE_UNTIL = 1600;

export const LAMP_LIGHT = srgb(0xffc27a);
/** Height of a lantern's glass, metres: where its light is. */
const LAMP_HEIGHT = 4.4;

/**
 * The paths of a green, park or wood. A long park gets a spine from end to
 * end along its middle; a park or a green gets a paved round at its deepest
 * point; then each entrance (up to a few, spread round) joins whatever path
 * is nearest, so the paths branch like a tree instead of all running to
 * one point. A wood gets one path through, between its two farthest gates,
 * with a lookout where it passes deepest.
 */
function network(
  l: Layout,
  style: Exclude<ParkStyle, 'square'>,
  area: number,
  width: number,
  given: readonly Vec2[],
): void {
  const { ring } = l;
  const half = width / 2;
  const grid = new PathGrid(ring, half + 0.8, Math.min(6, Math.max(3, Math.sqrt(area) / 25)));
  if (grid.size === 0) {
    return;
  }
  const onNet = new Uint8Array(grid.size);
  const mark = (nodes: readonly number[]): void => {
    for (const n of nodes) {
      onNet[n] = 1;
    }
  };
  const addPath = (line: Vec2[], w: number): void => {
    l.paths.push({ line, width: w, main: true });
  };
  const deep = grid.deepest();
  const wanted =
    style === 'wooded' ? 2 : style === 'green' ? (area < 5000 ? 3 : 4) : area < 20_000 ? 5 : 6;
  const gates = spread(given, wanted);

  if (style === 'wooded') {
    const starts = gates.map((g) => entry(ring, g, width)).filter((s) => s !== undefined);
    const [first, second] = starts;
    if (first === undefined) {
      return;
    }
    const from = grid.nearest(first[1][0], first[1][1]);
    // Through to the second gate, or up to the deepest point when there's only one.
    const toNode = second === undefined ? deep : grid.nearest(second[1][0], second[1][1]);
    if (from < 0 || toNode < 0) {
      return;
    }
    const { nodes } = grid.route(from, (n) => n === toNode, 3);
    if (nodes.length < 2) {
      return;
    }
    const tail: Vec2[] = second === undefined ? [] : [second[1], second[0]];
    const middle = nodes.map((n) => grid.point(n));
    addPath(shapePath(ring, [...middle, ...tail], half + 0.3, [first[0], first[1]]), width);
    // A lookout where the path is deepest, if there's room for one.
    let best = nodes[0] ?? 0;
    for (const n of nodes) {
      if ((grid.depth[n] ?? 0) > (grid.depth[best] ?? 0)) {
        best = n;
      }
    }
    const r = Math.min(3.2, (grid.depth[best] ?? 0) - 2.5);
    if (r >= 2.4) {
      const [x, y] = grid.point(best);
      l.rounds.push({ x, y, r, fountain: false });
      l.taken.add(x, y, r);
    }
    return;
  }

  // The spine: between the two nodes farthest apart along the ground.
  const far = (from: number): number => {
    const { cost } = grid.route(from, () => false, 0);
    let best = from;
    for (let n = 0; n < grid.size; n++) {
      if (
        (cost[n] ?? Infinity) < Infinity &&
        (cost[n] ?? 0) > (cost[best] ?? 0) &&
        (grid.depth[n] ?? 0) >= half + 2
      ) {
        best = n;
      }
    }
    return best;
  };
  const endA = far(deep);
  const endB = far(endA);
  const [ax, ay] = grid.point(endA);
  const [bx, by] = grid.point(endB);
  const reach = Math.hypot(bx - ax, by - ay);
  const long = reach > 2.4 * Math.sqrt(area);
  if (long || (style === 'park' && reach > 70)) {
    const { nodes } = grid.route(endA, (n) => n === endB, 6);
    if (nodes.length >= 2) {
      addPath(
        shapePath(
          ring,
          nodes.map((n) => grid.point(n)),
          half + 0.5,
        ),
        width + (style === 'park' ? 0.6 : 0),
      );
      mark(nodes);
    }
  }

  // Rounds: at the deepest point, and in a big park a second far along.
  const hubs = [deep];
  if (style === 'park' && area > TWO_HUBS) {
    const { cost } = grid.route(deep, () => false, 0);
    let second = -1;
    for (let n = 0; n < grid.size; n++) {
      const d = grid.depth[n] ?? 0;
      if (
        d > 9 &&
        (cost[n] ?? 0) > 55 &&
        (second < 0 ||
          d * 2 + (cost[n] ?? 0) * 0.3 > (grid.depth[second] ?? 0) * 2 + (cost[second] ?? 0) * 0.3)
      ) {
        second = n;
      }
    }
    if (second >= 0 && (cost[second] ?? Infinity) < Infinity) {
      hubs.push(second);
    }
  }
  hubs.forEach((hub, i) => {
    const room = (grid.depth[hub] ?? 0) - 3;
    const r = Math.min(style === 'park' && i === 0 ? 7.5 : 4.5, room);
    if (r < 2.5) {
      return;
    }
    const [x, y] = grid.point(hub);
    l.rounds.push({ x, y, r, fountain: style === 'park' && i === 0 && r >= 6 });
    l.taken.add(x, y, r);
    // Off the spine: join it.
    if (onNet.some((v) => v === 1) && onNet[hub] !== 1) {
      const { nodes } = grid.route(hub, (n) => onNet[n] === 1, 6);
      if (nodes.length >= 2) {
        addPath(
          shapePath(
            ring,
            nodes.map((n) => grid.point(n)),
            half + 0.3,
          ),
          width,
        );
        mark(nodes);
      }
    }
    mark([hub]);
    for (let n = 0; n < grid.size; n++) {
      if (Math.hypot((grid.x[n] ?? 0) - x, (grid.y[n] ?? 0) - y) <= r) {
        onNet[n] = 1;
      }
    }
  });

  // Gates, nearest the middle first, each to the nearest path.
  const [cx, cy] = grid.point(deep);
  gates.sort((p, q) => Math.hypot(p[0] - cx, p[1] - cy) - Math.hypot(q[0] - cx, q[1] - cy));
  for (const g of gates) {
    const start = entry(ring, g, width);
    if (start === undefined) {
      continue;
    }
    const from = grid.nearest(start[1][0], start[1][1]);
    if (from < 0) {
      continue;
    }
    if (onNet[from] === 1) {
      addPath(resample([start[0], start[1]], 2.5), width);
      continue;
    }
    const { nodes } = grid.route(from, (n) => onNet[n] === 1, 6);
    if (nodes.length < 2) {
      continue;
    }
    addPath(
      shapePath(
        ring,
        nodes.map((n) => grid.point(n)),
        half + 0.3,
        [start[0], start[1]],
      ),
      width,
    );
    mark(nodes);
  }
}

/** Up to `wanted` of the points, spread as far apart as they go. */
function spread(points: readonly Vec2[], wanted: number): Vec2[] {
  const out: Vec2[] = [];
  const first = points[0];
  if (first === undefined) {
    return out;
  }
  out.push(first);
  while (out.length < wanted) {
    let best: Vec2 | undefined;
    let bestD = 25;
    for (const p of points) {
      const d = Math.min(...out.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best === undefined) {
      break;
    }
    out.push(best);
  }
  return out;
}

/** The style for a site from its kind, size and slope. */
export function chooseStyle(kind: ParkSite['kind'], area: number, slope: number): ParkStyle {
  if (kind === 'square' || area < SQUARE_UNTIL) {
    return slope > WOODED_SLOPE * 1.4 && area > SQUARE_UNTIL ? 'wooded' : 'square';
  }
  if (slope > WOODED_SLOPE) {
    return 'wooded';
  }
  return area < GREEN_UNTIL ? 'green' : 'park';
}

/** Lays out a park. Pure and deterministic: the same site gives the same plan. */
export function planPark(site: ParkSite): ParkPlan {
  const ring = polygon.ccw(site.ring);
  const area = polygon.signedArea(ring);
  const height = site.heightAt;
  const random = new Random(site.seed);
  const samples = interior(ring, Math.max(3, Math.sqrt(area) / 14));
  const slope = meanSlope(samples, height);
  const style = chooseStyle(site.kind, area, slope);
  const layout = new Layout(ring, height, random);

  const entrances =
    (site.entrances ?? []).length > 0 ? (site.entrances ?? []) : guessEntrances(ring, area);
  if (style === 'square') {
    layoutSquare(layout, area);
  } else {
    layoutPlanted(layout, style, area, entrances);
  }
  people(layout, style, area);

  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, y] of [...ring, ...samples]) {
    const z = height(x, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  let top = maxZ + 5;
  for (const t of layout.trees) {
    top = Math.max(top, t.z + t.spec.height);
  }
  const box = polygon.bounds(ring);
  return {
    block: site.block,
    kind: site.kind,
    style,
    seed: site.seed,
    ring,
    heightAt: height,
    ...(site.terrain === undefined ? {} : { terrain: site.terrain }),
    area,
    slope,
    paths: layout.paths,
    rounds: layout.rounds,
    trees: layout.trees,
    benches: layout.benches,
    lamps: layout.lamps,
    kiosks: layout.kiosks,
    racks: layout.racks,
    people: layout.people,
    lights: layout.lights,
    bounds: [box.minX, box.minY, minZ - 0.5, box.maxX, box.maxY, top],
  };
}

/** Circles already used on the ground, hashed in cells so a big park stays quick. */
class Taken {
  private readonly cells = new Map<number, { x: number; y: number; r: number }[]>();
  private static readonly CELL = 8;
  private biggest = 0;

  private key(i: number, j: number): number {
    return (i + 4096) * 8192 + (j + 4096);
  }

  add(x: number, y: number, r: number): void {
    const k = this.key(Math.floor(x / Taken.CELL), Math.floor(y / Taken.CELL));
    let list = this.cells.get(k);
    if (list === undefined) {
      list = [];
      this.cells.set(k, list);
    }
    list.push({ x, y, r });
    this.biggest = Math.max(this.biggest, r);
  }

  free(x: number, y: number, r: number): boolean {
    const reach = Math.ceil((r + this.biggest) / Taken.CELL);
    const ci = Math.floor(x / Taken.CELL);
    const cj = Math.floor(y / Taken.CELL);
    for (let j = cj - reach; j <= cj + reach; j++) {
      for (let i = ci - reach; i <= ci + reach; i++) {
        for (const c of this.cells.get(this.key(i, j)) ?? []) {
          if (Math.hypot(c.x - x, c.y - y) < c.r + r) {
            return false;
          }
        }
      }
    }
    return true;
  }
}

/** The plan as it is filled in. */
class Layout {
  readonly paths: ParkPath[] = [];
  readonly rounds: Round[] = [];
  readonly trees: TreeSpot[] = [];
  readonly benches: Spot[] = [];
  readonly lamps: Spot[] = [];
  readonly kiosks: Spot[] = [];
  readonly racks: Spot[] = [];
  readonly people: (Spot & { umbrella: boolean })[] = [];
  readonly lights: LightSpec[] = [];
  readonly taken = new Taken();

  readonly ring: Polygon;
  readonly height: (x: number, y: number) => number;
  readonly random: Random;

  constructor(ring: Polygon, height: (x: number, y: number) => number, random: Random) {
    this.ring = ring;
    this.height = height;
    this.random = random;
  }

  /** Is (x, y) clear of every path by `margin` metres past its edge? */
  offPaths(x: number, y: number, margin: number): boolean {
    for (const p of this.paths) {
      if (lineDistance(p.line, x, y) < p.width / 2 + margin) {
        return false;
      }
    }
    for (const r of this.rounds) {
      if (Math.hypot(r.x - x, r.y - y) < r.r + margin) {
        return false;
      }
    }
    return true;
  }

  /** Is (x, y) clear of the paths (rounds don't count: benches stand on them)? */
  offPathsExceptRound(x: number, y: number): boolean {
    return this.paths.every((p) => lineDistance(p.line, x, y) >= p.width / 2 + 0.4);
  }

  spot(x: number, y: number, turn: number): Spot {
    return { x, y, z: this.height(x, y), turn, seed: this.random.int(0, 999_999) };
  }

  /** Plants a tree at (x, y) if it fits: trunk clear of paths, crown inside the ring. */
  tree(x: number, y: number, setting: ParkTreeSetting, spacing = 0.9): boolean {
    const spec = pickParkTree(this.random, setting);
    const { crown, reach } = parkTreeSize(spec);
    // The crown may reach the ring's edge but no further, at any level: past it is the pavement.
    if (!within(this.ring, x, y, Math.max(1.5, reach))) {
      return false;
    }
    if (
      !this.offPaths(x, y, Math.max(1, crown * 0.45)) ||
      !this.taken.free(x, y, crown * spacing)
    ) {
      return false;
    }
    this.trees.push({ x, y, z: this.height(x, y), spec, crown });
    this.taken.add(x, y, crown * spacing);
    return true;
  }

  lamp(x: number, y: number): void {
    const s = this.spot(x, y, 0);
    this.lamps.push(s);
    this.taken.add(x, y, 0.6);
    this.lights.push({
      position: [x, y, s.z + LAMP_HEIGHT],
      color: LAMP_LIGHT,
      intensity: 36,
      range: 9,
    });
  }

  kiosk(x: number, y: number, turn: number): void {
    const s = this.spot(x, y, turn);
    this.kiosks.push(s);
    this.taken.add(x, y, 3);
    this.lights.push({
      position: [x + Math.cos(turn) * 1.6, y + Math.sin(turn) * 1.6, s.z + 2.2],
      color: LAMP_LIGHT,
      intensity: 50,
      range: 7,
    });
  }

  /** A free spot for something `r` across, at least `margin` inside the ring and off paths. */
  findSpot(r: number, margin: number, tries: number, near?: Vec2, spread = 12): Vec2 | undefined {
    const box = polygon.bounds(this.ring);
    for (let i = 0; i < tries; i++) {
      const x =
        near === undefined
          ? this.random.range(box.minX, box.maxX)
          : near[0] + this.random.range(-spread, spread);
      const y =
        near === undefined
          ? this.random.range(box.minY, box.maxY)
          : near[1] + this.random.range(-spread, spread);
      if (within(this.ring, x, y, r + margin) && this.taken.free(x, y, r)) {
        return [x, y];
      }
    }
    return undefined;
  }
}

/** Points inside the ring on a grid `step` apart, at least a metre in. */
function interior(ring: Polygon, step: number): Vec2[] {
  const box = polygon.bounds(ring);
  const out: Vec2[] = [];
  for (let y = box.minY + step / 2; y < box.maxY; y += step) {
    for (let x = box.minX + step / 2; x < box.maxX; x += step) {
      if (within(ring, x, y, 1)) {
        out.push([x, y]);
      }
    }
  }
  if (out.length === 0) {
    out.push(polygon.centroid(ring));
  }
  return out;
}

function meanSlope(points: readonly Vec2[], height: (x: number, y: number) => number): number {
  let sum = 0;
  for (const [x, y] of points) {
    const gx = (height(x + 2, y) - height(x - 2, y)) / 4;
    const gy = (height(x, y + 2) - height(x, y - 2)) / 4;
    sum += Math.hypot(gx, gy);
  }
  return points.length > 0 ? sum / points.length : 0;
}

/** Where paths come in when the city gives none: the middles of the longest edges, spread round. */
function guessEntrances(ring: Polygon, area: number): Vec2[] {
  const wanted = area < 5000 ? 2 : area < 15_000 ? 3 : 4;
  const candidates: { p: Vec2; length: number }[] = [];
  for (let i = 0; i < ring.length; i++) {
    const length = polygon.edgeLength(ring, i);
    if (length >= 12) {
      candidates.push({ p: polygon.alongEdge(ring, i, 0.5), length });
    }
  }
  candidates.sort((a, b) => b.length - a.length);
  const out: Vec2[] = [];
  const first = candidates[0];
  if (first !== undefined) {
    out.push(first.p);
  }
  // Farthest point sampling: each next entrance as far as can be from those taken.
  while (out.length < wanted) {
    let best: Vec2 | undefined;
    let bestD = 0;
    for (const { p } of candidates) {
      const d = Math.min(...out.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best === undefined || bestD < 20) {
      break;
    }
    out.push(best);
  }
  return out;
}

// ---- Squares ---------------------------------------------------------------

/**
 * A paved square: trees in a rim a few metres in, every 8 m or so, with a
 * bench or a lantern between each pair; kiosks and racks on the open middle.
 */
function layoutSquare(l: Layout, area: number): void {
  const { ring, random } = l;
  const inset = Math.min(3, Math.sqrt(area) / 6);
  let gap = 0;
  for (let e = 0; e < ring.length; e++) {
    const length = polygon.edgeLength(ring, e);
    if (length < 4) {
      continue;
    }
    const [nx, ny] = polygon.edgeNormal(ring, e);
    const n = Math.max(1, Math.round(length / 8.5));
    for (let i = 0; i < n; i++) {
      const [tx, ty] = polygon.alongEdge(ring, e, (i + 0.5) / n);
      // edgeNormal points out of a counter-clockwise ring.
      const x = tx - nx * inset;
      const y = ty - ny * inset;
      l.tree(x, y, 'square', 0.75);
      if (i + 1 >= n || area < 400) {
        continue;
      }
      const [mx0, my0] = polygon.alongEdge(ring, e, (i + 1) / n);
      const mx = mx0 - nx * inset;
      const my = my0 - ny * inset;
      if (!within(ring, mx, my, 1.2) || !l.taken.free(mx, my, 1)) {
        continue;
      }
      gap++;
      if (gap % 3 === 1 && area > 600) {
        l.lamp(mx, my);
      } else if (random.chance(0.75)) {
        // The sitter faces +x; turn the bench to face into the square.
        l.benches.push(l.spot(mx, my, Math.atan2(-ny, -nx)));
        l.taken.add(mx, my, 1);
      }
    }
  }
  const kiosks = area > 4000 ? 2 : area > 1000 ? 1 : 0;
  for (let k = 0; k < kiosks; k++) {
    const p = l.findSpot(3, 2.5, 40);
    if (p !== undefined) {
      l.kiosk(p[0], p[1], (random.int(0, 3) * Math.PI) / 2);
    }
  }
  const racks = area > 4000 ? 2 : area > 1500 ? 1 : 0;
  for (let k = 0; k < racks; k++) {
    const p = l.findSpot(2.6, 1.5, 40);
    if (p !== undefined) {
      l.racks.push(l.spot(p[0], p[1], random.range(0, Math.PI)));
      l.taken.add(p[0], p[1], 2.6);
    }
  }
  // A lantern in the middle of a square with no rim lamps.
  if (l.lamps.length === 0 && area > 250) {
    const p = l.findSpot(0.6, 2, 30, polygon.centroid(ring), 6);
    if (p !== undefined) {
      l.lamp(p[0], p[1]);
    }
  }
}

// ---- Greens, parks and woods -----------------------------------------------

const PATH_WIDTH: Readonly<Record<Exclude<ParkStyle, 'square'>, number>> = {
  green: 2.8,
  park: 3.4,
  wooded: 2.2,
};

function layoutPlanted(
  l: Layout,
  style: Exclude<ParkStyle, 'square'>,
  area: number,
  entrances: readonly Vec2[],
): void {
  const { ring, random } = l;
  const width = PATH_WIDTH[style];
  network(l, style, area, width, entrances);

  // Trees along the outline: a ring of them a few metres in, which gives the
  // park its edge from far off.
  const edgeInset = style === 'wooded' ? 3 : 4.5;
  const spacing = style === 'wooded' ? 7 : random.range(8.5, 11);
  const perimeter = polygon.perimeter(ring);
  let along = random.range(0, spacing);
  while (along < perimeter) {
    const p = atPerimeter(ring, along);
    if (p !== undefined) {
      l.tree(
        p.x - p.nx * edgeInset,
        p.y - p.ny * edgeInset,
        style === 'wooded' ? 'wild' : 'park',
        0.8,
      );
    }
    along += spacing * random.range(0.9, 1.1);
  }

  // Inside: woods thickly, parks in clumps with open meadows, greens sparsely.
  const noise = valueNoise(random.int(0, 999_999), style === 'park' ? 38 : 26);
  const grid = style === 'wooded' ? 7.5 : style === 'park' ? 7 : 9;
  const box = polygon.bounds(ring);
  for (let y = box.minY + grid / 2; y < box.maxY; y += grid) {
    for (let x = box.minX + grid / 2; x < box.maxX; x += grid) {
      const px = x + random.range(-0.4, 0.4) * grid;
      const py = y + random.range(-0.4, 0.4) * grid;
      const n = noise(px, py);
      const p =
        style === 'wooded'
          ? 0.55 + n * 0.45
          : style === 'park'
            ? n > 0.58
              ? 0.85
              : n > 0.45
                ? 0.25
                : 0.04
            : n > 0.6
              ? 0.55
              : 0.14;
      if (random.chance(p)) {
        l.tree(px, py, style === 'wooded' ? 'wild' : 'park', style === 'wooded' ? 0.7 : 0.85);
      }
    }
  }

  // Along the paths: lanterns every 22-30 m, alternating sides, and benches between.
  const lampEvery = style === 'wooded' ? 38 : random.range(22, 28);
  l.paths.forEach((path, k) => {
    const length = lineLength(path.line);
    let side = k % 2 === 0 ? 1 : -1;
    for (let s = 6; s < length - 3; s += lampEvery) {
      const q = pointAlong(path.line, s);
      const x = q.x - q.dy * side * (path.width / 2 + 0.45);
      const y = q.y + q.dx * side * (path.width / 2 + 0.45);
      if (within(ring, x, y, 0.8) && l.taken.free(x, y, 0.5)) {
        l.lamp(x, y);
      }
      side = -side;
    }
    if (style === 'wooded') {
      return;
    }
    for (let s = 10 + random.range(0, 6); s < length - 5; s += random.range(13, 20)) {
      const q = pointAlong(path.line, s);
      const b = random.chance(0.5) ? 1 : -1;
      const nx = -q.dy * b;
      const ny = q.dx * b;
      const x = q.x + nx * (path.width / 2 + 0.75);
      const y = q.y + ny * (path.width / 2 + 0.75);
      if (within(ring, x, y, 1) && l.taken.free(x, y, 0.95)) {
        // Facing the path: the sitter looks back across it.
        l.benches.push(l.spot(x, y, Math.atan2(-ny, -nx)));
        l.taken.add(x, y, 0.95);
      }
    }
  });

  // Round each hub: benches looking in, a lamp; a kiosk at the main one in a park.
  l.rounds.forEach((round, i) => {
    const benches = round.r >= 6 ? 4 : round.r >= 4 ? 3 : 1;
    const turn0 = random.range(0, Math.PI * 2);
    for (let b = 0; b < benches; b++) {
      const a = turn0 + (b / benches) * Math.PI * 2;
      const x = round.x + Math.cos(a) * (round.r - 0.8);
      const y = round.y + Math.sin(a) * (round.r - 0.8);
      if (within(ring, x, y, 1) && l.offPathsExceptRound(x, y)) {
        l.benches.push(l.spot(x, y, a + Math.PI));
      }
    }
    if (style !== 'wooded') {
      const a = turn0 + Math.PI / benches;
      l.lamp(round.x + Math.cos(a) * (round.r + 0.6), round.y + Math.sin(a) * (round.r + 0.6));
    }
    if (style === 'park' && i === 0 && area > 12_000) {
      const p = l.findSpot(3, 1, 40, [round.x, round.y], round.r + 10);
      if (p !== undefined && l.offPaths(p[0], p[1], 1.5)) {
        l.kiosk(p[0], p[1], Math.atan2(round.y - p[1], round.x - p[0]));
      }
    }
  });
}

/**
 * The first stretch of a path in from an entrance on the ring: straight in,
 * square to the edge, so its corners stay inside. [on the edge, 4 m in], or
 * undefined if the edge there is too short for it.
 */
function entry(ring: Polygon, e: Vec2, width: number): [Vec2, Vec2] | undefined {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i] ?? [0, 0];
    const [bx, by] = ring[(i + 1) % ring.length] ?? [0, 0];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(
      0,
      Math.min(1, ((e[0] - ax) * dx + (e[1] - ay) * dy) / (dx * dx + dy * dy || 1)),
    );
    const d = Math.hypot(e[0] - ax - t * dx, e[1] - ay - t * dy);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const [nx, ny] = polygon.edgeNormal(ring, best);
  const length = polygon.edgeLength(ring, best);
  const [ax, ay] = ring[best] ?? [0, 0];
  const [bx, by] = ring[(best + 1) % ring.length] ?? [0, 0];
  const ux = (bx - ax) / (length || 1);
  const uy = (by - ay) / (length || 1);
  // Slide along the edge so the path's sides are on it, with a little to spare.
  const half = width / 2 + 0.3;
  let t = (e[0] - ax) * ux + (e[1] - ay) * uy;
  if (length < half * 2 + 0.5) {
    return undefined;
  }
  t = Math.max(half + 0.2, Math.min(length - half - 0.2, t));
  const ox = ax + ux * t;
  const oy = ay + uy * t;
  // In by a few centimetres, so the strip's end is on the ring, not past it.
  const a: Vec2 = [ox - nx * 0.15, oy - ny * 0.15];
  const b: Vec2 = [ox - nx * (width / 2 + 3.5), oy - ny * (width / 2 + 3.5)];
  for (const [px, py] of [
    [a[0] + ux * half, a[1] + uy * half],
    [a[0] - ux * half, a[1] - uy * half],
  ] as const) {
    if (!polygon.contains(ring, px, py)) {
      return undefined;
    }
  }
  if (!within(ring, b[0], b[1], width / 2 + 0.3)) {
    return undefined;
  }
  return [a, b];
}

/** The point `s` metres round the ring, with the outward normal of its edge. */
function atPerimeter(
  ring: Polygon,
  s: number,
): { x: number; y: number; nx: number; ny: number } | undefined {
  let left = s;
  for (let i = 0; i < ring.length; i++) {
    const length = polygon.edgeLength(ring, i);
    if (left <= length) {
      const [x, y] = polygon.alongEdge(ring, i, length > 0 ? left / length : 0);
      const [nx, ny] = polygon.edgeNormal(ring, i);
      return { x, y, nx, ny };
    }
    left -= length;
  }
  return undefined;
}

/** Smooth value noise 0 to 1 with features about `cell` metres across. */
export function valueNoise(seed: number, cell: number): (x: number, y: number) => number {
  const hash = (i: number, j: number): number => {
    let h = Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ seed;
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  return (x, y) => {
    const gx = x / cell;
    const gy = y / cell;
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const fx = gx - i;
    const fy = gy - j;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = hash(i, j) + (hash(i + 1, j) - hash(i, j)) * sx;
    const b = hash(i, j + 1) + (hash(i + 1, j + 1) - hash(i, j + 1)) * sx;
    return a + (b - a) * sy;
  };
}

// ---- People ----------------------------------------------------------------

/** People per m² of site, and the most a site gets. */
const CROWD: Readonly<Record<ParkStyle, [number, number]>> = {
  square: [1 / 55, 40],
  green: [1 / 450, 14],
  park: [1 / 650, 30],
  wooded: [1 / 2500, 5],
};

/**
 * People: on squares anywhere in ones, twos and threes; in parks mostly on
 * the paths and rounds, a few out on the grass, one now and then on a bench.
 */
function people(l: Layout, style: ParkStyle, area: number): void {
  const { ring, random } = l;
  const [per, most] = CROWD[style];
  const wanted = Math.min(most, Math.round(area * per));
  const box = polygon.bounds(ring);
  let placed = 0;
  const put = (x: number, y: number, turn: number): boolean => {
    if (!within(ring, x, y, 0.5) || !l.taken.free(x, y, 0.35)) {
      return false;
    }
    const s = l.spot(x, y, turn);
    l.people.push({ ...s, umbrella: random.chance(0.3) });
    l.taken.add(x, y, 0.35);
    placed++;
    return true;
  };
  // Sitters first, on a few benches.
  for (const b of l.benches) {
    if (placed >= wanted) {
      break;
    }
    if (random.chance(0.3)) {
      const x = b.x + Math.cos(b.turn) * 0.45;
      const y = b.y + Math.sin(b.turn) * 0.45;
      const s = l.spot(x, y, b.turn);
      l.people.push({ ...s, umbrella: false });
      placed++;
    }
  }
  for (let tries = 0; tries < wanted * 8 && placed < wanted; tries++) {
    let gx: number;
    let gy: number;
    let facing = random.range(0, Math.PI * 2);
    const onPath = style !== 'square' && l.paths.length > 0 && random.chance(0.8);
    if (onPath) {
      const path = random.pick(l.paths);
      const q = pointAlong(path.line, random.range(0, lineLength(path.line)));
      const off = random.range(-0.35, 0.35) * path.width;
      gx = q.x - q.dy * off;
      gy = q.y + q.dx * off;
      facing = Math.atan2(q.dy, q.dx) + (random.chance(0.5) ? 0 : Math.PI);
    } else {
      gx = random.range(box.minX, box.maxX);
      gy = random.range(box.minY, box.maxY);
    }
    const group = random.chance(0.5) ? 1 : random.chance(0.65) ? 2 : 3;
    for (let g = 0; g < group && placed < wanted; g++) {
      const px = gx + (g === 0 ? 0 : random.range(-0.9, 0.9));
      const py = gy + (g === 0 ? 0 : random.range(-0.9, 0.9));
      const turn = group === 1 ? facing : Math.atan2(gy - py, gx - px) + random.range(-0.4, 0.4);
      put(px, py, g === 0 && group > 1 ? facing + Math.PI / 2 : turn);
    }
  }
}
