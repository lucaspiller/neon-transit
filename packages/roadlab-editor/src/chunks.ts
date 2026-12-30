import * as THREE from 'three';
import { draw, layers as levels } from '@neon-transit/roadlab/draw.ts';
import type { Coat } from '@neon-transit/roadlab/draw.ts';
import {
  elevation,
  heightOn,
  nodeKey,
  roadKey,
  surfaces,
} from '@neon-transit/roadlab/elevation.ts';
import type { Elevation, Surface } from '@neon-transit/roadlab/elevation.ts';
import type { Layout, Surface as Paved } from '@neon-transit/roadlab/geometry.ts';
import type { Point, Station } from '@neon-transit/roadlab/math.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { RoadMeshes, roadPieces } from '@neon-transit/roadlab/roads3d.ts';
import type { RoadPiece } from '@neon-transit/roadlab/roads3d.ts';

// A city's roads are built in square chunks. A mesh checks every sloped stretch of its height
// field for every triangle, so each chunk is handed only the stretches that touch it, and an edit
// only rebuilds the chunks whose surfaces it changed.

export interface Box {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}
export const boxOf = (points: readonly Point[]): Box => {
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const { x, y } of points) {
    box.minX = Math.min(box.minX, x);
    box.maxX = Math.max(box.maxX, x);
    box.minY = Math.min(box.minY, y);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
};
export const meets = (a: Box, b: Box): boolean =>
  a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
const grow = (box: Box, by: number): Box => ({
  minX: box.minX - by,
  maxX: box.maxX + by,
  minY: box.minY - by,
  maxY: box.maxY + by,
});

// Metres a side.
const chunkSize = 150;

interface Chunk {
  // Its surfaces, by key (see elevation.ts).
  keys: string[];
  bounds: Box;
}
// Puts a surface in the chunk its outline's middle falls in.
function put(found: Map<string, Chunk>, key: string, outline: readonly Point[]): void {
  const box = boxOf(outline);
  const cell = `${String(Math.floor((box.minX + box.maxX) / 2 / chunkSize))},${String(Math.floor((box.minY + box.maxY) / 2 / chunkSize))}`;
  const chunk = found.get(cell);
  if (chunk === undefined) {
    found.set(cell, { keys: [key], bounds: box });
    return;
  }
  chunk.keys.push(key);
  chunk.bounds = {
    minX: Math.min(chunk.bounds.minX, box.minX),
    maxX: Math.max(chunk.bounds.maxX, box.maxX),
    minY: Math.min(chunk.bounds.minY, box.minY),
    maxY: Math.max(chunk.bounds.maxY, box.maxY),
  };
}
// The surfaces of a layout by chunk.
function chunks(l: Layout): Map<string, Chunk> {
  const found = new Map<string, Chunk>();
  const seen = new Set<string>();
  const once = (key: string, outline: readonly Point[]): void => {
    if (seen.has(key)) return;
    seen.add(key);
    put(found, key, outline);
  };
  l.streets.forEach((street, road) => {
    once(roadKey(road), street.pavement);
  });
  for (const surface of [...l.junctions, ...l.bends, ...l.transitions]) {
    once(nodeKey(surface.node), surface.pavement);
  }
  return found;
}
const chunksOf = new WeakMap<Layout, Map<string, Chunk>>();
function chunksFor(l: Layout): Map<string, Chunk> {
  let found = chunksOf.get(l);
  if (found === undefined) {
    found = chunks(l);
    chunksOf.set(l, found);
  }
  return found;
}

// A chunk's coats on each layer, with the sloped stretches of that layer's heights near it.
function chunkCoats(g: Network, l: Layout, chunk: Chunk): { coats: Coat[]; height: Elevation }[] {
  const keys: ReadonlySet<string> = new Set(chunk.keys);
  if (keys.size === 0) return [];
  // A tram link drawn with its road can reach a little past the chunk's surfaces.
  const near = grow(chunk.bounds, 20);
  return levels(l).flatMap((level) => {
    const own = l.layers.size > 0 ? level : undefined;
    const coats = draw(g, l, own, keys);
    if (coats.length === 0) return [];
    const height = elevation(g, l, own ?? -1);
    return [{ coats, height: { ...height, sloped: height.sloped.filter((b) => meets(b, near)) } }];
  });
}

