import type { ShedParts } from '@neon-transit/assets';
import { buildYard, DEPOT_PAVING } from '@neon-transit/assets';
import { testCity } from '@neon-transit/citygen/test-cities.ts';
import { KERB_HALF, lotRing, lotsOutline, StreetKind } from '@neon-transit/core';
import { depotOpenSpots, depotSpot } from '@neon-transit/sim';
import { describe, expect, test } from 'vitest';
import { MeshData } from '../../assets/src/kit/mesh.ts';
import { drawnGround, drawnMesh } from './terrain.ts';

/**
 * A depot's yard is paved level with the drawn ground, like a shop's forecourt (forecourts.test.ts):
 * the paving never lies under the ground (earth showing through) nor floats above it, on flat
 * lots and steep ones, and covers the yard but for the shed and the road.
 */
type Tri = [number, number, number, number, number, number, number, number, number];

describe('depot yards', () => {
  const city = testCity(42);
  const ground = drawnGround(city);
  const mesh = drawnMesh(city);
  const roadHalf = KERB_HALF[StreetKind.street];

  function yard(lot: number) {
    const [x, y] = [0, 1].map((k) => {
      const ring = lotRing(city, lot);
      return ring.reduce((sum, p) => sum + (k === 0 ? p.x : p.y), 0) / ring.length;
    }) as [number, number];
    const spot = depotSpot(city, x, y);
    if ('reason' in spot) {
      return undefined;
    }
    const { shed, junction, end } = spot;
    const length = Math.hypot(end.x - junction.x, end.y - junction.y);
    const part = (): ShedParts => ({
      walls: new MeshData(),
      roof: new MeshData(),
      glow: new MeshData(),
    });
    const levels = [part(), part()];
    buildYard(
      {
        lots: spot.lots.map((l) => lotRing(city, l).map((p) => [p.x, p.y] as const)),
        outline: lotsOutline(city, spot.lots),
        gate: [junction.x, junction.y],
        road: [(end.x - junction.x) / length, (end.y - junction.y) / length],
        roadHalf,
        shed: {
          x: shed.x,
          y: shed.y,
          ux: -shed.dx,
          uy: -shed.dy,
          halfLength: shed.depth / 2,
          halfWidth: shed.width / 2,
        },
        ground,
        mesh,
      },
      levels,
    );
    const [r, g, b] = DEPOT_PAVING.paint.color;
    const paving = (level: number): Tri[] => {
      const walls = levels[level]?.walls;
      if (walls === undefined) {
        throw new Error('no level');
      }
      const tris: Tri[] = [];
      for (let i = 0; i < walls.colors.length; i += 9) {
        const c = walls.colors;
        if (c[i] === r && c[i + 1] === g && c[i + 2] === b) {
          tris.push(walls.positions.slice(i, i + 9) as unknown as Tri);
        }
      }
      return tris;
    };
    return { spot, tris: paving(0), medium: paving(1) };
  }

  const sites = depotOpenSpots(city).filter((_, k) => k % 29 === 0);

  test('the paving lies a hand over the drawn ground everywhere, up to its edges', () => {
    let checked = 0;
    for (const lot of sites) {
      const built = yard(lot);
      if (built === undefined) {
        continue;
      }
      checked++;
      expect(built.tris.length, `lot ${String(lot)} has paving`).toBeGreaterThan(10);
      for (const t of [...built.tris, ...built.medium]) {
        const nz = (t[3] - t[0]) * (t[7] - t[1]) - (t[4] - t[1]) * (t[6] - t[0]);
        expect(nz, `lot ${String(lot)}: paving faces up`).toBeGreaterThanOrEqual(-1e-9);
        for (const [wx, wy] of [
          [0.2, 0.2],
          [0.6, 0.2],
          [0.2, 0.6],
          [1 / 3, 1 / 3],
        ] as const) {
          const w = 1 - wx - wy;
          const x = t[0] * w + t[3] * wx + t[6] * wy;
          const y = t[1] * w + t[4] * wx + t[7] * wy;
          const z = t[2] * w + t[5] * wx + t[8] * wy;
          const over = z - ground(x, y);
          expect(over, `lot ${String(lot)} at ${x.toFixed(1)}, ${y.toFixed(1)}`).toBeGreaterThan(
            0.05,
          );
          expect(over, `lot ${String(lot)} at ${x.toFixed(1)}, ${y.toFixed(1)}`).toBeLessThan(0.2);
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  test('covers the yard but for the road and the shed', () => {
    let holes = 0;
    let checked = 0;
    for (const lot of sites.slice(0, 6)) {
      const built = yard(lot);
      if (built === undefined) {
        continue;
      }
      const { spot, tris } = built;
      const gate = [spot.junction.x, spot.junction.y] as const;
      const length = Math.hypot(spot.end.x - gate[0], spot.end.y - gate[1]);
      const [rx, ry] = [(spot.end.x - gate[0]) / length, (spot.end.y - gate[1]) / length];
      const under = (x: number, y: number): boolean => {
        const a = (x - spot.shed.x) * -spot.shed.dx + (y - spot.shed.y) * -spot.shed.dy;
        const c = -(x - spot.shed.x) * -spot.shed.dy + (y - spot.shed.y) * -spot.shed.dx;
        return Math.abs(a) < spot.shed.depth / 2 + 0.5 && Math.abs(c) < spot.shed.width / 2 + 0.5;
      };
      const inTri = (x: number, y: number): boolean =>
        tris.some((t) => {
          const side = (ax: number, ay: number, bx: number, by: number): number =>
            (bx - ax) * (y - ay) - (by - ay) * (x - ax);
          const d = [
            side(t[0], t[1], t[3], t[4]),
            side(t[3], t[4], t[6], t[7]),
            side(t[6], t[7], t[0], t[1]),
          ];
          return d.every((v) => v >= -1e-6) || d.every((v) => v <= 1e-6);
        });
      for (const l of spot.lots) {
        const ring = lotRing(city, l);
        const xs = ring.map((p) => p.x);
        const ys = ring.map((p) => p.y);
        for (let x = Math.min(...xs); x < Math.max(...xs); x += 1.7) {
          for (let y = Math.min(...ys); y < Math.max(...ys); y += 1.7) {
            const across = -(x - gate[0]) * ry + (y - gate[1]) * rx;
            const inLot = polygonContains(ring, x, y);
            if (!inLot || Math.abs(across) < roadHalf + 0.3 || under(x, y)) {
              continue;
            }
            checked++;
            if (!inTri(x, y)) {
              holes++;
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(holes).toBe(0);
  });
});

function polygonContains(ring: readonly { x: number; y: number }[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
