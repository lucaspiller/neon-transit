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
import { changedAreas, ChunkedRoads } from './chunks.ts';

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
});
