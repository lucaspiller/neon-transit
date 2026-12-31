import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { describe, expect, test } from 'vitest';
import { createLandscape } from './surroundings-field.ts';
import { BANDS, borderFix, ringMesh } from './surroundings-mesh.ts';
import { drawnEdge, drawnGround, terrainJobs } from './terrain.ts';

interface Vertex {
  readonly z: number;
  readonly normal: readonly [number, number, number];
}

/** The vertices of a mesh on the city's border lines, by position, the top of any skirt only. */
function onBorder(
  positions: ArrayLike<number>,
  normals: ArrayLike<number>,
  size: number,
  count: number,
): Map<string, Vertex> {
  const out = new Map<string, Vertex>();
  for (let v = 0; v < count; v++) {
    const x = positions[v * 3] ?? 0;
    const y = positions[v * 3 + 1] ?? 0;
    const edge = x === 0 || x === size || y === 0 || y === size;
    const inside = x >= 0 && x <= size && y >= 0 && y <= size;
    if (!edge || !inside) {
      continue;
    }
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    const z = positions[v * 3 + 2] ?? 0;
    if ((out.get(key)?.z ?? -Infinity) >= z) {
      continue;
    }
    out.set(key, {
      z,
      normal: [normals[v * 3] ?? 0, normals[v * 3 + 1] ?? 0, normals[v * 3 + 2] ?? 0],
    });
  }
  return out;
}

describe('the landscape meets the city terrain along the whole border', () => {
  test.each([1, 7] as const)(
    'seed %i: both meshes have the same border vertices, heights and normals to 1 cm',
    (seed) => {
      const city = testCity(seed);
      const size = city.size;
      // The city's side: its finest chunks that touch the border, as the game draws them.
      const jobs = terrainJobs(city);
      const cityside = new Map<string, Vertex>();
      for (let n = 0; n < jobs.count * Math.ceil((jobs.cols - 1) / 128); n++) {
        const chunk = jobs.chunk(n, 0);
        const [x0, y0, , x1, y1] = chunk.box;
        if (x0 > 0 && y0 > 0 && x1 < size && y1 < size) {
          continue;
        }
        for (const [key, v] of onBorder(
          chunk.positions,
          chunk.normals,
          size,
          chunk.positions.length / 3,
        )) {
          cityside.set(key, v);
        }
      }
      // The landscape's side: its first ring, as the game builds it.
      const land = createLandscape(city);
      const border = drawnEdge(city);
      const band = BANDS[0];
      expect(band).toBeDefined();
      const ring = ringMesh(
        land,
        seed,
        borderFix(land, border),
        border,
        drawnGround(city),
        0,
        size,
        -(band?.reach ?? 0),
        size + (band?.reach ?? 0),
        band?.cell ?? 32,
      );
      const landside = onBorder(ring.positions, ring.normals, size, ring.positions.length / 3);

      // Four sides of 1001 vertices, the corners counted once.
      expect(cityside.size).toBe(4 * (jobs.cols - 1));
      expect(landside.size).toBe(cityside.size);
      let worstHeight = 0;
      let worstNormal = 0;
      for (const [key, c] of cityside) {
        const l = landside.get(key);
        expect(l, `a landscape vertex at ${key}`).toBeDefined();
        if (l === undefined) {
          continue;
        }
        worstHeight = Math.max(worstHeight, Math.abs(l.z - c.z));
        for (let k = 0; k < 3; k++) {
          worstNormal = Math.max(worstNormal, Math.abs((l.normal[k] ?? 0) - (c.normal[k] ?? 0)));
        }
      }
      expect(worstHeight).toBeLessThan(0.01);
      expect(worstNormal).toBeLessThan(0.01);
    },
    120_000,
  );
});
