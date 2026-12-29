import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { draw, drawLaneLinks } from './draw.ts';
import type { Coat, Stroke } from './draw.ts';
import { layout } from './geometry.ts';
import { laneLinks } from './lanes.ts';
import { point, required } from './math.ts';
import { addRoad, types } from './network.ts';
import type { RoadType } from './network.ts';
import { joinTram, pickTrack, planTramLink } from './tram.ts';
import { trackLinks } from './tracks.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });

function corridor(first: RoadType, second: RoadType = first, bend = false) {
  const graph = addRoad(empty, p(-60, 0), p(0, 0), first);
  return addRoad(graph, { ...p(0, 0), node: 1 }, bend ? p(0, 60) : p(60, 0), second);
}

const coat = (coats: Coat[], id: string): Coat | undefined => coats.find((c) => c.id === id);
const marks = (coats: Coat[], kind: string): Stroke[] =>
  coat(coats, 'markings')?.strokes.filter(({ marking }) => marking === kind) ?? [];

describe('six-lane roads and boulevards', () => {
  it('uses the same width, with white lane paint or a continuous centre reservation', () => {
    expect(types.sixLane.half).toBe(10.5);
    expect(types.boulevard.half).toBe(types.sixLane.half);
    const six = addRoad(empty, p(-60, 0), p(60, 0), 'sixLane');
    const road = draw(six, layout(six));
    expect(marks(road, 'M1')).toHaveLength(4);
    expect(marks(road, 'M8')).toHaveLength(2);
    expect(coat(road, 'reservation')).toBeUndefined();
    const boulevard = corridor('boulevard', 'boulevard', true);
    const result = layout(boulevard);
    expect(result.bends).toHaveLength(1);
    const coats = draw(boulevard, result);
    // Both approaches and the connecting bend.
    expect(coat(coats, 'reservation')?.fills).toHaveLength(3);
    expect(marks(coats, 'M8')).toHaveLength(0);
  });

  it('routes all three traffic lanes on a six-lane road and skips both reserved slots on a boulevard', () => {
    const graph = corridor('sixLane', 'boulevard');
    const plan = laneLinks(graph, layout(graph));
    expect(plan.incoming.filter(({ road }) => road === 0).map(({ lane }) => lane)).toEqual([
      3, 4, 5,
    ]);
    expect(plan.incoming.filter(({ road }) => road === 1).map(({ lane }) => lane)).toEqual([1, 0]);
    expect(plan.outgoing.filter(({ road }) => road === 1).map(({ lane }) => lane)).toEqual([4, 5]);
    const movements = (road: number) =>
      plan.incoming
        .filter((p) => p.road === road)
        .map((from) =>
          required(plan.exits.get(from.id)).map(({ to, turn, merge }) => {
            expect(to.road).not.toBe(road);
            expect(turn).toBe('straight');
            return [to.lane, merge === true];
          }),
        );
    expect(movements(0)).toEqual([[[4, false]], [[5, true]], [[5, true]]]);
    expect(movements(1)).toEqual([
      [
        [2, false],
        [1, false],
      ],
      [[0, false]],
    ]);
    const merges = drawLaneLinks(plan, 4).filter(
      ({ data }) => data?.['role'] === 'lane-link' && data['laneMerge'] !== undefined,
    );
    expect(merges).toHaveLength(2);
  });

  it('carries the lane boundaries across a boulevard transition and tapers the reservation to a nose', () => {
    const graph = corridor('boulevard', 'sixLane');
    const result = layout(graph);
    const coats = draw(graph, result);
    const paths = marks(coats, 'M1')
      .filter(({ group }) => group === 'transition:1')
      .map(({ points }) =>
        points
          .map(({ x, y }) => [Number(x.toFixed(3)), Number(y.toFixed(3))])
          .sort((p, q) => required(p[0]) - required(q[0])),
      );
    expect(paths).toHaveLength(4);
    expect(paths.map((points) => [points[0], points.at(-1)])).toEqual(
      expect.arrayContaining([
        [
          [-6, 7],
          [6, 7],
        ], // The outside lane remains separate when the inner lane opens up.
        [
          [-6, -7],
          [6, -3.5],
        ], // Preserve the inner boundary through the reverse merge.
      ]),
    );
    expect(
      paths.filter((points) => points[0]?.[0] !== -6 || points.at(-1)?.[0] !== 6),
    ).toHaveLength(2);
    const nose = (coat(coats, 'reservation')?.fills[1] ?? []).map(
      ({ x, y }) => `${x.toFixed(3)},${y.toFixed(3)}`,
    );
    expect(nose).toContain('0.000,0.000');
    expect(nose.filter((xy) => xy.startsWith('6.000,'))).toHaveLength(0);
    const tee = addRoad(graph, { ...p(0, 0), node: 1 }, p(0, -60), 'street');
    const teeMarks = coat(draw(tee, layout(tee)), 'markings')?.strokes ?? [];
    expect(teeMarks.filter(({ group }) => group?.startsWith('transition:') === true)).toHaveLength(
      0,
    );
  });

  it('allows independent directional tram tracks on both halves of the reservation', () => {
    const graph = corridor('boulevard');
    const result = layout(graph);
    const east = required(pickTrack(graph, result, point(-30, 1.75), 2));
    const west = required(pickTrack(graph, result, point(30, -1.75), 2));
    expect(east.lane).toBe(3);
    expect(west.lane).toBe(2);
    const eastLink = planTramLink(graph, result, east, { ...east, road: 1 });
    const westLink = planTramLink(graph, result, west, { ...west, road: 0 });
    expect(() => planTramLink(graph, result, east, west)).toThrow(/entering.*leaving/);
    const linked = joinTram(joinTram(graph, eastLink), westLink);
    const linkedLayout = layout(linked);
    const plan = trackLinks(linked, linkedLayout);
    expect(plan.incoming.map(({ lane, dir }) => [lane, dir.x])).toEqual([
      [3, 1],
      [2, -1],
    ]);
    expect(plan.exits.size).toBe(2);
    expect(coat(draw(linked, linkedLayout), 'reservation-track-bed')?.keep).toBeDefined();
  });
});
