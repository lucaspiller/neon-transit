import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { example } from '@neon-transit/roadlab/demo.ts';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import { add, point, required } from '@neon-transit/roadlab/math.ts';
import { moveNode } from '@neon-transit/roadlab/network.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { hills } from '@neon-transit/roadlab/terrain.ts';
import { GroundMesh } from '@neon-transit/roadlab/terrain3d.ts';
import { changedAreas, chunkPieces, ChunkedRoads } from './chunks.ts';
import type { ChunkSource } from './chunks.ts';

const isMesh = (object: THREE.Object3D): object is THREE.Mesh => object instanceof THREE.Mesh;

// The ground as the editor builds it, round the chunks `changed` names or all of it.
function earthwork(
  mesh: GroundMesh,
  g: Network,
  l: Layout,
  changed?: ReturnType<typeof changedAreas>,
): void {
  mesh.build(
    g.terrain,
    layers(l).map((level) => elevation(g, l, l.layers.size > 0 ? level : -1)),
    [...l.streets, ...l.junctions, ...l.bends, ...l.transitions].map(({ pavement }) => pavement),
    changed,
  );
}

// Each tile's vertices, colours and triangles, in the order of the tiles' first vertices.
function tiles(mesh: GroundMesh): number[][][] {
  const found: number[][][] = [];
  for (const child of mesh.group.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const geometry = (child as THREE.Mesh).geometry;
    found.push([
      [...required(geometry.getAttribute('position')).array],
      [...required(geometry.getAttribute('color')).array],
      [...required(geometry.getIndex()).array],
    ]);
  }
  const first = (tile: number[][], k: number): number => required(required(tile[0])[k]);
  return found.sort((a, b) => first(a, 0) - first(b, 0) || first(a, 2) - first(b, 2));
}

describe('chunks', () => {
  it('rebuilds the ground round an edit the same as all of it', () => {
    const before = { ...example(), terrain: hills() };
    const first = layout(before);
    const base = new ChunkedRoads();
    base.build(before, first);
    const was = base.areas;
    const ground = new GroundMesh();
    earthwork(ground, before, first);
    const kept = new Set(ground.group.children);

    const after = moveNode(before, 0, add(required(before.nodes[0]), point(4, 3)));
    const next = layout(after);
    base.build(after, next);
    const changed = changedAreas(was, base.areas);
    expect(changed.length).toBeGreaterThan(0);
    earthwork(ground, after, next, changed);
    const whole = new GroundMesh();
    earthwork(whole, after, next);

    // Only some tiles are built again, and the ground is the same to the bit.
    const same = ground.group.children.filter((tile) => kept.has(tile)).length;
    expect(same).toBeGreaterThan(0);
    expect(same).toBeLessThan(ground.group.children.length);
    expect(tiles(ground)).toEqual(tiles(whole));
  });

  it('puts in only the chunks of the network shown, whatever order they come in', () => {
    const before = { ...example(), terrain: hills() };
    const after = moveNode(before, 0, add(required(before.nodes[0]), point(4, 3)));
    const [first, next] = [layout(before), layout(after)];
    const asked: { cells: string[]; done: Parameters<ChunkSource['request']>[2] }[] = [];
    const base = new ChunkedRoads({
      request: (_, cells, done) => asked.push({ cells: [...cells], done }),
    });
    base.build(before, first);
    const load = required(asked[0]);
    expect(load.cells.length).toBeGreaterThan(2);
    expect(base.waiting).toBe(load.cells.length);

    // Half the city comes in, then the node is moved while the rest is still on its way.
    for (const cell of load.cells.slice(0, load.cells.length / 2)) {
      load.done(cell, chunkPieces(before, first, cell));
    }
    base.build(after, next);
    const edit = required(asked[1]);
    expect(edit.cells.length).toBeGreaterThan(1);
    // The move's own chunks come in, but one fails and one comes from a layout other than the
    // page's: both are built on the page.
    const [failed, wrong, ...rest] = edit.cells;
    for (const cell of rest) edit.done(cell, chunkPieces(after, next, cell));
    edit.done(required(failed));
    edit.done(required(wrong), chunkPieces(before, first, required(wrong)));
    // Then the rest of the first ask arrives, built for the network before the move: only the
    // chunks the move didn't change may go in, and none of those it did may come back.
    for (const cell of load.cells) load.done(cell, chunkPieces(before, first, cell));
    load.done(required(failed));
    expect(base.waiting).toBe(0);

    // The same meshes as building the moved network in one go.
    const whole = new ChunkedRoads();
    whole.build(after, next);
    const sizes = (roads: ChunkedRoads): number[] =>
      roads.group.children
        .flatMap((chunk) => chunk.children)
        .filter(isMesh)
        .map((mesh) => required(mesh.geometry.getAttribute('position')).count)
        .sort((a, b) => a - b);
    expect(sizes(base)).toEqual(sizes(whole));
  });
});
