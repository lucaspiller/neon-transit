import { Mesh } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CASTER_KINDS, knobs, markCaster, setCaster } from './perf-knobs.ts';

describe('perf knobs', () => {
  it('start as shipped: everything on, 4096, three PCF, every caster', () => {
    expect(knobs.shadows).toBe('on');
    expect(knobs.map).toBe(4096);
    expect(knobs.taps).toBe(5);
    expect(knobs.ao).toBe(true);
    expect([...knobs.casters]).toEqual([...CASTER_KINDS]);
  });

  it('leave a mesh that does not cast alone, and switch one that does by kind', () => {
    const quiet = new Mesh();
    markCaster(quiet, 'forest');
    expect(quiet.userData['caster']).toBeUndefined();
    const tree = new Mesh();
    tree.castShadow = true;
    markCaster(tree, 'forest');
    expect(tree.castShadow).toBe(true);
    setCaster(tree, 'forest', false);
    expect(tree.castShadow).toBe(false);
    setCaster(tree, 'forest', true);
    expect(tree.castShadow).toBe(true);
  });
});