// A layout's node surfaces by key and its level crossings by road, and a network's tram lanes and
// links by road, found once for all the chunks a build signs.
interface Index {
  junctions: Map<string, Layout['junctions'][number]>;
  bends: Map<string, Layout['bends'][number]>;
  transitions: Map<string, Layout['transitions'][number]>;
  crossings: Map<number, Point[]>;
}
const indexes = new WeakMap<Layout, Index>();
function indexFor(l: Layout): Index {
  let found = indexes.get(l);
  if (found !== undefined) return found;
  const byNode = <T extends { node: number }>(list: readonly T[]): Map<string, T> =>
    new Map(list.map((surface) => [nodeKey(surface.node), surface]));
  const crossings = new Map<number, Point[]>();
  for (const crossing of l.crossings) {
    const list = crossings.get(crossing.road);
    if (list === undefined) crossings.set(crossing.road, [crossing.p]);
    else list.push(crossing.p);
  }
  found = {
    junctions: byNode(l.junctions),
    bends: byNode(l.bends),
    transitions: byNode(l.transitions),
    crossings,
  };
  indexes.set(l, found);
  return found;
}
interface Trams {
  lanes: Map<number, number[]>;
  links: Map<number, Network['tramLinks'][number][]>;
}
const trams = new WeakMap<Network, Trams>();
function tramsFor(g: Network): Trams {
  let found = trams.get(g);
  if (found !== undefined) return found;
  found = { lanes: new Map(), links: new Map() };
  for (const lane of g.tramLanes) {
    const list = found.lanes.get(lane.road);
    if (list === undefined) found.lanes.set(lane.road, [lane.lane]);
    else list.push(lane.lane);
  }
  for (const link of g.tramLinks) {
    const list = found.links.get(link.a.road);
    if (list === undefined) found.links.set(link.a.road, [link]);
    else list.push(link);
  }
  trams.set(g, found);
  return found;
}

// The surfaces `keys` names (road and node keys, as elevation gives them), as a layout has them.
export function surfacesOf(l: Layout, keys: ReadonlySet<string>): Paved[] {
  const { junctions, bends, transitions } = indexFor(l);
  const found: Paved[] = [];
  for (const key of keys) {
    const road = key.startsWith('road:') ? Number(key.slice(5)) : undefined;
    const surface =
      road === undefined
        ? (junctions.get(key) ?? bends.get(key) ?? transitions.get(key))
        : l.streets[road];
    if (surface !== undefined) found.push(surface);
  }
  return found;
}

// A 53-bit hash of numbers, rounded to the centimetre.
class Hash {
  private a = 0x811c9dc5;
  private b = 0x01000193;
  add(n: number): void {
    const v = Math.round(n * 100) | 0;
    this.a = Math.imul(this.a ^ v, 0x01000193);
    this.b = Math.imul(this.b ^ v, 0x5bd1e995) ^ (this.b >>> 13);
  }
  text(s: string): void {
    for (let i = 0; i < s.length; i++) this.add(s.charCodeAt(i) / 100);
  }
  get value(): string {
    return `${(this.a >>> 0).toString(36)}${(this.b >>> 0).toString(36)}`;
  }
}

// Each surface's own heights, by key. A chunk is signed by these rather than by the height field,
// whose lookups are cached by the millimetre: what it gives for a point can depend on which point
// near it was looked up first, and a chunk nothing changed in would be built again.
const ownOf = new WeakMap<Layout, Map<string, Surface>>();
function ownHeights(g: Network, l: Layout): Map<string, Surface> {
  let found = ownOf.get(l);
  if (found === undefined) {
    found = new Map();
    for (const surface of surfaces(g, l).list) {
      if (!found.has(surface.key)) found.set(surface.key, surface);
    }
    ownOf.set(l, found);
  }
  return found;
}

