import { PortableMath } from './portable-math.ts';
import type { Point } from './math.ts';

// The ground: heights on a square grid, read between samples by bilinear interpolation. A city
// generator can hand over its own heightmap in this shape. Outside the grid the edge carries on.
export interface Terrain {
  x0: number; // The first sample's map position.
  y0: number;
  spacing: number; // Metres between samples.
  cols: number;
  rows: number;
  heights: readonly number[]; // Row by row, `cols` per row.
}

export function groundAt(terrain: Terrain | undefined, p: Point): number {
  if (terrain === undefined) return 0;
  const { x0, y0, spacing, cols, rows, heights } = terrain;
  const fx = Math.max(0, Math.min(cols - 1.000001, (p.x - x0) / spacing));
  const fy = Math.max(0, Math.min(rows - 1.000001, (p.y - y0) / spacing));
  const i = Math.floor(fx);
  const j = Math.floor(fy);
  const u = fx - i;
  const v = fy - j;
  const at = (a: number, b: number): number => heights[b * cols + a] ?? 0;
  return (
    (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) +
    (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
  );
}

export const highest = (terrain: Terrain | undefined): number =>
  terrain === undefined ? 0 : terrain.heights.reduce((a, b) => Math.max(a, b), 0);

// Rolling hills for the demo: a few soft bumps on a gentle tilt, with a steep-sided valley
// across the middle so some roads have to bridge it. Never below zero, so the grid stays hidden.
export function hills(size = 1200, spacing = 5): Terrain {
  const cols = Math.round(size / spacing) + 1;
  const half = size / 2;
  const bumps = [
    { x: 160, y: -140, r: 110, h: 22 },
    { x: -210, y: 120, r: 140, h: 18 },
    { x: 60, y: 260, r: 90, h: 14 },
    { x: -120, y: -260, r: 120, h: 16 },
    { x: 320, y: 150, r: 160, h: 26 },
  ];
  const heights: number[] = [];
  for (let j = 0; j < cols; j++) {
    for (let i = 0; i < cols; i++) {
      const x = i * spacing - half;
      const y = j * spacing - half;
      let h = 12 + x * 0.008 - y * 0.006;
      for (const b of bumps)
        h += b.h * PortableMath.exp(-((x - b.x) ** 2 + (y - b.y) ** 2) / (b.r * b.r));
      // A valley running north-east, 12 m deep with slopes around 25%.
      const across = (x - 0.6 * y - 120) / Math.hypot(1, 0.6);
      h -= 12 / (1 + (across / 22) ** 4);
      heights.push(Math.max(0, h));
    }
  }
  return { x0: -half, y0: -half, spacing, cols, rows: cols, heights };
}
