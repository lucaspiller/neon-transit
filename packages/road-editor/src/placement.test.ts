import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { layout, RoadClearanceError } from './geometry.ts';
import { point } from './math.ts';
import { addRoad } from './network.ts';
import { placeRoad, snapRoadTarget } from './placement.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });

function tee(wide = false) {
  const base = addRoad(empty, p(-80, 0), p(80, 0), wide ? 'avenue' : 'street');
  return addRoad(
    base,
    { ...p(0, 0), edge: { road: 0, t: 0.5 } },
    p(wide ? 50 : 0, wide ? -34 : -50),
    'oneWay',
  );
}

describe('road placement near junctions', () => {
  it('reuses the existing node across the paved area of a skewed junction at any zoom', () => {
    const graph = tee(true);
    const result = layout(graph);
    const raw = { ...p(15, 0), edge: { road: 1, t: 15 / 80 } };
    expect(() => layout(addRoad(graph, p(15, 30), raw, 'oneWay'))).toThrow(RoadClearanceError);
    for (const zoom of [1.25, 6, 20]) {
      const target = snapRoadTarget(graph, result, raw.p, 'oneWay', zoom);
      expect(target.node).toBe(2);
      const placed = placeRoad(graph, p(15, 30), target, 'oneWay');
      expect(placed.layout?.junctions).toHaveLength(1);
      expect(placed.graph.roads.at(-1)?.b).toBe(2);
    }
  });

  it('previews and builds the same nearby fallback only when the split does not fit', () => {
    const graph = tee();
    const result = layout(graph);
    const close = snapRoadTarget(graph, result, point(12, 0), 'street', 6);
    expect(close.edge?.road).toBe(1);
    const preview = placeRoad(graph, p(12, 35), close, 'street', undefined, true);
    expect(preview.end.node).toBe(2);
    expect(placeRoad(graph, p(12, 35), close, 'street').graph).toEqual(preview.graph);
    const atStart = placeRoad(graph, close, p(12, 35), 'street');
    expect(atStart.start.node).toBe(2);
    const farther = snapRoadTarget(graph, result, point(30, 0), 'street', 6);
    const separate = placeRoad(graph, p(30, 35), farther, 'street');
    expect(separate.end).toBe(farther);
    expect(separate.layout?.junctions).toHaveLength(2);
    const beyondSnap = snapRoadTarget(graph, result, point(16, 0), 'street', 6);
    expect(() => placeRoad(graph, p(16, 35), beyondSnap, 'street')).toThrow(
      /Tap the existing node/,
    );
    expect(snapRoadTarget(graph, result, point(0, 0), 'rail', 6).node).toBeUndefined();
  });
});
