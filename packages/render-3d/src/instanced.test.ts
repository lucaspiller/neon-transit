import { BoxGeometry, MeshBasicMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { instancedMesh } from './instanced.ts';

describe('instancedMesh', () => {
  const geometry = new BoxGeometry();
  const material = new MeshBasicMaterial();

  it('draws the count asked for out of a buffer too big for a uniform buffer', () => {
    const mesh = instancedMesh(geometry, material, 40);
    expect(mesh.count).toBe(40);
    // three keeps up to 1024 64-byte matrices in a uniform buffer and rewrites it on every draw.
    expect(mesh.instanceMatrix.count).toBeGreaterThan(1024);
  });

  it('keeps a big group as it is', () => {
    const mesh = instancedMesh(geometry, material, 5000);
    expect(mesh.count).toBe(5000);
    expect(mesh.instanceMatrix.count).toBe(5000);
  });
});
