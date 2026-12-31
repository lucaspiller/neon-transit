import type { City } from '@neon-transit/core';
import { placePavements } from './pavement.ts';
import { placeTerraces } from './terraces.ts';
import type { StreetThing } from './types.ts';
import { World } from './world.ts';

/**
 * Street life, placed on any generated city: café terraces on shop
 * forecourts (terraces.ts) and furniture along the pavements (pavement.ts).
 *
 * Nothing is stored. Every thing comes from the city itself (its seed, roads,
 * lots, blocks, trees and terrain), so a save loads with the same things it
 * was made with, on any thread. The things are worked out for the whole city
 * the first time anything is asked for, shop by shop and street by street,
 * each rolled from its own lot or street alone; tiles only sort them. So a
 * thing never depends on which tile asks for it, nor on how the city is cut
 * into tiles, and tiles meet without seams or doubled things.
 */

interface Placed {
  readonly things: readonly StreetThing[];
  /** The things by tile, per tile size. */
  readonly bySize: Map<number, readonly (readonly StreetThing[])[]>;
}

const cache = new WeakMap<City, Placed>();

function placed(city: City): Placed {
  let known = cache.get(city);
  if (known === undefined) {
    const world = new World(city);
    // Terraces first: they hold the forecourts, and the street leaves room round them.
    placeTerraces(world);
    placePavements(world);
    known = { things: world.things, bySize: new Map() };
    cache.set(city, known);
  }
  return known;
}

function tiles(city: City, tileSize: number): readonly (readonly StreetThing[])[] {
  const known = placed(city);
  let tiled = known.bySize.get(tileSize);
  if (tiled === undefined) {
    const cols = Math.ceil(city.size / tileSize);
    const buckets: StreetThing[][] = Array.from({ length: cols * cols }, () => []);
    for (const thing of known.things) {
      const ix = Math.floor(thing.x / tileSize);
      const iy = Math.floor(thing.y / tileSize);
      if (ix >= 0 && iy >= 0 && ix < cols && iy < cols) {
        buckets[iy * cols + ix]?.push(thing);
      }
    }
    tiled = buckets;
    known.bySize.set(tileSize, tiled);
  }
  return tiled;
}

/**
 * The street things standing in tile (ix, iy) of side `tileSize`: same city,
 * same things, on any thread. Cached per city: a City is never changed in
 * place, so an edit (a road built or taken out, a lot rezoned) comes as a new
 * City and is placed afresh.
 * Hand-built test maps (generator 0) get none: their bare ground is for
 * watching traffic and for fixed fixtures.
 */
export function streetThingsInTile(
  city: City,
  ix: number,
  iy: number,
  tileSize: number,
): readonly StreetThing[] {
  const cols = Math.ceil(city.size / tileSize);
  if (city.generator === 0 || ix < 0 || iy < 0 || ix >= cols || iy >= cols) {
    return [];
  }
  return tiles(city, tileSize)[iy * cols + ix] ?? [];
}

/** Every street thing, tile by tile: for tests and counts. */
export function allStreetThings(city: City, tileSize: number): StreetThing[] {
  const out: StreetThing[] = [];
  if (city.generator !== 0) {
    for (const tile of tiles(city, tileSize)) {
      out.push(...tile);
    }
  }
  return out;
}
