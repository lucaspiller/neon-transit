import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { drawLaneLinks } from './draw.ts';
import type { Mark } from './marks.ts';
import { layout } from './geometry.ts';
import { laneLinks } from './lanes.ts';
import { point, required } from './math.ts';
import { addRoad, edgeInset, laneOffset, types } from './network.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });

function boulevard() {
  const west = addRoad(empty, p(-55, 0), p(0, 0), 'avenue');
  return addRoad(west, { ...p(0, 0), node: 1 }, p(55, 0), 'avenue');
}

describe('lane links', () => {
  it('lets the inner lane turn left or go straight, while the outer lane only goes straight', () => {
    const graph = addRoad(boulevard(), { ...p(0, 0), node: 1 }, p(0, -50), 'lane');
    const plan = laneLinks(graph, layout(graph));
    const inner = required(plan.incoming.find((p) => p.node === 1 && p.road === 0 && p.rank === 0));
    const outer = required(plan.incoming.find((p) => p.node === 1 && p.road === 0 && p.rank === 1));
    expect(inner.lane).toBe(2);
    expect(outer.lane).toBe(3);
    const summary = (id: string) =>
      required(plan.exits.get(id)).map(({ turn, to }) => [turn, to.road, to.lane]);
    expect(summary(inner.id)).toEqual([
      ['straight', 1, 2],
      ['left', 2, 1],
    ]);
    expect(summary(outer.id)).toEqual([['straight', 1, 3]]);
    for (const [id, exits] of plan.exits) {
      const from = required(plan.incoming.find((p) => p.id === id));
      for (const { to } of exits) {
        expect(plan.outgoing).toContain(to);
        expect(plan.incoming).not.toContain(to);
        expect(to.road).not.toBe(from.road);
      }
    }
  });

  it('shows every valid path in the colour of its source lane until a lane is selected', () => {
    const graph = addRoad(boulevard(), { ...p(0, 0), node: 1 }, p(0, -50), 'lane');
    const plan = laneLinks(graph, layout(graph));
    const inner = required(plan.incoming.find((p) => p.road === 0 && p.rank === 0));
    const outer = required(plan.incoming.find((p) => p.road === 0 && p.rank === 1));
    const all = drawLaneLinks(plan, 4);
    const color = (source: string): string | undefined => {
      const marker = all.find(({ data }) => data?.['incomingLane'] === source);
      return marker?.kind === 'dot' ? marker.stroke : undefined;
    };
    const links = (marks: Mark[]) => marks.filter(({ data }) => data?.['role'] === 'lane-link');
    const lines = links(all);
    expect(lines).toHaveLength([...plan.exits.values()].flat().length);
    expect(color(inner.id)).not.toEqual(color(outer.id));
    for (const link of lines) {
      expect(link.kind === 'line' && link.color).toEqual(
        color(required(link.data?.['laneSource'])),
      );
    }
    const selected = links(drawLaneLinks(plan, 4, inner));
    expect(selected).toHaveLength(2);
    expect(selected.filter(({ data }) => data?.['laneSource'] === outer.id)).toHaveLength(0);
  });

  it('mirrors lane positions in the opposite direction and reserves right turns for the outer lane', () => {
    const graph = addRoad(boulevard(), { ...p(0, 0), node: 1 }, p(0, -50), 'lane');
    const plan = laneLinks(graph, layout(graph));
    const inner = required(plan.incoming.find((p) => p.road === 1 && p.rank === 0));
    const outer = required(plan.incoming.find((p) => p.road === 1 && p.rank === 1));
    expect(inner.lane).toBe(1);
    expect(outer.lane).toBe(0);
    expect(required(plan.exits.get(inner.id)).map(({ turn }) => turn)).toEqual(['straight']);
    expect(required(plan.exits.get(outer.id)).map(({ turn }) => turn)).toEqual([
      'straight',
      'right',
    ]);
  });

  it('does not offer an exit against a one-way approach or through a level crossing', () => {
    const tee = addRoad(boulevard(), p(0, -50), { ...p(0, 0), node: 1 }, 'oneWay');
    const graph = addRoad(tee, p(28, -25), p(28, 25), 'rail');
    const geometry = layout(graph);
    const plan = laneLinks(graph, geometry);
    expect(geometry.crossings).toHaveLength(1);
    expect(plan.incoming.filter((p) => p.road === 2)).toHaveLength(2);
    expect(plan.outgoing.some((p) => p.road === 2)).toBe(false);
    expect(plan.incoming.some((p) => p.road === 3)).toBe(false);
    expect([...plan.exits.values()].flat().some(({ to }) => to.road === 2 || to.road === 3)).toBe(
      false,
    );
  });

  it('treats a two-arm bend as a continuation, even through a right angle', () => {
    const first = addRoad(empty, p(-50, 0), p(0, 0), 'avenue');
    const graph = addRoad(first, { ...p(0, 0), node: 1 }, p(0, -50), 'avenue');
    const geometry = layout(graph);
    const plan = laneLinks(graph, geometry);
    expect(geometry.junctions).toHaveLength(0);
    expect(plan.incoming).toHaveLength(4);
    for (const from of plan.incoming) {
      expect(required(plan.exits.get(from.id)).map(({ turn, to }) => [turn, to.rank])).toEqual([
        ['straight', from.rank],
      ]);
    }
  });

  it('gives a slip road one lane, leaving its start and arriving at its end', () => {
    const avenue = addRoad(empty, p(-150, 0), p(150, 0), 'avenue');
    const graph = addRoad(
      avenue,
      { ...p(0, 0), edge: { road: 0, t: 0.5 } },
      p(60, -80),
      'slip',
      point(25, -40),
    );
    const links = laneLinks(graph, layout(graph));
    const onSlip = (ports: { road: number; lane: number }[]) =>
      ports.filter((port) => graph.roads[port.road]?.type === 'slip').map((port) => port.lane);
    // Only the junction end has ports: one lane out of the junction, none back into it.
    expect(onSlip(links.outgoing)).toEqual([0]);
    expect(onSlip(links.incoming)).toEqual([]);
  });
});

describe('street with parking', () => {
  it('keeps the traffic lanes and edge lines inside the parking strips', () => {
    expect(types.street.half).toBe(6);
    expect(laneOffset('street', 0)).toBeCloseTo(-1.75);
    expect(laneOffset('street', 1)).toBeCloseTo(1.75);
    expect(edgeInset('street')).toBeCloseTo(2.82);
    expect(laneOffset('lane', 0)).toBeCloseTo(-1.5);
    expect(types.lane.half).toBe(3);
    expect(edgeInset('lane')).toBeCloseTo(0.32);
  });
});
