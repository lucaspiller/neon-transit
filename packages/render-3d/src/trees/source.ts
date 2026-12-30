import { AssetBuilder, atDetail, plantTrees } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { TileSource } from '../tile-sources.ts';
import { treesInTile } from './placement.ts';

/**
 * Trees on the city's unused ground outside parks, each in the tile it stands
 * in. Placement is worked out per tile the first time it's asked for and
 * kept (see `treesInTile`), so every level has the same trees.
 */
export function treeSource(city: City, size: number, cols: number): TileSource {
  const at = (t: number) => treesInTile(city, t % cols, Math.floor(t / cols), size);
  return {
    name: 'trees',
    count: (t) => at(t).length,
    add: (t, detail, batch) => {
      const trees = at(t);
      if (trees.length === 0) {
        return;
      }
      batch.add(
        atDetail(detail, () => {
          const builder = new AssetBuilder();
          plantTrees(builder, trees);
          return builder.build();
        }),
        0,
        0,
        0,
      );
    },
  };
}
