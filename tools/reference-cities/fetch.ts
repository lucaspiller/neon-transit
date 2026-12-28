import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReferenceCitySpec } from './cities.ts';
import { bbox, mercatorPixel } from './geo.ts';

/**
 * Downloads for one city, cached in .cache/reference-cities/<city>/. The
 * downloads are untrusted data: each source gets its own directory holding
 * only what we fetched, and nothing in there is ever run.
 */
export const CACHE_ROOT = '.cache/reference-cities';

/** AWS Terrain Tiles (Mapzen Terrarium encoding), open data, no account. */
export const DEM_ZOOM = 14;
const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'neon-transit-reference-cities/0.1 (one query per city, cached)';

/** Streets are clipped at the square, so fetch a little beyond it. */
const STREET_MARGIN = 100;
/** Water shapes and coastlines are needed a bit further out to tell sea from land. */
const WATER_MARGIN = 500;

/** Highway values we keep; footways, paths, service roads and tracks are dropped. */
export const HIGHWAYS = [
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'road',
  'living_street',
  'pedestrian',
  'steps',
] as const;

export function cacheDir(city: ReferenceCitySpec): string {
  return join(CACHE_ROOT, city.name);
}

export interface DemTile {
  readonly x: number;
  readonly y: number;
  readonly path: string;
}

/** The DEM tiles covering the square, fetching any that aren't cached. */
export async function fetchDem(city: ReferenceCitySpec, refetch: boolean): Promise<DemTile[]> {
  const dir = join(cacheDir(city), `dem-terrarium-z${String(DEM_ZOOM)}`);
  await mkdir(dir, { recursive: true });
  const [south, west, north, east] = bbox(city, 50);
  const [x0, y0] = mercatorPixel(north, west, DEM_ZOOM);
  const [x1, y1] = mercatorPixel(south, east, DEM_ZOOM);
  const tiles: DemTile[] = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor(y1 / 256); ty++) {
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor(x1 / 256); tx++) {
      const path = join(dir, `${String(tx)}-${String(ty)}.png`);
      if (refetch || !existsSync(path)) {
        const url = `${DEM_URL}/${String(DEM_ZOOM)}/${String(tx)}/${String(ty)}.png`;
        await download(url, path, { headers: { 'User-Agent': USER_AGENT } });
      }
      tiles.push({ x: tx, y: ty, path });
    }
  }
  return tiles;
}

/** One Overpass query per city: streets with their nodes, then water with geometry. */
export function overpassQuery(city: ReferenceCitySpec): string {
  const box = (margin: number): string =>
    bbox(city, margin)
      .map((v) => v.toFixed(6))
      .join(',');
  const streets = box(STREET_MARGIN);
  const water = box(WATER_MARGIN);
  return [
    '[out:json][timeout:180];',
    '(',
    `  way["highway"~"^(${HIGHWAYS.join('|')})$"]["area"!="yes"](${streets});`,
    // Old-town alleys are often service roads; other service roads stay out.
    `  way["highway"="service"]["service"="alley"](${streets});`,
    ')->.roads;',
    '.roads out body;',
    '.roads > ->.roadNodes;',
    '.roadNodes out skel qt;',
    '(',
    `  way["natural"="water"](${water});`,
    `  relation["natural"="water"](${water});`,
    `  way["waterway"~"^(riverbank|dock)$"](${water});`,
    `  relation["waterway"="riverbank"](${water});`,
    `  way["natural"="coastline"](${water});`,
    ')->.water;',
    '.water out geom;',
  ].join('\n');
}

/** The city's OpenStreetMap extract as JSON text, fetched once and cached. */
export async function fetchOsm(city: ReferenceCitySpec, refetch: boolean): Promise<string> {
  const dir = join(cacheDir(city), 'osm-overpass');
  const path = join(dir, 'overpass.json');
  if (!refetch && existsSync(path)) {
    return readFile(path, 'utf8');
  }
  await mkdir(dir, { recursive: true });
  const body = new URLSearchParams({ data: overpassQuery(city) });
  for (let attempt = 1; ; attempt++) {
    try {
      await download(OVERPASS_URL, path, {
        method: 'POST',
        body,
        headers: { 'User-Agent': USER_AGENT },
      });
      break;
    } catch (error) {
      // Overpass answers 429 or 504 when busy; back off politely a few times.
      if (attempt >= 4) {
        throw error;
      }
      const wait = 20 * attempt;
      console.warn(`${city.name}: overpass failed (${String(error)}), retry in ${String(wait)} s`);
      await new Promise((done) => setTimeout(done, wait * 1000));
    }
  }
  const text = await readFile(path, 'utf8');
  if (text.includes('"remark"') && text.includes('runtime error')) {
    throw new Error(`${city.name}: overpass gave a partial answer, see ${path}`);
  }
  return text;
}

async function download(url: string, path: string, init: RequestInit): Promise<void> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(240_000) });
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${String(response.status)}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Write then rename, so an interrupted download never looks cached.
  await writeFile(`${path}.part`, bytes);
  await rename(`${path}.part`, path);
}
