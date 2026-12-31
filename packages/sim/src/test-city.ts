import type { City, LandUse, StreetKind } from '@neon-transit/core';
import { LAND_USES } from '@neon-transit/core';

/** A street node of a hand-built city: x, y, and z (default 0). */
export type TinyNode = readonly [x: number, y: number, z?: number];

export interface TinyEdge {
  readonly from: number;
  readonly to: number;
  readonly kind?: StreetKind;
  readonly flags?: number;
}

export interface TinyLot {
  /** Centre; the lot is a square around it, 10 m unless `side` says. */
  readonly x: number;
  readonly y: number;
  readonly front: number;
  readonly uses: Partial<Record<LandUse, number>>;
  readonly density?: number;
  /** Side of the square, metres: its width (along x) when `sideY` is set. */
  readonly side?: number;
  /** Metres along y, for a lot that is a rectangle rather than a square. */
  readonly sideY?: number;
}

/** A hand-built city for tests: a few streets and lots on flat dry ground. */
export function tinyCity(
  nodes: readonly TinyNode[],
  edges: readonly TinyEdge[],
  lots: readonly TinyLot[],
  size = 3000,
): City {
  const start = Int32Array.from({ length: lots.length + 1 }, (_, i) => i * 4);
  const corners = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ] as const;
  const uses = {} as Record<LandUse, Float32Array>;
  for (const use of LAND_USES) {
    uses[use] = Float32Array.from(lots, (lot) => lot.uses[use] ?? 0);
  }
  return {
    seed: 1,
    generator: 0,
    size,
    terrain: { samples: 2, heights: new Float32Array(4).fill(10) },
    centres: {
      x: new Float64Array(0),
      y: new Float64Array(0),
      age: new Float32Array(0),
      style: new Uint8Array(0),
    },
    nodes: {
      x: Float64Array.from(nodes, (n) => n[0]),
      y: Float64Array.from(nodes, (n) => n[1]),
      z: Float64Array.from(nodes, (n) => n[2] ?? 0),
    },
    edges: {
      from: Int32Array.from(edges, (e) => e.from),
      to: Int32Array.from(edges, (e) => e.to),
      kind: Uint8Array.from(edges, (e) => e.kind ?? 1),
      flags: Uint8Array.from(edges, (e) => e.flags ?? 0),
    },
    blocks: {
      polygons: { start: Int32Array.of(0), x: new Float64Array(0), y: new Float64Array(0) },
      // One built block every lot is in.
      kind: new Uint8Array(1),
      district: new Int16Array(1),
    },
    lots: {
      polygons: {
        start,
        x: Float64Array.from(
          lots.flatMap((lot) => corners.map(([dx]) => lot.x + dx * (lot.side ?? 10))),
        ),
        y: Float64Array.from(
          lots.flatMap((lot) =>
            corners.map(([, dy]) => lot.y + dy * (lot.sideY ?? lot.side ?? 10)),
          ),
        ),
      },
      block: new Int32Array(lots.length),
      frontEdge: Int32Array.from(lots, (lot) => lot.front),
      district: new Int16Array(lots.length),
      density: Float32Array.from(lots, (lot) => lot.density ?? 0.3),
      accessibility: new Float32Array(lots.length),
      uses,
    },
    districts: { name: ['Test'], labelX: Float64Array.of(0), labelY: Float64Array.of(0) },
  };
}
