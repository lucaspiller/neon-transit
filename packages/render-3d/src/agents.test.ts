import { describe, expect, test } from 'vitest';
import { createMaterials, sferaCubo, vektorEstate } from '@neon-transit/assets';
import { TEST_MAPS } from '@neon-transit/sim';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { InstancedMesh, InterleavedBufferAttribute, Mesh } from 'three/webgpu';
import { AgentKind, AgentLayer } from './agents.ts';
import type { PersonType } from './person.ts';
import { walkerType, walksDog } from './walkers.ts';

const city = TEST_MAPS.grid();

/** How many people a draw has. */
function instances(mesh: Mesh): number {
  return (mesh.geometry as unknown as { instanceCount: number }).instanceCount;
}

/** Four floats of person `n`'s instance data, from the walkers' draw for `type`. */
function person(
  layer: AgentLayer,
  type: PersonType,
  slot: 'crowdPlace' | 'crowdWalk' | 'crowdCoat' | 'crowdShade',
  n: number,
  level = 0,
): number[] {
  const mesh = layer.root.getObjectByName(`walkers-${type}-${String(level)}`) as Mesh;
  const attribute = mesh.geometry.getAttribute(slot) as InterleavedBufferAttribute;
  const from = n * attribute.data.stride + attribute.offset;
  return Array.from(attribute.data.array.slice(from, from + 4));
}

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
  test('traffic draws Sfera Cubo and Vektor Estate from the actual car batches', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    // These looks select slots 3 and 10; slot seeds are the slot number plus one.
    for (const [look, model] of [
      [3, sferaCubo],
      [10, vektorEstate],
    ] as const) {
      layer.setFrame({ ...frame(0, 0, 0), look: Int32Array.of(look) }, 0);
      layer.update(0);
      // Without finishes a car's paint, metal, glass and rubber are one mesh (see carParts).
      const mesh = layer.root.getObjectByName(
        `car-${String(look)}-standard-merged`,
      ) as InstancedMesh;
      expect(mesh.visible).toBe(true);
      expect(mesh.count).toBe(1);
      const expected = model('standard', look + 1, [1, 1, 1]).parts.get('paint');
      expect(expected).toBeDefined();
      const positions = mesh.geometry.getAttribute('position').array;
      const surface = mesh.geometry.getAttribute('surface').array;
      // Paint is surface 0.
      const paint = Array.from(positions).filter((_, k) => surface[Math.floor(k / 3)] === 0);
      expect(paint).toEqual(Array.from(new Float32Array(expected?.positions ?? [])));
    }
    layer.dispose();
  });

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
    // ultra, high, standard, low, lowest.
    expect([10, 75, 150, 250, 400].map(levelAt)).toEqual([0, 1, 2, 3, 4]);
    // Just back inside a band's edge it holds, so a car on the line doesn't flicker.
    expect(levelAt(296)).toBe(4);
    expect(levelAt(240)).toBe(3);
    // Without a camera, the standard level.
    layer.update(0);
    expect(layer.stats.carsByDetail).toEqual([0, 0, 1, 0, 0]);
    layer.dispose();
  });

  test('a car on the 50 m line keeps its level until 2 m past it', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    layer.setFrame(frame(0, 0, 0), 0);
    const levelAt = (distance: number): number => {
      layer.update(0, [distance, 0, 0]);
      return layer.stats.carsByDetail.indexOf(1);
    };
    const walk = [40, 51, 53, 49, 47, 51, 40];
    expect(walk.map(levelAt)).toEqual([0, 0, 1, 1, 0, 0, 0]);
    layer.dispose();
  });

  test("walkers are the city's people: facing their way, one draw per type and level, thinner far off", () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    layer.setFrame(frame(0, 0, Math.PI / 2, AgentKind.walker), 0);
    layer.setFrame(frame(0, 1.4, Math.PI / 2, AgentKind.walker), 100);
    const visible = (): string[] =>
      layer.root
        .getObjectByName('walkers')
        ?.children.filter((child) => child.visible && !child.name.startsWith('walkers-dog'))
        .map((child) => child.name) ?? [];
    layer.update(200, [0, 10, 2]);
    const type = walkerType(0);
    expect(visible()).toEqual([`walkers-${type}-0`]);
    expect(layer.stats.walkers).toBe(1);
    expect(person(layer, type, 'crowdPlace', 0)[3]).toBeCloseTo(Math.PI / 2, 5);
    // Far off, only the far level's draw is submitted.
    layer.update(200, [0, 400, 2]);
    expect(visible()).toEqual([`walkers-${type}-2`]);
    layer.update(200, [0, 120, 2]);
    expect(visible()).toEqual([`walkers-${type}-1`]);
    // Blob shadows by day, one per walker.
    layer.day = true;
    layer.update(200, [0, 400, 2]);
    expect(layer.root.children.filter((c) => c.visible).map((c) => c.name)).toContain(
      'walker-shadows',
    );
    layer.dispose();
  });

  test('a walker turns even when outputs are less than 10 cm apart', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const type = walkerType(0);
    layer.setFrame(frame(0, 0, 0, AgentKind.walker), 0);
    layer.setFrame(frame(0, 0.05, Math.PI / 2, AgentKind.walker), 100);
    layer.update(200, [0, 10, 2]);
    expect(person(layer, type, 'crowdPlace', 0)[3]).toBeCloseTo(Math.PI / 2, 5);
    layer.dispose();
  });

  test("a walker's legs step to the metres they walk, and stop when they do", () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const type = walkerType(0);
    layer.setFrame(frame(0, 0, 0, AgentKind.walker), 0);
    layer.setFrame(frame(1.4, 0, 0, AgentKind.walker), 1000);
    layer.update(1000, [0, 10, 2]);
    const start = person(layer, type, 'crowdWalk', 0)[0] ?? Number.NaN;
    // Half way along the glide, half the metres.
    // The glide takes the smoothed gap between outputs, 370 ms here.
    layer.update(1185, [0, 10, 2]);
    expect((person(layer, type, 'crowdWalk', 0)[0] ?? 0) - start).toBeCloseTo(0.7, 3);
    layer.update(1370, [0, 10, 2]);
    expect((person(layer, type, 'crowdWalk', 0)[0] ?? 0) - start).toBeCloseTo(1.4, 3);
    // Stood still: no more metres, and the stride dies away.
    layer.setFrame(frame(1.4, 0, 0, AgentKind.walker), 2000);
    layer.setFrame(frame(1.4, 0, 0, AgentKind.walker), 3000);
    for (let t = 3000; t <= 4000; t += 100) {
      layer.update(t, [0, 10, 2]);
    }
    expect((person(layer, type, 'crowdWalk', 0)[0] ?? 0) - start).toBeCloseTo(1.4, 3);
    expect(person(layer, type, 'crowdWalk', 0)[1]).toBeCloseTo(0, 3);
    layer.dispose();
  });

  test('settling for a still (update at Infinity) leaves the gait a number', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const type = walkerType(0);
    layer.setFrame(frame(0, 0, 0, AgentKind.walker), 0);
    layer.update(Infinity, [0, 10, 2]);
    layer.update(100, [0, 10, 2]);
    layer.update(Infinity, [0, 10, 2]);
    for (const value of person(layer, type, 'crowdWalk', 0)) {
      expect(Number.isFinite(value)).toBe(true);
    }
    layer.dispose();
  });

  test('a walker near a level boundary stays at their level until well past it', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const type = walkerType(0);
    const level = (): number =>
      [0, 1, 2].find(
        (l) => layer.root.getObjectByName(`walkers-${type}-${String(l)}`)?.visible ?? false,
      ) ?? -1;
    layer.setFrame(frame(0, 0, 0, AgentKind.walker), 0);
    layer.update(0, [0, 100, 2]);
    expect(level()).toBe(1);
    // A hair under the boundary of 70 m, or a hair over: still level 1 (the slack is a few metres).
    layer.update(0, [0, 68, 2]);
    expect(level()).toBe(1);
    layer.update(0, [0, 60, 2]);
    expect(level()).toBe(0);
    layer.update(0, [0, 72, 2]);
    expect(level()).toBe(0);
    layer.update(0, [0, 80, 2]);
    expect(level()).toBe(1);
    layer.dispose();
  });

  test('the marked citizen keeps their own look: the selection marker never recolours them', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const type = walkerType(0);
    layer.setFrame(frame(0, 0, 0, AgentKind.walker), 0);
    layer.update(0, [0, 10, 2]);
    expect(person(layer, type, 'crowdShade', 0)[3]).toBe(0);
    layer.marked = 0;
    layer.update(0, [0, 10, 2]);
    expect(person(layer, type, 'crowdShade', 0)[3]).toBe(0);
    layer.dispose();
  });

  test('walkers sharing a look (no car of their own) are still dressed apart', () => {
    const layer = new AgentLayer(city, createMaterials(), 64);
    const count = 40;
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
    layer.update(0, [60, 10, 2]);
    const coats = new Set<string>();
    const types = new Set<PersonType>();
    for (let id = 100; id < 100 + count; id++) {
      types.add(walkerType(id));
    }
    for (const type of types) {
      const mesh = layer.root.getObjectByName(`walkers-${type}-0`) as Mesh;
      for (let n = 0; n < instances(mesh); n++) {
        coats.add(person(layer, type, 'crowdCoat', n).slice(0, 3).join());
      }
    }
    expect(coats.size).toBeGreaterThan(15);
    expect(types.size).toBeGreaterThan(2);
    layer.dispose();
  });

  test('a citizen with a dog has the dog beside them, trotting on the same metres', () => {
    let id = 0;
    while (!walksDog(id, walkerType(id))) {
      id++;
    }
    const layer = new AgentLayer(city, createMaterials(), 64);
    layer.setFrame({ ...frame(5, 5, 0, AgentKind.walker), id: Int32Array.of(id) }, 0);
    layer.update(0, [0, 10, 2]);
    const type = walkerType(id);
    expect(layer.stats.walkers).toBe(1);
    expect(person(layer, 'dog', 'crowdPlace', 0).slice(0, 2)).toEqual(
      person(layer, type, 'crowdPlace', 0).slice(0, 2),
    );
    expect(person(layer, 'dog', 'crowdWalk', 0)[0]).toBe(person(layer, type, 'crowdWalk', 0)[0]);
    layer.dispose();
  });
});