// Everything that shapes a chunk's meshes: its surfaces' outlines, lanes and paint, their heights,
// layers and track, but not road or node numbers, which an edit elsewhere can change.
function signature(g: Network, l: Layout, chunk: Chunk): string {
  const hash = new Hash();
  const raised = g.terrain !== undefined || g.nodes.some((node) => (node.h ?? 0) !== 0);
  const heights = ownHeights(g, l);
  const { junctions, bends, transitions, crossings } = indexFor(l);
  const { lanes: tramLanes, links: tramLinks } = tramsFor(g);
  const points = (list: readonly Point[]): void => {
    hash.add(list.length);
    for (const { x, y } of list) {
      hash.add(x);
      hash.add(y);
    }
  };
  const rows = (list: readonly Station[]): void => {
    hash.add(list.length);
    for (const { p, dir } of list) {
      hash.add(p.x);
      hash.add(p.y);
      hash.add(dir.x);
      hash.add(dir.y);
    }
  };
  for (const key of chunk.keys) {
    const layer = l.layers.get(key) ?? 0;
    hash.add(layer);
    const road = key.startsWith('road:') ? Number(key.slice(5)) : undefined;
    const bend = bends.get(key);
    const transition = transitions.get(key);
    const surface =
      road === undefined ? (bend ?? transition ?? junctions.get(key)) : l.streets[road];
    if (surface === undefined) continue;
    points(surface.pavement);
    points(surface.asphalt);
    for (const kerb of surface.kerbs) points(kerb);
    const lanes = road === undefined ? (bend ?? transition) : l.streets[road];
    if (lanes !== undefined) {
      rows(lanes.rows);
      hash.add(lanes.phase);
      hash.add(lanes.reverse ? 1 : 0);
    }
    if (bend !== undefined) hash.text(bend.type);
    if (transition !== undefined) {
      hash.text(transition.types.join());
    }
    const own = raised ? heights.get(key) : undefined;
    if (own?.rows === undefined) {
      if (own !== undefined) for (const p of surface.pavement) hash.add(heightOn(own, p));
    } else {
      for (const { s } of own.rows) hash.add(own.height(s));
    }
    if (road === undefined) continue;
    const info = g.roads[road];
    if (info !== undefined) hash.text(info.type);
    for (const lane of tramLanes.get(road) ?? []) hash.add(lane);
    for (const p of crossings.get(road) ?? []) points([p]);
    for (const link of tramLinks.get(road) ?? []) {
      const connection = l.trackConnections.get(link);
      if (connection !== undefined) rows(connection.rows);
    }
  }
  return hash.value;
}

// Where two builds' chunks differ (see ChunkedRoads.areas): a box for each cell with a chunk
// built or gone, round both.
export function changedAreas(was: ReadonlyMap<string, Box>, now: ReadonlyMap<string, Box>): Box[] {
  const cells = new Map<string, Box>();
  const add = (key: string, box: Box): void => {
    const cell = key.slice(0, key.indexOf('|'));
    const other = cells.get(cell);
    cells.set(
      cell,
      other === undefined
        ? box
        : {
            minX: Math.min(other.minX, box.minX),
            maxX: Math.max(other.maxX, box.maxX),
            minY: Math.min(other.minY, box.minY),
            maxY: Math.max(other.maxY, box.maxY),
          },
    );
  };
  for (const [key, box] of now) if (!was.has(key)) add(key, box);
  for (const [key, box] of was) if (!now.has(key)) add(key, box);
  return [...cells.values()];
}

// A chunk's name: its cell, then everything that shapes its meshes. Two chunks with one key have
// the same meshes.
const keyOf = (g: Network, l: Layout, cell: string, chunk: Chunk): string =>
  `${cell}|${g.terrain === undefined ? 'flat' : 'hills'}|${signature(g, l, chunk)}`;

// The middle of a cell, in map metres.
export function cellCentre(cell: string): Point {
  const [x = 0, y = 0] = cell.split(',').map(Number);
  return { x: (x + 0.5) * chunkSize, y: (y + 0.5) * chunkSize };
}

// The key and meshes of one cell's chunk, or undefined when the layout has nothing there.
export function chunkPieces(
  g: Network,
  l: Layout,
  cell: string,
): { key: string; pieces: RoadPiece[] } | undefined {
  const chunk = chunksFor(l).get(cell);
  if (chunk === undefined) return undefined;
  return { key: keyOf(g, l, cell, chunk), pieces: roadPieces(chunkCoats(g, l, chunk)) };
}

