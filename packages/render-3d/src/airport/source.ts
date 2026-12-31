import type { City } from '@neon-transit/core';
import type { TileSource } from '../tile-sources.ts';
import { earthworkedGround } from '../terrain.ts';
import { buildAirfield } from './build.ts';
import { airfield, toWorld } from './layout.ts';

/**
 * The airport's runway, apron and parked aircraft, all in the one tile the
 * field's middle falls in. Laid out on first use and kept.
 */
export function airportSource(city: City, size: number, cols: number): TileSource {
  const field = airfield(city);
  const tile = (x: number, y: number): number => {
    const ix = Math.min(cols - 1, Math.max(0, Math.floor(x / size)));
    const iy = Math.min(cols - 1, Math.max(0, Math.floor(y / size)));
    return iy * cols + ix;
  };
  const home = field === undefined ? -1 : tile(field.origin[0], field.origin[1]);
  let ground: number | undefined;
  // The airport is levelled: one height, the highest ground under the runway and apron.
  const height = (): number => {
    if (field === undefined) {
      return 0;
    }
    if (ground === undefined) {
      const spots = [field.runway.a0, field.runway.a1, (field.runway.a0 + field.runway.a1) / 2].map(
        (a) => toWorld(field, a, field.runway.b),
      );
      if (field.apron !== undefined) {
        spots.push(
          toWorld(field, field.apron.a0, field.apron.b1),
          toWorld(field, field.apron.a1, field.apron.b1),
        );
      }
      const xs = spots.map(([x]) => x);
      const ys = spots.map(([, y]) => y);
      const sample = earthworkedGround(
        city,
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      );
      ground = Math.max(...spots.map(([x, y]) => sample(x, y)));
    }
    return ground;
  };
  return {
    name: 'airport',
    count: (t) => (t === home ? 1 : 0),
    add: (t, detail, batch) => {
      if (field !== undefined && t === home) {
        batch.add(buildAirfield(field, height(), detail), 0, 0, 0);
      }
    },
  };
}
