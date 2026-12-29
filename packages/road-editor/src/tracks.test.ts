import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { drawLaneLinks } from './draw.ts';
import { layout } from './geometry.ts';
import { point, required } from './math.ts';
import { addRoad, removeRoad } from './network.ts';
import { railDirections } from './rail.ts';
import { joinTram, layTram, planTramLink } from './tram.ts';
import { trackLinks } from './tracks.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });

describe('track links', () => {
  it('joins either railway end without assigning travel direction', () => {
    const rail = addRoad(empty, p(-60, 0), p(0, 0), 'rail');
    const connected = addRoad(rail, p(55, 37), { ...p(0, 0), node: 1 }, 'rail');
    const result = layout(connected);
    const plan = trackLinks(connected, result);
    const source = required(plan.incoming[0]);
    expect(source).toMatchObject({ road: 0, lane: -1 });
    expect(Math.hypot(source.dir.x, source.dir.y)).toBe(0);
    const move = required(plan.exits.get(source.id)?.[0]);
    expect(move.to.road).toBe(1);
    expect(move.path?.length).toBeGreaterThan(2);
    expect(drawLaneLinks(plan, 4).some(({ data }) => data?.['laneSource'] === source.id)).toBe(
      true,
    );
    const solo = trackLinks(rail, layout(rail));
    expect(solo.incoming).toHaveLength(1);
    expect(solo.exits.size).toBe(0);
  });

  it('propagates tram direction through a neutral switch and segments drawn end-to-end', () => {
    const road = addRoad(empty, p(-60, 0), p(60, 0), 'street');
    const first = addRoad(road, p(10, 40), p(10, 14), 'rail');
    const extended = addRoad(first, p(10, 65), { ...p(10, 40), node: 2 }, 'rail');
    const graph = addRoad(extended, { ...p(10, 65), node: 4 }, p(10, 90), 'rail');
    const switched = addRoad(graph, p(10, 98), p(10, 130), 'rail');
    const result = layout(switched);
    const a = { road: 3, lane: null, t: 1 };
    const b = { road: 4, lane: null, t: 0 };
    const neutral = joinTram(switched, planTramLink(switched, result, b, a));
    expect(railDirections(neutral).get(4)).toBe(0);
    const tram = { road: 0, lane: 1, t: 0.45 };
    const linked = joinTram(
      neutral,
      planTramLink(neutral, result, tram, { road: 1, lane: null, t: 1 }),
    );
    const directions = railDirections(linked);
    expect([1, 2, 3, 4].map((id) => directions.get(id))).toEqual([-1, -1, 1, 1]);
    const plan = trackLinks(linked, result);
    const source = required(plan.incoming.find((port) => port.road === 3 && port.p.y === 90));
    expect(source.dir.y).toBe(1);
    expect(plan.exits.get(source.id)?.[0]?.to.road).toBe(4);
    expect(railDirections(removeRoad(linked, 0)).get(3)).toBe(0);
  });

  it('preserves left-side tram travel when a road is split', () => {
    const graph = layTram(addRoad(empty, p(-60, 0), p(60, 0), 'street'), {
      road: 0,
      lane: 0,
      t: 0.5,
    });
    const cut = addRoad(graph, { ...p(0, 0), edge: { road: 0, t: 0.5 } }, p(0, -50), 'street');
    const plan = trackLinks(cut, layout(cut));
    const source = required(plan.incoming[0]);
    expect(source).toMatchObject({ road: 1, lane: 0, dir: { x: -1 } });
    expect(plan.exits.get(source.id)?.[0]?.to.road).toBe(0);
  });
});
