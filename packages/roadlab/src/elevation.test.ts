import { describe, expect, it } from 'vitest';
import { empty, example } from './demo.ts';
import { draw, layers } from './draw.ts';
import { elevation, piers } from './elevation.ts';
import { layout } from './geometry.ts';
import { inside, point } from './math.ts';
import type { Point } from './math.ts';
import { addRoad, moveNode, nodeHeight, setNodeHeight } from './network.ts';
import { coatLevel, coatRegion, elevated, slab } from './roads3d.ts';

describe('elevation', () => {
  it('runs a smooth height line between node heights', () => {
    const graph = addRoad(empty, { p: point(0, 0) }, { p: point(100, 0), h: 6 }, 'street');
    const lift = elevation(graph, layout(graph));
    expect(lift.at(point(0, 0))).toBeCloseTo(0);
    expect(lift.at(point(50, 0))).toBeCloseTo(3);
    expect(lift.at(point(100, 2))).toBeCloseTo(6);
  });

  it('keeps a climb smooth through a node with two roads', () => {
    const a = addRoad(empty, { p: point(0, 0) }, { p: point(60, 0), h: 3 }, 'street');
    const graph = addRoad(a, { p: point(60, 0), node: 1 }, { p: point(120, 0), h: 6 }, 'street');
    const lift = elevation(graph, layout(graph));
    const slope = (x: number): number =>
      (lift.at(point(x + 0.5, 0)) - lift.at(point(x - 0.5, 0))) / 1;
    expect(slope(59)).toBeCloseTo(slope(61), 2);
  });

  it('has no height jumps across a raised bend', () => {
    const a = addRoad(empty, { p: point(0, 0) }, { p: point(120, 0), h: 6 }, 'avenue');
    const graph = addRoad(a, { p: point(120, 0), node: 1 }, { p: point(200, 90), h: 6 }, 'avenue');
    const built = layout(graph);
    const lift = elevation(graph, built);
    const pavements = [...built.streets, ...built.bends].map((surface) => surface.pavement);
    const onRoad = (q: Point): boolean => pavements.some((polygon) => inside(q, polygon));
    let worst = 0;
    for (let x = 80; x <= 160; x += 1) {
      for (let y = -12; y <= 40; y += 0.25) {
        const q = point(x, y);
        const r = point(x, y + 0.25);
        if (onRoad(q) && onRoad(r)) worst = Math.max(worst, Math.abs(lift.at(r) - lift.at(q)));
      }
    }
    expect(worst).toBeLessThan(0.03);
  });

  it("keeps a junction flat at its node's height", () => {
    const a = addRoad(empty, { p: point(0, 0) }, { p: point(240, 0), h: 6 }, 'street');
    const graph = addRoad(a, { p: point(240, 0), node: 1 }, { p: point(240, 150), h: 6 }, 'street');
    const three = addRoad(graph, { p: point(240, 0), node: 1 }, { p: point(380, 0) }, 'street');
    const lift = elevation(three, layout(three));
    expect(lift.at(point(240, 0))).toBeCloseTo(6);
    expect(lift.at(point(236, 2))).toBeCloseTo(6);
  });

  it('keeps a deck level between two ramps', () => {
    let graph = addRoad(empty, { p: point(0, 0) }, { p: point(80, 0), h: 6 }, 'street');
    graph = addRoad(graph, { p: point(80, 0), node: 1 }, { p: point(180, 0), h: 6 }, 'street');
    graph = addRoad(graph, { p: point(180, 0), node: 2 }, { p: point(260, 0) }, 'street');
    const lift = elevation(graph, layout(graph));
    for (const x of [90, 130, 170]) expect(lift.at(point(x, 0))).toBeCloseTo(6, 2);
  });

  it('rejects roads steeper than the grade limit', () => {
    const graph = addRoad(empty, { p: point(0, 0) }, { p: point(30, 0), h: 9 }, 'street');
    expect(() => layout(graph)).toThrow(/Too steep/);
  });

  it('keeps a long junction on a bridge at the bridge height to its corners', () => {
    // A slip leaving at a shallow angle makes a long junction, whose corners lie beyond the reach
    // of the streets' sweeps. They used to drop to the ground and tear the deck.
    const graph = addRoad(
      example(),
      { p: point(-20, 80), node: 10 },
      { p: point(-45, 20), h: 6 },
      'slip',
    );
    const result = layout(graph);
    let torn = 0;
    for (const level of layers(result)) {
      const deck = draw(graph, result, level).find((coat) => coat.id === 'deck');
      if (deck === undefined) continue;
      const lifted = elevated(coatLevel(deck, 0), elevation(graph, result, level));
      const { positions, shades } = slab(coatRegion(deck), lifted.level, lifted.zone);
      for (let i = 0; i < positions.length; i += 9) {
        if (shades[i] !== 1) continue; // Walls.
        const mean = (k: number): number =>
          ((positions[i + k] ?? 0) + (positions[i + 3 + k] ?? 0) + (positions[i + 6 + k] ?? 0)) / 3;
        if (Math.abs(mean(1) - lifted.level(point(mean(0), mean(2)))[1]) > 0.5) torn++;
      }
    }
    expect(torn).toBe(0);
  });

  it('checks the grade of a short road that starts in a junction', () => {
    // The junction takes most of the road, so its height line starts well along it.
    const graph = addRoad(
      example(),
      { p: point(-20, 80), node: 10 },
      { p: point(-32, 80), h: 3 },
      'slip',
    );
    expect(() => layout(graph)).toThrow(/Too steep/);
  });

  it('builds a deck and piers under a raised road', () => {
    const graph = addRoad(empty, { p: point(0, 0), h: 9 }, { p: point(100, 0), h: 9 }, 'street');
    const coats = draw(graph, layout(graph));
    expect(coats.find((c) => c.id === 'deck')?.fills.length).toBeGreaterThan(0);
    expect(coats.find((c) => c.id === 'piers')?.fills.length).toBeGreaterThan(0);
  });

  it('passes a raised road over another in its own layer', () => {
    const below = addRoad(empty, { p: point(-100, 0) }, { p: point(100, 0) }, 'avenue');
    const graph = addRoad(below, { p: point(0, -150), h: 6 }, { p: point(0, 150), h: 6 }, 'street');
    const built = layout(graph);
    expect([...built.layers]).toEqual([['road:1', 1]]);
    expect(built.junctions).toHaveLength(0);
    expect(elevation(graph, built).at(point(0, 0))).toBeCloseTo(6);
    expect(elevation(graph, built, 0).at(point(0, 0))).toBeCloseTo(0);
    expect(elevation(graph, built, 1).at(point(0, 0))).toBeCloseTo(6);
    const low = addRoad(below, { p: point(0, -150), h: 3 }, { p: point(0, 150), h: 3 }, 'street');
    expect(() => layout(low)).toThrow(/Too low/);
  });

  it('keeps piers off the road below', () => {
    const below = addRoad(empty, { p: point(-100, 0) }, { p: point(100, 0) }, 'avenue');
    const graph = addRoad(below, { p: point(0, -150), h: 6 }, { p: point(0, 150), h: 6 }, 'street');
    const built = layout(graph);
    const footprints = piers(graph, built, () => true);
    expect(footprints.length).toBeGreaterThan(4);
    expect(footprints.every((f) => f.every((q) => Math.abs(q.y) > 8))).toBe(true);
  });

  it('raises a node and keeps it when moved', () => {
    const graph = setNodeHeight(
      addRoad(empty, { p: point(0, 0) }, { p: point(200, 0) }, 'street'),
      1,
      9,
    );
    expect(nodeHeight(moveNode(graph, 1, point(210, 20)), 1)).toBe(9);
    expect(nodeHeight(setNodeHeight(graph, 1, 0), 1)).toBe(0);
  });
});
