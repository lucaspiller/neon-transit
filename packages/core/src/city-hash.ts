import type { City, Polygons } from './city.ts';
import { LAND_USES } from './city.ts';
import { Hasher } from './hash.ts';

/**
 * Hash of everything in a city, in a fixed order. Each array is preceded by
 * its length so moving a value from one array to the next changes the hash.
 * Golden files and fixtures print it to show when the generator's output
 * changed.
 */
export function hashCity(city: City): string {
  const h = new Hasher();
  const array = (values: ArrayBufferView & { length: number }): void => {
    h.number(values.length).bytes(values);
  };
  const polygons = (p: Polygons): void => {
    array(p.start);
    array(p.x);
    array(p.y);
  };
  h.number(city.seed).number(city.generator).number(city.size);
  h.number(city.terrain.samples);
  array(city.terrain.heights);
  const { centres, nodes, edges, blocks, lots, districts } = city;
  [centres.x, centres.y, centres.age, centres.style].forEach(array);
  [nodes.x, nodes.y, nodes.z].forEach(array);
  [edges.from, edges.to, edges.kind, edges.flags].forEach(array);
  polygons(blocks.polygons);
  array(blocks.kind);
  array(blocks.district);
  polygons(lots.polygons);
  [lots.block, lots.frontEdge, lots.district, lots.density, lots.accessibility].forEach(array);
  for (const use of LAND_USES) {
    array(lots.uses[use]);
  }
  h.number(districts.name.length);
  for (const name of districts.name) {
    // UTF-16 code units: core has no TextEncoder (no DOM or Node types).
    array(Uint16Array.from({ length: name.length }, (_, i) => name.charCodeAt(i)));
  }
  array(districts.labelX);
  array(districts.labelY);
  return h.digest();
}
