import { describe, expect, test } from 'vitest';
import { busModel, createMaterials } from '@neon-transit/assets';
import { TEST_MAPS } from '@neon-transit/sim';
import { Matrix4, Vector3 } from 'three';
import { InstancedMesh } from 'three/webgpu';
import type { TransitFrame } from './transit.ts';
import { TransitLayer } from './transit.ts';

const city = TEST_MAPS.grid();
const LINE = { id: 0, colour: 0xff2bd6, buses: 1, edges: new Int32Array([0]) };

/** One bus of line 0 at (x, y) facing +x, standing at a stop or not. */
function frame(dwelling: boolean, x = 100, y = 100): TransitFrame {
  return {
    transit: { version: 1, stops: [], lines: [LINE] },
    stopWaiting: new Uint16Array(0),
    busCount: 1,
    busId: Int32Array.of(1),
    busX: Float32Array.of(x),
    busY: Float32Array.of(y),
    busZ: Float32Array.of(0),
    busHeading: Float32Array.of(0),
    busLine: Int32Array.of(0),
    busDwelling: Uint8Array.of(dwelling ? 1 : 0),
  };
}

/** Every level's mesh ending in `suffix`. */
function meshes(layer: TransitLayer, suffix: string): InstancedMesh[] {
  return layer.root.children.filter(
    (child): child is InstancedMesh =>
      child.name.endsWith(suffix) && child instanceof InstancedMesh,
  );
}

/** How many of a mesh are drawn, over every level's fleet. */
function drawn(layer: TransitLayer, suffix: string): number {
  return meshes(layer, suffix).reduce((n, m) => n + m.count, 0);
}

/** Where each drawn leaf is, city space, over every level's fleet. */
function leaves(layer: TransitLayer): Vector3[] {
  const m = new Matrix4();
  return meshes(layer, '-leaf-rubber').flatMap((leaf) =>
    Array.from({ length: leaf.count }, (_, i) => {
      leaf.getMatrixAt(i, m);
      return new Vector3().setFromMatrixPosition(m);
    }),
  );
}

describe('bus doors', () => {
  const model = busModel({ seed: 11, lineColor: LINE.colour, length: 12, doors: 2 });
  const doors = model.doorways.length;

  test('open while the bus stands at a stop, and shut again when it leaves', () => {
    const layer = new TransitLayer(city, createMaterials());
    layer.set(frame(false), 0);
    layer.update(16);
    const shut = leaves(layer);
    expect(shut).toHaveLength(2 * doors);
    // Shut, each leaf covers half its doorway, just outside the right side.
    for (const p of shut) {
      expect(p.y).toBeLessThan(100 - model.halfWidth);
      expect(p.y).toBeGreaterThan(100 - model.halfWidth - 0.1);
    }

    layer.set(frame(true), 100);
    for (let t = 116; t < 3000; t += 100) {
      layer.update(t);
    }
    const open = leaves(layer);
    // Open, the leaves have stepped out and slid apart by about half a doorway each.
    for (let i = 0; i < open.length; i++) {
      const a = open[i] ?? new Vector3();
      const b = shut[i] ?? new Vector3();
      expect(Math.abs(a.x - b.x)).toBeGreaterThan(0.5);
      expect(a.y).toBeLessThan(b.y - 0.05);
    }

    layer.set(frame(false), 3000);
    for (let t = 3016; t < 6000; t += 100) {
      layer.update(t);
    }
    const again = leaves(layer);
    for (let i = 0; i < again.length; i++) {
      expect(again[i]?.distanceTo(shut[i] ?? new Vector3())).toBeLessThan(1e-4);
    }
    layer.dispose();
  });

  test('shows the interior only near the camera and while the doors are open', () => {
    const layer = new TransitLayer(city, createMaterials());
    layer.set(frame(true), 0);
    layer.update(16, [100, 90, 3]);
    expect(drawn(layer, '-interior-metal')).toBe(1);
    layer.update(32, [100, 900, 3]);
    expect(drawn(layer, '-interior-metal')).toBe(0);

    layer.set(frame(false), 100);
    for (let t = 116; t < 3000; t += 100) {
      layer.update(t, [100, 90, 3]);
    }
    expect(drawn(layer, '-interior-metal')).toBe(0);
    layer.dispose();
  });
});

describe('bus detail levels', () => {
  /** The level the one bus is drawn at, with the camera `d` metres from it. */
  function levelAt(layer: TransitLayer, d: number, t: number): string[] {
    layer.update(t, [100, 100 + d, 0]);
    return ['ultra', 'high', 'standard', 'low', 'lowest'].filter(
      (level) => drawn(layer, `bus-${level}-0-hazard`) > 0,
    );
  }

  test('each level by distance, as the generators set out', () => {
    for (const [d, level] of [
      [10, 'ultra'],
      [50, 'high'],
      [120, 'standard'],
      [250, 'low'],
      [400, 'lowest'],
    ] as const) {
      const layer = new TransitLayer(city, createMaterials());
      layer.set(frame(false), 0);
      expect(levelAt(layer, d, 16), `${String(d)} m`).toEqual([level]);
      layer.dispose();
    }
  });

  test('a bus on the line between two levels keeps its level until past the slack', () => {
    const layer = new TransitLayer(city, createMaterials());
    layer.set(frame(false), 0);
    const walk = [10, 51, 53, 49, 47, 103, 105, 108, 96, 93].map((d, i) =>
      levelAt(layer, d, 16 * (i + 1)),
    );
    expect(walk.flat()).toEqual([
      'ultra',
      'ultra',
      'high',
      'high',
      'ultra',
      'high',
      'high',
      'standard',
      'standard',
      'high',
    ]);
    layer.dispose();
  });
});

describe('depot tool rings', () => {
  test('lit lots and the ghost still hide after the city was edited under them', () => {
    const layer = new TransitLayer(city, createMaterials());
    const named = (name: string) => layer.root.getObjectByName(name);
    layer.setDepotOpen([0, 1]);
    layer.setDepotGhost({ lots: [0] });
    expect(named('depot-open')).toBeDefined();
    layer.setCity(city);
    layer.setDepotOpen(undefined);
    layer.setDepotGhost(undefined);
    expect(named('depot-open')).toBeUndefined();
    expect(named('depot-ghost')).toBeUndefined();
    layer.dispose();
  });
});

describe('bus brake lights', () => {
  test('light when slowing and stopped, then go out as the bus pulls away', () => {
    const layer = new TransitLayer(city, createMaterials());
    const set = (x: number, tick: number) => {
      layer.set({ ...frame(false, x), tick }, tick * 1000);
    };
    const brake = () => {
      const glow = meshes(layer, '-glow').find((m) => m.count > 0);
      return glow?.geometry.getAttribute('carSignal').getX(0);
    };
    set(100, 0);
    // Every detail carries both ordinary glow and tail roles through to the GPU geometry.
    for (const glow of meshes(layer, '-glow').filter((m) => m.geometry.hasAttribute('carSignal'))) {
      const roles = glow.geometry.getAttribute('facade');
      const values = Array.from({ length: roles.count }, (_, i) => roles.getX(i));
      expect(values).toContain(0);
      expect(values).toContain(2);
    }
    set(110, 1);
    set(120, 2);
    expect(brake()).toBe(0);
    set(125, 3);
    expect(brake()).toBe(1);
    set(125, 4);
    expect(brake()).toBe(1);
    set(135, 5);
    expect(brake()).toBe(0);
    layer.dispose();
  });
});
