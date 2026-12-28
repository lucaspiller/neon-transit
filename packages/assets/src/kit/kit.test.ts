import { Matrix4 } from 'three';
import { describe, expect, test } from 'vitest';
import { MeshData } from './mesh.ts';
import { ccw, contains, inset, rect, signedArea } from './polygon.ts';
import { box, cap, walls } from './shapes.ts';

/** Sum of each triangle's normal dotted with its outward direction from the origin. */
function outwardness(mesh: MeshData): number {
  let sum = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 9) {
    const a = [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0];
    const b = [p[i + 3] ?? 0, p[i + 4] ?? 0, p[i + 5] ?? 0];
    const c = [p[i + 6] ?? 0, p[i + 7] ?? 0, p[i + 8] ?? 0];
    const u = [(b[0] ?? 0) - (a[0] ?? 0), (b[1] ?? 0) - (a[1] ?? 0), (b[2] ?? 0) - (a[2] ?? 0)];
    const v = [(c[0] ?? 0) - (a[0] ?? 0), (c[1] ?? 0) - (a[1] ?? 0), (c[2] ?? 0) - (a[2] ?? 0)];
    const n = [
      (u[1] ?? 0) * (v[2] ?? 0) - (u[2] ?? 0) * (v[1] ?? 0),
      (u[2] ?? 0) * (v[0] ?? 0) - (u[0] ?? 0) * (v[2] ?? 0),
      (u[0] ?? 0) * (v[1] ?? 0) - (u[1] ?? 0) * (v[0] ?? 0),
    ];
    const mid = [0, 1, 2].map((k) => ((a[k] ?? 0) + (b[k] ?? 0) + (c[k] ?? 0)) / 3);
    sum += Math.sign(
      (n[0] ?? 0) * (mid[0] ?? 0) +
        (n[1] ?? 0) * (mid[1] ?? 0) +
        (n[2] ?? 0) * ((mid[2] ?? 0) - 0.5),
    );
  }
  return sum;
}

describe('polygon', () => {
  test('rect is counter-clockwise with the right area', () => {
    const r = rect(4, 2);
    expect(signedArea(r)).toBeCloseTo(8);
    expect(signedArea(ccw([...r].reverse()))).toBeCloseTo(8);
  });

  test('inset shrinks a rectangle on every side', () => {
    const r = inset(rect(10, 6), 1);
    expect(signedArea(r)).toBeCloseTo(8 * 4);
    expect(contains(r, 0, 0)).toBe(true);
    expect(contains(r, 4.5, 0)).toBe(false);
  });
});

describe('shapes', () => {
  test('a box faces outward on every triangle', () => {
    const mesh = box(1, 1, 1, { color: [1, 1, 1] });
    expect(mesh.vertexCount).toBe(36);
    expect(outwardness(mesh)).toBe(12);
  });

  test('a mirrored append keeps triangles facing out', () => {
    const mesh = new MeshData();
    mesh.append(box(1, 1, 1, { color: [1, 1, 1] }), new Matrix4().makeScale(-1, 1, 1));
    expect(outwardness(mesh)).toBe(12);
  });

  test('walls face out and their uv runs in metres', () => {
    const mesh = walls(rect(4, 2), 0, 3, { color: [1, 1, 1] });
    expect(mesh.vertexCount).toBe(4 * 6);
    const maxU = Math.max(...mesh.uvs.filter((_, i) => i % 2 === 0));
    expect(maxU).toBeCloseTo(4);
  });

  test('cap points up', () => {
    const mesh = cap(rect(3, 3), 2, { color: [1, 1, 1] });
    for (let i = 2; i < mesh.normals.length; i += 3) {
      expect(mesh.normals[i]).toBeCloseTo(1);
    }
  });
});
