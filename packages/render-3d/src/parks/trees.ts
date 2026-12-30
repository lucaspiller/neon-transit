import type { AssetBuild, Random, TreeSetting, TreeSpec } from '@neon-transit/assets';
import { pickTree, tree, treeSize } from '@neon-transit/assets';

/**
 * Park trees are the city's shared trees (the assets kit's `tree`), so a
 * park's limes and pines are the ones on the verges outside it. This file
 * only names the settings a park uses and the size the layout spaces them by.
 */

export type ParkTreeSetting = Extract<TreeSetting, 'park' | 'square' | 'wild'>;
export type ParkTreeSpec = TreeSpec;

export function pickParkTree(random: Random, setting: ParkTreeSetting): ParkTreeSpec {
  return pickTree(random, setting);
}

/**
 * How far past its crown radius a tree reaches at any level: the shared
 * tree flares its far levels' crowns (1.25x at lowest) so a few faces cover
 * the round crown they stand for.
 */
const FAR_REACH = 1.25;

/**
 * The crown's radius, the trunk's, and how far out the crown reaches at its
 * widest level, metres, without building anything.
 */
export function parkTreeSize(spec: ParkTreeSpec): { crown: number; trunk: number; reach: number } {
  const size = treeSize(spec);
  return { crown: size.crownRadius, trunk: size.trunkRadius, reach: size.crownRadius * FAR_REACH };
}

/** A tree, trunk base at the origin; inside `atDetail` it builds at that level. */
export function parkTree(spec: ParkTreeSpec): AssetBuild {
  return tree(spec);
}
