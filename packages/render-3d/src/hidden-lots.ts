import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { MATERIALS } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { abs, attribute, float, floor, max, positionLocal, step, uniform } from 'three/tsl';

/** How many lots can be cleared at once; one per depot. */
export const MAX_HIDDEN_LOTS = 32;

/**
 * Clears the buildings off chosen lots, for depots, which stand where a
 * building was. The city's buildings are baked into tile meshes, so rather
 * than rebuild a tile this folds a hidden lot's vertices to a point in the
 * vertex shader, by the lot index each vertex carries (see Batch). Changes
 * the materials in place; pass the city's building set.
 */
export class HiddenLots {
  /** Lot + 1 per slot, as the vertices carry it; -1 is an empty slot. */
  private readonly slots = Array.from({ length: MAX_HIDDEN_LOTS }, () => uniform(-1));
  private key = '';

  constructor(materials: Readonly<Record<MaterialName, AssetMaterial>>) {
    const id = floor(attribute('lot', 'float').add(0.5));
    let hidden: Node<'float'> = float(0);
    for (const slot of this.slots) {
      hidden = max(hidden, step(abs(id.sub(slot)), 0.25));
    }
    const keep = hidden.oneMinus();
    for (const name of MATERIALS) {
      const { material } = materials[name];
      material.positionNode = positionLocal.mul(keep);
      material.needsUpdate = true;
    }
  }

  /** Hides these lots' buildings and shows every other's; past MAX_HIDDEN_LOTS stay built. */
  set(lots: readonly number[]): void {
    const key = lots.join(',');
    if (key === this.key) {
      return;
    }
    this.key = key;
    this.slots.forEach((slot, i) => {
      const lot = lots[i];
      slot.value = lot === undefined ? -1 : lot + 1;
    });
  }
}
