import { beforeAll, describe, expect, test } from 'vitest';
import { createMaterials } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import type { City } from '@neon-transit/core';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { AgentKind, AgentLayer } from './agents.ts';

let city: City;
beforeAll(() => {
  city = testCity(1);
});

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

function frame(x: number, y: number, heading: number) {
  return {
    count: 1,
    x: Float32Array.of(x),
    y: Float32Array.of(y),
    kind: Uint8Array.of(AgentKind.car),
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
});
