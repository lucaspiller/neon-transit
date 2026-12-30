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

function mesh(layer: TransitLayer, suffix: string): InstancedMesh {
  for (const child of layer.root.children) {
    if (child.name.endsWith(suffix) && child instanceof InstancedMesh) {
      return child as InstancedMesh;
    }
  }
  throw new Error(`no ${suffix}`);
}

/** Where each drawn leaf is, city space. */
function leaves(layer: TransitLayer): Vector3[] {
  const leaf = mesh(layer, '-leaf-rubber');
  const m = new Matrix4();
  return Array.from({ length: leaf.count }, (_, i) => {
    leaf.getMatrixAt(i, m);
    return new Vector3().setFromMatrixPosition(m);
  });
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
    expect(mesh(layer, '-interior-metal').count).toBe(1);
    layer.update(32, [100, 900, 3]);
    expect(mesh(layer, '-interior-metal').count).toBe(0);

    layer.set(frame(false), 100);
    for (let t = 116; t < 3000; t += 100) {
      layer.update(t, [100, 90, 3]);
    }
    expect(mesh(layer, '-interior-metal').count).toBe(0);
    layer.dispose();
  });
});
