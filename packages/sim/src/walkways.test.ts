import { describe, expect, test } from 'vitest';
import { streetLanes } from './lanes.ts';
import { TEST_MAPS } from './test-maps.ts';
import { Walkways } from './walkways.ts';

const city = TEST_MAPS.grid();
const lanes = streetLanes(city);
const walkways = new Walkways(city, lanes);

describe('walkways', () => {
  test('corner i of a junction lies right of arm i and left of arm i + 1', () => {
    const { from, to } = city.edges;
    const { x, y } = city.nodes;
    // The far end of an arm, as a direction from the node.
    const way = (node: number, d: number): { ux: number; uy: number } => {
      const e = d >> 1;
      const far = (d & 1) === 0 ? (to[e] ?? 0) : (from[e] ?? 0);
      const dx = (x[far] ?? 0) - (x[node] ?? 0);
      const dy = (y[far] ?? 0) - (y[node] ?? 0);
      const l = Math.hypot(dx, dy) || 1;
      return { ux: dx / l, uy: dy / l };
    };
    let checked = 0;
    let wrong = 0;
    for (let node = 0; node < x.length; node++) {
      const base = walkways.armStart[node] ?? 0;
      const count = (walkways.armStart[node + 1] ?? 0) - base;
      if (count < 3) continue;
      for (let i = 0; i < count; i++) {
        const ax = walkways.apexX[base + i] ?? Number.NaN;
        if (Number.isNaN(ax)) continue;
        const px = ax - (x[node] ?? 0);
        const py = (walkways.apexY[base + i] ?? 0) - (y[node] ?? 0);
        const a = way(node, walkways.arms[base + i] ?? 0);
        const b = way(node, walkways.arms[base + ((i + 1) % count)] ?? 0);
        // Right of (ux, uy) with y up is (uy, -ux).
        const rightOfA = px * a.uy - py * a.ux;
        const leftOfB = -(px * b.uy - py * b.ux);
        checked++;
        if (!(rightOfA > 0 && leftOfB > 0)) wrong++;
      }
    }
    // Every corner of the grid's T and cross junctions.
    expect(checked).toBe(26);
    expect(wrong).toBe(0);
  });
});
