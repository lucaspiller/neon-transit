import type { AssetBuild } from '@neon-transit/assets';
import { garden, polygon } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { FittedLot } from './fit.ts';
import { lotRing } from './fit.ts';

/**
 * The rest of a house's (or a block of homes') garden (hedge, fence or wall round the plot,
 * shrubs, lamps) in the house's frame and standing on its floor, or
 * undefined for what has no garden of its own.
 */
export function fitGarden(
  city: City,
  fit: FittedLot,
  floor: number,
  ground: (x: number, y: number) => number,
): AssetBuild | undefined {
  // Houses, and blocks of homes without shops; the rest of the plot is not a garden.
  const homes = fit.input.use === 'homes' && !fit.input.retail;
  if (
    fit.archetype !== 'house' &&
    !(homes && (fit.archetype === 'tenement' || fit.archetype === 'midrise'))
  ) {
    return undefined;
  }
  const lot = polygon
    .ccw(lotRing(city, fit.lot))
    .map(([x, y]): [number, number] => [x - fit.x, y - fit.y]);
  const { footprint, front } = fit.input;
  // The lot's edge nearest the middle of the footprint's front wall is the street's.
  const a = footprint[front] ?? [0, 0];
  const b = footprint[(front + 1) % footprint.length] ?? a;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  let street = 0;
  let nearest = Infinity;
  for (let i = 0; i < lot.length; i++) {
    const p = lot[i] ?? [0, 0];
    const q = lot[(i + 1) % lot.length] ?? p;
    const d = Math.hypot((p[0] + q[0]) / 2 - mx, (p[1] + q[1]) / 2 - my);
    if (d < nearest) {
      nearest = d;
      street = i;
    }
  }
  return garden({
    seed: fit.input.seed,
    lot,
    front: street,
    footprint,
    footprintFront: front,
    ground: (x, y) => ground(x + fit.x, y + fit.y) - floor,
  });
}
