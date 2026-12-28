import { generateCity } from '@neon-transit/citygen';
import type { ReferenceCity } from './load.ts';
import { renderCities } from './render.ts';
import type { StreetStats } from './stats.ts';
import { formatStatsTable, landAreaKm2, streetStats } from './stats.ts';

/** Stats with densities over the city's land and the map's edge left out of junctions. */
export function statsOf(city: ReferenceCity): StreetStats {
  return streetStats(city.streets, landAreaKm2(city.terrain.heights, city.size), city.size);
}

/**
 * Runs citygen on each reference city's real terrain and prints the real and
 * generated stats one under the other; draws both side by side in
 * shots/reference/compare.png.
 */
export async function compare(cities: readonly ReferenceCity[], seed: number): Promise<string[]> {
  const rows: { name: string; stats: StreetStats }[] = [];
  const shots: { city: ReferenceCity; label: string }[] = [];
  for (const real of cities) {
    const started = performance.now();
    const city = generateCity(seed, { terrain: real.terrain });
    const ms = performance.now() - started;
    const generated: ReferenceCity = {
      name: `${real.name}-gen${String(seed)}`,
      size: city.size,
      centre: real.centre,
      terrain: city.terrain,
      streets: { nodes: city.nodes, edges: city.edges },
    };
    const realStats = statsOf(real);
    const genStats = statsOf(generated);
    rows.push(
      { name: real.name, stats: realStats },
      { name: `  gen ${String(seed)}`, stats: genStats },
    );
    shots.push(
      { city: real, label: `${real.name} (OpenStreetMap)\n${summary(realStats)}` },
      {
        city: generated,
        label: `${real.name} terrain, citygen seed ${String(seed)}, ${ms.toFixed(0)} ms\n${summary(genStats)}`,
      },
    );
  }
  console.warn(formatStatsTable(rows));
  return renderCities(shots, { name: 'compare', cols: 2 });
}

export function summary(s: StreetStats): string {
  return `edges ${String(s.edges)}  ${s.lengthKm.toFixed(0)} km  dead ends ${s.degree1.toFixed(2)}  4-way ${s.fourWay.toFixed(2)}  order ${s.orientationOrder.toFixed(2)}  median block ${s.medianBlockHa.toFixed(2)} ha`;
}
