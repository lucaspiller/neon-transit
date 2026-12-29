import { describe, expect, it } from 'vitest';
import { empty, example } from './demo.ts';
import { draw } from './draw.ts';
import type { Stroke } from './draw.ts';
import { layout } from './geometry.ts';
import { required, frame, point, split } from './math.ts';
import { addRoad, moveNode, outgoingRoads, removeRoad } from './network.ts';
import type { Curve } from './math.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });
const base = () => addRoad(empty, p(-100, 0), p(100, 0), 'street');

describe('road geometry', () => {
  it('splits a curve without changing its shape', () => {
    const c: Curve = [point(0, 0), point(10, -5), point(30, 20), point(40, 20)];
    const [a, b] = split(c, 0.4);
    expect(a[3]).toEqual(b[0]);
    expect(frame(b, 0.5).p.x).toBeCloseTo(frame(c, 0.7).p.x, 10);
    expect(frame(a, 0.5).p.y).toBeCloseTo(frame(c, 0.2).p.y, 10);
  });

  it('builds mixed-width junctions and uses the same cut edge on each surface', () => {
    for (const degrees of [25, 45, 70, 90, 130, 155]) {
      const angle = (degrees * Math.PI) / 180;
      const graph = addRoad(
        base(),
        { ...p(0, 0), edge: { road: 0, t: 0.5 } },
        p(100 * Math.cos(angle), 100 * Math.sin(angle)),
        'avenue',
      );
      const { streets, junctions } = layout(graph);
      expect(junctions).toHaveLength(1);
      expect(required(junctions[0]).corners).toHaveLength(3);
      for (const street of streets) {
        const points = street.kerbs
          .slice(0, 2)
          .map((line) =>
            street.fromJunction ? required(line[0]) : required(line[line.length - 1]),
          );
        for (const { x, y } of points) {
          expect(
            required(junctions[0]).asphalt.some((q) => Math.hypot(q.x - x, q.y - y) < 1e-8),
          ).toBe(true);
        }
      }
    }
  });

  it('restores a smooth, phase-continuous road after deleting a branch', () => {
    const tee = addRoad(base(), { ...p(0, 0), edge: { road: 0, t: 0.5 } }, p(0, 50), 'oneWay');
    const { streets, junctions } = layout(removeRoad(tee, 2));
    expect(junctions).toHaveLength(0);
    expect(required(streets[1]).phase).toBeCloseTo(100);
    expect(required(required(streets[0]).kerbs[0]).at(-1)).toEqual(
      required(required(streets[1]).kerbs[0])[0],
    );
  });

  it('builds the example with a four-arm junction, a level crossing and a bridge', () => {
    const { streets, junctions, crossings, layers } = layout(example());
    expect(streets).toHaveLength(9);
    expect([...layers]).toEqual([['road:7', 1]]);
    expect(crossings).toHaveLength(1);
    expect(junctions.map((j) => j.corners.length)).toEqual([4]);
  });

  it('rebuilds the roads and junction when a shared node moves', () => {
    const graph = example();
    const hub = required(layout(graph).junctions[0]).node;
    const original = graph.nodes[hub];
    const target = point(12, 10);
    const moved = moveNode(graph, hub, target);
    const before = layout(graph);
    const after = layout(moved);
    expect(graph.nodes[hub]).toBe(original);
    expect(moved.nodes[hub]).toBe(target);
    expect(moved.roads.map(({ a, b }) => [a, b])).toEqual(graph.roads.map(({ a, b }) => [a, b]));
    moved.roads.forEach(({ a, b, curve }) => {
      if (a === hub || b === hub) {
        expect(curve[a === hub ? 0 : 3]).toBe(target);
      }
    });
    expect(after.junctions.find((j) => j.node === hub)?.asphalt).not.toEqual(
      required(before.junctions[0]).asphalt,
    );
    expect(() => moveNode(graph, hub, point(63, 0))).toThrow(/at least 5 m/);
  });

  it('rounds two consecutive joins without creating junctions or interrupting the paint', () => {
    const first = addRoad(empty, p(0, 30), p(0, 0), 'street');
    const second = addRoad(first, { ...p(0, 0), node: 1 }, p(20, -25), 'street');
    const graph = addRoad(second, { ...p(20, -25), node: 2 }, p(60, -25), 'street');
    const result = layout(graph);
    expect(result.junctions).toHaveLength(0);
    expect(result.bends).toHaveLength(2);
    result.bends.forEach((bend, i) => {
      const start = required(result.streets[i]);
      const end = required(result.streets[i + 1]);
      expect(bend.phase).toBeCloseTo(
        start.phase + required(start.rows.at(-1)).s - required(start.rows[0]).s,
      );
      expect(end.phase).toBeCloseTo(bend.phase + required(bend.rows.at(-1)).s);
      for (const street of [start, end]) {
        expect(
          bend.asphalt.filter((a) =>
            street.asphalt.some((b) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-8),
          ),
        ).toHaveLength(2);
      }
    });
    const paint: Stroke[] = draw(graph, result).find(({ id }) => id === 'markings')?.strokes ?? [];
    expect(new Set(paint.flatMap(({ group }) => group ?? [])).size).toBe(2);
    expect(
      paint.filter(({ marking, dash }) => marking === 'M1' && dash?.join(' ') === '2 6'),
    ).toHaveLength(5);
    expect(paint.some(({ marking }) => marking === 'M2')).toBe(true);
    expect(paint.some(({ width }) => width === 0.29)).toBe(false);
    expect(outgoingRoads(graph, 1, 0)).toEqual([1]);
    expect(outgoingRoads(graph, 1, 1)).toEqual([0]);
  });

  it('keeps a width transition out of the junction count and honours one-way travel', () => {
    const first = addRoad(empty, p(-50, 0), p(0, 0), 'street');
    const join = { ...p(0, 0), node: 1 };
    const graph = addRoad(first, join, p(50, 0), 'oneWay');
    const result = layout(graph);
    expect(result.transitions).toHaveLength(1);
    expect(result.junctions).toHaveLength(0);
    expect(outgoingRoads(graph, 1, 0)).toEqual([1]);
    expect(outgoingRoads(graph, 1, 1)).toEqual([]);
    const incoming = addRoad(first, p(50, 0), join, 'oneWay');
    expect(outgoingRoads(incoming, 1, 0)).toEqual([]);
    expect(outgoingRoads(incoming, 1, 1)).toEqual([0]);
  });

  it('builds a level crossing in either order without joining the road and track', () => {
    const track = addRoad(empty, p(0, -50), p(0, 50), 'rail');
    const graphs = [
      addRoad(base(), p(0, -50), p(0, 50), 'rail'),
      addRoad(track, p(-100, 0), p(100, 0), 'street'),
    ];
    for (const graph of graphs) {
      const result = layout(graph);
      expect(result.crossings).toHaveLength(1);
      const hit = required(result.crossings[0]);
      expect(Math.hypot(hit.p.x, hit.p.y)).toBeLessThan(1e-8);
      expect(graph.nodes).toHaveLength(4);
      expect(graph.roads).toHaveLength(2);
      expect(result.junctions).toHaveLength(0);
      expect(outgoingRoads(graph, required(graph.roads[hit.road]).b, hit.road)).toEqual([]);
      expect(draw(graph, result).map(({ id }) => id)).toContain('rails');
      expect(layout(removeRoad(graph, hit.rail)).crossings).toHaveLength(0);
    }
  });

  it('rejects a track ending in the road or running along it', () => {
    expect(() => layout(addRoad(base(), p(0, -50), p(0, 0), 'rail'))).toThrow(/extend both lines/);
    expect(() => layout(addRoad(base(), p(-50, -6), p(50, 6), 'rail'))).toThrow(/30°/);
    expect(() =>
      addRoad(base(), p(0, -50), { ...p(0, 0), edge: { road: 0, t: 0.5 } }, 'rail'),
    ).toThrow(/cannot join/);
  });

  it('refuses unsnapped crossings, acute angles and short approaches', () => {
    expect(() => layout(addRoad(base(), p(0, -50), p(0, 50), 'street'))).toThrow(/overlap/);
    const mid = { ...p(0, 0), edge: { road: 0, t: 0.5 } };
    expect(() => layout(addRoad(base(), mid, p(90, 5), 'street'))).toThrow(/15°/);
    expect(() => layout(addRoad(base(), mid, p(0, 6), 'street'))).toThrow(/between junctions/);
  });
});
