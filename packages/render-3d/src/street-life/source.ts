import type { City } from '@neon-transit/core';
import type { TileSource } from '../tile-sources.ts';
import { buildStreetThings } from './furniture.ts';
import { buildMedian, medianInTile } from './median.ts';
import { streetThingsInTile } from './placement.ts';
import type { StreetThing } from './types.ts';

/**
 * Street life in the building tiles: the boulevards' planted medians, and the
 * café terraces and pavement furniture. Both are placed from the city alone
 * the first time a tile asks, so every level and thread has the same things.
 */
export function streetLifeSources(city: City, size: number, cols: number): TileSource[] {
  const median = (t: number) => medianInTile(city, t % cols, Math.floor(t / cols), size);
  const things = (t: number) => streetThingsInTile(city, t % cols, Math.floor(t / cols), size);
  return [
    {
      name: 'median',
      count: (t) => {
        const m = median(t);
        return m.bays.length + m.lanterns.length + m.trees.length;
      },
      add: (t, detail, batch) => {
        const m = median(t);
        if (m.bays.length + m.lanterns.length + m.trees.length > 0) {
          batch.add(buildMedian(m, detail), 0, 0, 0);
        }
      },
    },
    {
      name: 'street things',
      count: (t) => things(t).length,
      add: (t, detail, batch) => {
        // By lot, so a terrace goes with its shop when a depot clears the lot.
        const byLot = new Map<number, StreetThing[]>();
        for (const thing of things(t)) {
          const list = byLot.get(thing.lot);
          if (list === undefined) {
            byLot.set(thing.lot, [thing]);
          } else {
            list.push(thing);
          }
        }
        for (const [lot, list] of byLot) {
          batch.add(buildStreetThings(list, detail), 0, 0, 0, lot);
        }
      },
    },
  ];
}
