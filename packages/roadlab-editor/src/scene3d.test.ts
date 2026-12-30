import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { example } from '@neon-transit/roadlab/demo.ts';
import { drawGraph } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { layout } from '@neon-transit/roadlab/geometry.ts';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import { add, point, required } from '@neon-transit/roadlab/math.ts';
import { moveNode } from '@neon-transit/roadlab/network.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { hills } from '@neon-transit/roadlab/terrain.ts';
import { OverlayLayer, type Scene3D } from './scene3d.ts';

const owner = {
  scene: new THREE.Scene(),
  view: { center: point(0, 0), zoom: 4, yaw: 0, pitch: 0 },
  render: () => undefined,
} as unknown as Scene3D;

// The graph overlay of a network, without labels, which need a canvas.
function paint(overlay: OverlayLayer, g: Network, l: Layout): void {
  overlay.height = elevation(g, l).at;
  overlay.marks = drawGraph(g, l, 'overlay', 4, true).filter((mark) => mark.kind !== 'text');
}

const isMesh = (object: THREE.Object3D): object is THREE.Mesh => object instanceof THREE.Mesh;

// Each mesh as drawn: its vertices, where it sits and its place in the draw order.
function drawn(overlay: OverlayLayer): [number[], ...unknown[]][] {
  return overlay.group.children.map((child) => {
    if (!isMesh(child)) throw new Error('not a mesh');
    const mesh = child;
    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    return [
      [...(position?.array ?? [])],
      mesh.position.toArray(),
      mesh.renderOrder,
      (mesh.material as THREE.MeshBasicMaterial).id,
    ];
  });
}

describe('overlay layer', () => {
  it('draws the marks after an edit the same as a layer drawing them afresh', () => {
    const before = { ...example(), terrain: hills() };
    const after = moveNode(before, 0, add(required(before.nodes[0]), point(4, 3)));
    const kept = new OverlayLayer(owner, 1_000_000);
    paint(kept, before, layout(before));
    const first = new Set(kept.group.children);
    const next = layout(after);
    paint(kept, after, next);
    const fresh = new OverlayLayer(owner, 1_000_000);
    paint(fresh, after, next);

    // Some meshes are kept and some built again, and they draw the same.
    const same = kept.group.children.filter((mesh) => first.has(mesh)).length;
    expect(same).toBeGreaterThan(0);
    expect(same).toBeLessThan(kept.group.children.length);
    const [a, b] = [drawn(kept), drawn(fresh)];
    expect(a.map(([, ...rest]) => rest)).toEqual(b.map(([, ...rest]) => rest));
    // Kept meshes may sit up to a centimetre off the heights now under them.
    for (const [i, [vertices]] of a.entries()) {
      const fresh = required(b[i])[0];
      expect(vertices.length).toBe(fresh.length);
      for (const [k, v] of vertices.entries())
        expect(Math.abs(v - required(fresh[k]))).toBeLessThan(0.01);
    }
  });
});