// Builds chunks somewhere else (see pool.ts): asked for a network's cells, nearest first, it hands
// back each one's key and meshes as they come, or nothing for a cell it failed to build. A new ask
// replaces the cells still waiting.
export interface ChunkSource {
  request(
    g: Network,
    cells: readonly string[],
    done: (cell: string, built?: { key: string; pieces: RoadPiece[] }) => void,
  ): void;
}

// The road meshes of a network, chunk by chunk. A rebuild keeps every chunk whose key is the same
// as before, so an edit costs the chunks it touches, not the whole map. With a source, the others
// are built there and put in as they come: a cell keeps its old meshes until its new ones arrive,
// and meshes that arrive for a key no longer wanted, from a network since edited, are dropped.
export class ChunkedRoads {
  readonly group = new THREE.Group();
  // The meshes in each cell, and the key they were built for.
  private readonly shown = new Map<string, { key: string; meshes: RoadMeshes }>();
  // The key each cell should have now, and its chunk's box by key.
  private wanted = new Map<string, string>();
  private bounds = new Map<string, Box>();
  private dim = 0;
  private last: { g: Network; l: Layout } | undefined;
  private readonly source: ChunkSource | undefined;
  private readonly changed: () => void;

  // `changed` is called when chunks from the source are put in.
  constructor(source?: ChunkSource, changed: () => void = () => undefined) {
    this.source = source;
    this.changed = changed;
  }

  // The box of each chunk wanted, by its key: two builds' differ where they differ.
  get areas(): ReadonlyMap<string, Box> {
    return this.bounds;
  }

  // How many cells still show meshes other than the ones wanted, or none.
  get waiting(): number {
    let count = 0;
    for (const [cell, key] of this.wanted) if (this.shown.get(cell)?.key !== key) count++;
    return count;
  }

  set fade(amount: number) {
    this.dim = amount;
    for (const { meshes } of this.shown.values()) meshes.fade = amount;
  }

  build(g: Network, l: Layout): void {
    if (this.last?.g === g && this.last.l === l) return;
    this.last = { g, l };
    this.wanted = new Map();
    this.bounds = new Map();
    const missing: string[] = [];
    for (const [cell, chunk] of chunksFor(l)) {
      const key = keyOf(g, l, cell, chunk);
      this.wanted.set(cell, key);
      this.bounds.set(key, chunk.bounds);
      if (this.shown.get(cell)?.key !== key) missing.push(cell);
    }
    for (const [cell, { meshes }] of this.shown) {
      if (!this.wanted.has(cell)) {
        meshes.build([]);
        this.group.remove(meshes.group);
        this.shown.delete(cell);
      }
    }
    if (this.source === undefined) {
      for (const cell of missing) {
        const chunk = chunkPieces(g, l, cell);
        if (chunk !== undefined) this.put(cell, chunk.key, chunk.pieces);
      }
    } else {
      this.source.request(g, missing, (cell, built) => {
        // A cell the source failed at, or built from a layout other than the page's, is built
        // here, if the network is still the one shown. Anything else is stale and dropped.
        const current = this.last?.g === g ? this.last.l : undefined;
        const chunk =
          built !== undefined && (current === undefined || this.wanted.get(cell) === built.key)
            ? built
            : current === undefined
              ? undefined
              : chunkPieces(g, current, cell);
        if (chunk === undefined) return;
        const { key, pieces } = chunk;
        if (this.wanted.get(cell) !== key || this.shown.get(cell)?.key === key) return;
        this.put(cell, key, pieces);
        this.changed();
      });
    }
  }

  private put(cell: string, key: string, pieces: RoadPiece[]): void {
    let shown = this.shown.get(cell);
    if (shown === undefined) {
      shown = { key, meshes: new RoadMeshes() };
      this.shown.set(cell, shown);
      this.group.add(shown.meshes.group);
    }
    shown.key = key;
    shown.meshes.show(pieces);
    shown.meshes.fade = this.dim;
  }
}
