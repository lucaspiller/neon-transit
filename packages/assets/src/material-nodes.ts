import type { Node } from 'three/webgpu';
import { hash } from 'three/tsl';

/** A uint-safe hash of a few non-negative whole numbers. */
export function hash3(a: Node<'float'>, b: Node<'float'>, c: Node<'float'>): Node<'float'> {
  return hash(a.add(b.mul(1013)).add(c.mul(4099)).add(100_000));
}
