import { describe, expect, test } from 'vitest';
import { createMaterials, Random } from '@neon-transit/assets';
import { TEST_MAPS } from '@neon-transit/sim';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { BufferGeometry } from 'three/webgpu';
import { InstancedMesh } from 'three/webgpu';
import { AgentKind, AgentLayer } from './agents.ts';
import { MODEL_HEIGHT, personLooks } from './person.ts';

const city = TEST_MAPS.grid();

/** Where the one car is drawn, city space, and the way it faces (radians). */
function drawn(layer: AgentLayer): { x: number; y: number; h: number } {
  const mesh = layer.root.children.find((child) => 'instanceMatrix' in child && child.visible);
  if (mesh === undefined || !('instanceMatrix' in mesh)) {
    throw new Error('no instanced mesh');
  }
  const m = new Matrix4().fromArray(
    (mesh as { instanceMatrix: { array: ArrayLike<number> } }).instanceMatrix.array,
  );
  const p = new Vector3();
  const q = new Quaternion();
  m.decompose(p, q, new Vector3());
  const forward = new Vector3(1, 0, 0).applyQuaternion(q);
  return { x: p.x, y: p.y, h: Math.atan2(forward.y, forward.x) };
}

function frame(x: number, y: number, heading: number, kind: number = AgentKind.car) {
  return {
    count: 1,
    x: Float32Array.of(x),
    y: Float32Array.of(y),
    kind: Uint8Array.of(kind),
    id: Int32Array.of(0),
    z: Float32Array.of(0),
    heading: Float32Array.of(heading),
  };
}

describe('AgentLayer', () => {
  test('a car turning between outputs curves through the corner, facing along the curve', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    // East along y = 0, then the next output is 10 m north of a corner at (10, 0).
    layer.setFrame(frame(0, 0, 0), 0);
    layer.setFrame(frame(0.5, 0, 0), 100);
    layer.setFrame(frame(10, 10, Math.PI / 2), 200);
    layer.update(250);
    const mid = drawn(layer);
    expect(mid.h).toBeGreaterThan(0.3);
    expect(mid.h).toBeLessThan(Math.PI / 2 - 0.3);
    // Outside the straight chord, toward the corner.
    expect(mid.x - mid.y).toBeGreaterThan(1);
    layer.update(300);
    expect(drawn(layer).h).toBeCloseTo(Math.PI / 2, 3);
    layer.dispose();
  });

  test('a car is drawn at the detail level for its distance from the camera', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    layer.setFrame(frame(0, 0, 0), 0);
    const levelAt = (distance: number): number => {
      layer.update(0, [distance, 0, 0]);
      return layer.stats.carsByDetail.indexOf(1);
    };
    expect(levelAt(5)).toBe(0);
    expect(levelAt(150)).toBe(1);
    expect(levelAt(250)).toBe(2);
    expect(levelAt(800)).toBe(3);
    // Just back inside a band's edge it holds, so a car on the line doesn't flicker.
    expect(levelAt(296)).toBe(3);
    expect(levelAt(240)).toBe(2);
    // Without a camera, the standard level.
    layer.update(0);
    expect(layer.stats.carsByDetail).toEqual([0, 1, 0, 0]);
    layer.dispose();
  });

  test("walkers are the station's people: facing their way, dressed by their look, simpler far off", () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    layer.setFrame(frame(0, 0, Math.PI / 2, AgentKind.walker), 0);
    layer.setFrame(frame(0, 1.4, Math.PI / 2, AgentKind.walker), 100);
    const visible = (): string[] =>
      layer.root.children.filter((child) => child.visible).map((child) => child.name);
    layer.update(200, [0, 10, 2]);
    expect(visible()).toEqual(['walkers-near']);
    expect(layer.stats.walkers).toBe(1);
    expect(drawn(layer).h).toBeCloseTo(Math.PI / 2, 3);
    const near = layer.root.getObjectByName('walkers-near');
    if (!(near instanceof InstancedMesh)) {
      throw new Error('no near walkers');
    }
    const geometry = near.geometry as BufferGeometry;
    const looks = geometry.getAttribute('personLooks').array;
    const person = personLooks(new Random(0));
    expect(Array.from(looks).slice(0, 4)).toEqual(
      [...person.coat, person.height / MODEL_HEIGHT].map((v) => Math.fround(v)),
    );
    layer.update(200, [0, 400, 2]);
    expect(visible()).toEqual(['walkers-far']);
    // Blob shadows by day, one per walker whatever its level.
    layer.day = true;
    layer.update(200, [0, 400, 2]);
    expect(visible()).toEqual(['walkers-far', 'walker-shadows']);
    layer.dispose();
  });

  test('walkers sharing a look (no car of their own) are still dressed apart', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const count = 12;
    layer.setFrame(
      {
        count,
        x: Float32Array.from({ length: count }, (_, i) => i * 3),
        y: new Float32Array(count),
        kind: new Uint8Array(count).fill(AgentKind.walker),
        id: Int32Array.from({ length: count }, (_, i) => 100 + i),
        z: new Float32Array(count),
        look: new Int32Array(count).fill(7),
      },
      0,
    );
    layer.update(0, [0, 10, 2]);
    const near = layer.root.getObjectByName('walkers-near');
    if (!(near instanceof InstancedMesh)) {
      throw new Error('no near walkers');
    }
    const looks = Array.from((near.geometry as BufferGeometry).getAttribute('personLooks').array);
    const coats = new Set<string>();
    const heights = new Set<number>();
    for (let n = 0; n < count; n++) {
      coats.add(looks.slice(n * 4, n * 4 + 3).join());
      heights.add(looks[n * 4 + 3] ?? 0);
    }
    expect(coats.size).toBeGreaterThan(6);
    expect(heights.size).toBe(count);
    layer.dispose();
  });
});
