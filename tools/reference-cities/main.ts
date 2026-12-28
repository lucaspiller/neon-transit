// yarn refcities [build] [city ...] [--refetch]   download (cached), convert, write reference/, print stats
// yarn refcities stats [city ...]                 print the stats table from reference/
// yarn refcities shots [city ...]                 draw shots/reference/<city>.png and sheet.png
// yarn refcities compare [city ...] [--seed N]     citygen on the real terrain: stats and compare.png
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { REFERENCE_CITIES } from './cities.ts';
import type { ReferenceCitySpec } from './cities.ts';
import { DEM_ZOOM, fetchDem, fetchOsm } from './fetch.ts';
import { SAMPLES, SIZE } from './geo.ts';
import type { ReferenceCity, ReferenceFile } from './load.ts';
import { encodeHeights, loadReferenceCity, REFERENCE_DIR } from './load.ts';
import { parseOverpass } from './osm.ts';
import { renderCities } from './render.ts';
import { compare, statsOf, summary } from './compare.ts';
import { formatStatsTable } from './stats.ts';
import { buildStreets } from './streets.ts';
import { buildTerrain } from './terrain.ts';

const USAGE = 'usage: yarn refcities [build|stats|shots|compare] [city ...] [--refetch] [--seed N]';

const DEM_SOURCE = `AWS Terrain Tiles, Terrarium encoding, zoom ${String(DEM_ZOOM)}`;
const OSM_SOURCE = 'OpenStreetMap via Overpass API (overpass-api.de), ODbL';

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      refetch: { type: 'boolean', default: false },
      seed: { type: 'string', default: '1' },
    },
  });
  const commands = ['build', 'stats', 'shots', 'compare'];
  const command = commands.includes(positionals[0] ?? '') ? positionals.shift() : 'build';
  const cities = pickCities(positionals);
  if (command === 'build') {
    await mkdir(REFERENCE_DIR, { recursive: true });
    for (const city of cities) {
      await build(city, values.refetch);
    }
    printStats(cities.map((c) => loadReferenceCity(c.name)));
  } else if (command === 'stats') {
    printStats(cities.map((c) => loadReferenceCity(c.name)));
  } else if (command === 'compare') {
    const seed = Number(values.seed);
    if (!Number.isInteger(seed)) {
      throw new Error(`--seed must be a whole number\n${USAGE}`);
    }
    const paths = await compare(
      cities.map((c) => loadReferenceCity(c.name)),
      seed,
    );
    for (const path of paths) {
      console.warn(path);
    }
  } else {
    const loaded = cities.map((c) => loadReferenceCity(c.name));
    const paths = await renderCities(
      loaded.map((city) => {
        const s = statsOf(city);
        return {
          city,
          label: `${city.name}  ${city.centre.lat.toFixed(4)}, ${city.centre.lon.toFixed(4)}  3 km square\n${summary(s)}`,
        };
      }),
    );
    for (const path of paths) {
      console.warn(path);
    }
  }
}

function pickCities(names: readonly string[]): ReferenceCitySpec[] {
  if (names.length === 0) {
    return [...REFERENCE_CITIES];
  }
  return names.map((name) => {
    const city = REFERENCE_CITIES.find((c) => c.name === name);
    if (city === undefined) {
      throw new Error(
        `unknown city "${name}" (have ${REFERENCE_CITIES.map((c) => c.name).join(', ')})\n${USAGE}`,
      );
    }
    return city;
  });
}

async function build(city: ReferenceCitySpec, refetch: boolean): Promise<void> {
  const started = performance.now();
  const tiles = await fetchDem(city, refetch);
  const osm = parseOverpass(await fetchOsm(city, refetch));
  const terrain = await buildTerrain(city, tiles, osm);
  const streets = buildStreets(city, osm);
  const file: ReferenceFile = {
    name: city.name,
    why: city.why,
    centre: { lat: city.lat, lon: city.lon },
    size: SIZE,
    samples: SAMPLES,
    level: Math.round(terrain.level * 10) / 10,
    sources: { dem: DEM_SOURCE, osm: OSM_SOURCE, osmTimestamp: osm.timestamp },
    ...streets,
  };
  const json = `${JSON.stringify(file)}\n`;
  await writeFile(`${REFERENCE_DIR}/${city.name}.json`, json);
  await writeFile(`${REFERENCE_DIR}/${city.name}.heights.bin`, encodeHeights(terrain.heights));
  const ms = performance.now() - started;
  console.warn(
    [
      city.name.padEnd(10),
      `dem ${terrain.demMin.toFixed(0)}..${terrain.demMax.toFixed(0)} m`,
      `level ${terrain.level.toFixed(1)} m`,
      `water ${(terrain.waterShare * 100).toFixed(1)}%`,
      `nodes ${String(streets.nodes.x.length)}`,
      `edges ${String(streets.edges.from.length)}`,
      `json ${(json.length / 1024).toFixed(0)} KB`,
      `${(ms / 1000).toFixed(1)} s`,
    ].join('  '),
  );
}

function printStats(cities: readonly ReferenceCity[]): void {
  console.warn(formatStatsTable(cities.map((city) => ({ name: city.name, stats: statsOf(city) }))));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
