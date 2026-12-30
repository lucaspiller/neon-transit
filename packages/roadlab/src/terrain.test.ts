import { describe, expect, it } from 'vitest';
import { empty, example } from './demo.ts';
import { elevation, piers } from './elevation.ts';
import { layout } from './geometry.ts';
import { point } from './math.ts';
import { addRoad, nodeLevel } from './network.ts';
import { groundAt, hills } from './terrain.ts';
import { earthworkArea, earthworks } from './terrain3d.ts';

const terrain = hills();

describe('terrain', () => {
  it('lays a road on the ground up a gentle hill', () => {
    // A 12 m climb over 200 m.
    const graph = addRoad(
      { ...empty, terrain },
      { p: point(-300, -300) },
      { p: point(-100, -300) },
      'lane',
    );
    const result = layout(graph);
    const lift = elevation(graph, result);
    for (const row of result.samples[0] ?? []) {
      expect(Math.abs(lift.road(0, row.t) - groundAt(terrain, row.p))).toBeLessThan(0.3);
    }
    expect(piers(graph, result, () => true)).toHaveLength(0);
  });

  it('bridges a dip steeper than the snap grade', () => {
    const graph = addRoad(
      { ...empty, terrain },
      { p: point(0, -150) },
      { p: point(280, 100) },
      'lane',
    );
    expect(piers(graph, layout(graph), () => true).length).toBeGreaterThan(0);
  });

  it('bridges a steep valley at the snap grade, on piers', () => {
    const graph = addRoad(
      { ...empty, terrain },
      { p: point(110, 142) },
      { p: point(250, 58) },
      'lane',
    );
    const result = layout(graph);
    const lift = elevation(graph, result);
    const rows = result.samples[0] ?? [];
    let highest = 0;
    for (let i = 1; i < rows.length; i++) {
      const [a, b] = [rows[i - 1], rows[i]];
      if (a === undefined || b === undefined) continue;
      const grade = Math.abs(lift.road(0, b.t) - lift.road(0, a.t)) / (b.s - a.s);
      expect(grade).toBeLessThan(0.2);
      highest = Math.max(highest, lift.road(0, b.t) - groundAt(terrain, b.p));
    }
    expect(highest).toBeGreaterThan(8);
    expect(piers(graph, result, () => true).length).toBeGreaterThan(0);
  });

  it('sets node heights above the ground', () => {
    const graph = { ...example(), terrain };
    const result = layout(graph);
    const lift = elevation(graph, result);
    graph.nodes.forEach((node, id) => {
      expect(nodeLevel(graph, id)).toBeCloseTo(groundAt(terrain, node) + (node.h ?? 0));
      expect(lift.at(node)).toBeGreaterThan(groundAt(terrain, node) - 0.5);
    });
  });

  it('earthworks the ground to just under the roads', () => {
    const graph = addRoad(
      { ...empty, terrain },
      { p: point(0, -150) },
      { p: point(280, 100) },
      'lane',
    );
    const result = layout(graph);
    const lift = elevation(graph, result);
    const ground = earthworks(
      terrain,
      [lift],
      result.streets.map(({ pavement }) => pavement),
    );
    for (let k = 0; k < ground.heights.length; k++) {
      const p = point(
        ground.x0 + (k % ground.cols) * 3,
        ground.y0 + Math.floor(k / ground.cols) * 3,
      );
      const road = lift.surface(p);
      if (road !== undefined) expect(ground.heights[k]).toBeLessThan(road);
    }
  });

  it('earthworks part of the ground the same as all of it', () => {
    const graph = { ...example(), terrain };
    const result = layout(graph);
    const fields = [elevation(graph, result)];
    const paved = [...result.streets, ...result.junctions, ...result.bends].map(
      ({ pavement }) => pavement,
    );
    const all = earthworks(terrain, fields, paved);
    // Columns and rows across the example's roads, with edges through their earthworks.
    const [left, right, from, to] = [150, 230, 120, 190];
    const part = earthworkArea(terrain, fields, paved, left, right, from, to);
    for (let j = from; j < to; j++) {
      for (let i = left; i < right; i++) {
        expect(part[(j - from) * (right - left) + i - left]).toBe(all.heights[j * all.cols + i]);
      }
    }
  });
});
