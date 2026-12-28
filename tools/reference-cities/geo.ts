/**
 * The local frame of a reference city: a SIZE metre square centred on the
 * city's centre, origin south-west, x east, y north, like a generated city.
 * shortcut: equirectangular around the centre. Over 3 km the scale error is
 * under 0.05 %, far below what the DEM or OSM can tell apart.
 */
export const SIZE = 3000;
export const SAMPLES = 257;

const EARTH_RADIUS = 6371008.8;
const DEG = Math.PI / 180;

export interface Frame {
  readonly lat: number;
  readonly lon: number;
}

export function toLocal(frame: Frame, lat: number, lon: number): [number, number] {
  const x = (lon - frame.lon) * DEG * EARTH_RADIUS * Math.cos(frame.lat * DEG) + SIZE / 2;
  const y = (lat - frame.lat) * DEG * EARTH_RADIUS + SIZE / 2;
  return [x, y];
}

export function toLatLon(frame: Frame, x: number, y: number): [number, number] {
  const lat = frame.lat + (y - SIZE / 2) / EARTH_RADIUS / DEG;
  const lon = frame.lon + (x - SIZE / 2) / (EARTH_RADIUS * Math.cos(frame.lat * DEG)) / DEG;
  return [lat, lon];
}

/** South, west, north, east of the square grown by margin metres on each side. */
export function bbox(frame: Frame, margin: number): [number, number, number, number] {
  const [south, west] = toLatLon(frame, -margin, -margin);
  const [north, east] = toLatLon(frame, SIZE + margin, SIZE + margin);
  return [south, west, north, east];
}

/** Web Mercator pixel position at a zoom level, 256 px tiles. */
export function mercatorPixel(lat: number, lon: number, zoom: number): [number, number] {
  const scale = 256 * 2 ** zoom;
  const x = ((lon + 180) / 360) * scale;
  const s = Math.sin(lat * DEG);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return [x, y];
}
