import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { example } from '@neon-transit/roadlab/demo.ts';
import { draw, drawGraph, layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import { add, point, required } from '@neon-transit/roadlab/math.ts';
import { addRoad, moveNode } from '@neon-transit/roadlab/network.ts';
import { coatLevel, coatRegion, elevated, slab } from '@neon-transit/roadlab/roads3d.ts';
import { hills } from '@neon-transit/roadlab/terrain.ts';
import { GroundMesh } from '@neon-transit/roadlab/terrain3d.ts';
import { changedAreas, ChunkedRoads } from './chunks.ts';
import { OverlayLayer, type Scene3D } from './scene3d.ts';

// Budgets for the editor's hot paths, on the example with a steep slip off the bridge. Vertex
// counts are exact, so they catch a mesh that grows; times are about twice what they take now,
// so they catch a path that gets several times slower without failing on a busy machine. A
// budget missed under a burst of load is retried; a real slowdown misses every try.
const graph = addRoad(
  example(),
  { p: point(-20, 80), node: 10 },
  { p: point(-50, 60), h: 3 },
  'slip',
);
const result = layout(graph);

// The fastest of a few runs: the least disturbed by the rest of the machine.
function fastest(run: () => void, times = 5): number {
  run();
  let best = Infinity;
  for (let i = 0; i < times; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// The road meshes as the editor builds them: each layer's coats on that layer's heights.
function meshes(): number {
  let vertices = 0;
  for (const level of layers(result)) {
    const own = result.layers.size > 0 ? level : undefined;
    const height = elevation(graph, result, own ?? -1);
    for (const coat of draw(graph, result, own)) {
      const { level: at, zone } = elevated(coatLevel(coat, 0), height);
      vertices += slab(coatRegion(coat), at, zone).positions.length / 3;
    }
  }
  return vertices;
}

describe('performance', { retry: 2 }, () => {
  it('lays out the network quickly', () => {
    expect(fastest(() => layout(graph))).toBeLessThan(10);
  });

  it('keeps the road meshes small', () => {
    expect(meshes()).toBeLessThan(480_000);
  });

  it('builds the road meshes quickly', () => {
    // Fresh layouts, so the height field's own caches start empty as after an edit.
    const time = fastest(() => {
      const fresh = layout(graph);
      for (const level of layers(fresh)) {
        const own = fresh.layers.size > 0 ? level : undefined;
        const height = elevation(graph, fresh, own ?? -1);
        for (const coat of draw(graph, fresh, own)) {
          const { level: at, zone } = elevated(coatLevel(coat, 0), height);
          slab(coatRegion(coat), at, zone);
        }
      }
    }, 3);
    expect(time).toBeLessThan(450);
  });

  it('looks up heights quickly', () => {
    const time = fastest(() => {
      // A fresh field each run, so no lookup is cached.
      const lift = elevation(graph, layout(graph));
      for (let i = 0; i < 50_000; i++) lift.at(point((i % 250) - 125, i / 250 - 120));
    }, 3);
    expect(time).toBeLessThan(60);
  });

  it('builds the graph overlay quickly', () => {
    const owner = {
      scene: new THREE.Scene(),
      view: { center: point(0, 0), zoom: 4, yaw: 0, pitch: 0 },
      render: () => undefined,
    } as unknown as Scene3D;
    const marks = drawGraph(graph, result, 'overlay', 4, false).filter(
      (mark) => mark.kind !== 'text',
    );
    // A new layer each run: a layer keeps the marks it built.
    const build = (): OverlayLayer => {
      const overlay = new OverlayLayer(owner, 1_000_000);
      overlay.height = elevation(graph, result).at;
      overlay.marks = marks;
      return overlay;
    };
    const fresh = fastest(build);
    expect(fresh).toBeLessThan(20);
    // After moving a node, only the marks it moved are built again: the two builds of an edit,
    // there and back, take well under the time of building everything once.
    const overlay = build();
    const moved = moveNode(graph, 0, add(required(graph.nodes[0]), point(4, 3)));
    const next = layout(moved);
    const after = drawGraph(moved, next, 'overlay', 4, false).filter(
      (mark) => mark.kind !== 'text',
    );
    const [here, there] = [elevation(graph, result).at, elevation(moved, next).at];
    const edit = fastest(() => {
      overlay.height = here;
      overlay.marks = marks;
      overlay.height = there;
      overlay.marks = after;
    });
    expect(edit).toBeLessThan(fresh / 2);
  });

  it('earthworks the ground again only round an edit', () => {
    // The example on hills, its first node moved a few metres.
    const before = { ...graph, terrain: hills() };
    const after = moveNode(before, 0, add(required(before.nodes[0]), point(4, 3)));
    const [first, next] = [layout(before), layout(after)];
    const base = new ChunkedRoads();
    base.build(before, first);
    const was = base.areas;
    base.build(after, next);
    const changed = changedAreas(was, base.areas);
    const fields = layers(next).map((level) =>
      elevation(after, next, next.layers.size > 0 ? level : -1),
    );
    const paved = [...next.streets, ...next.junctions, ...next.bends, ...next.transitions].map(
      ({ pavement }) => pavement,
    );
    const ground = new GroundMesh();
    // About 3 ms against 12 ms for all of it; timed against the whole ground, as both slow down
    // alike when the machine is busy.
    const whole = fastest(() => {
      ground.build(after.terrain, fields, paved);
    });
    const edit = fastest(() => {
      ground.build(after.terrain, fields, paved, changed);
    });
    expect(edit).toBeLessThan(whole / 2);
  });
});
