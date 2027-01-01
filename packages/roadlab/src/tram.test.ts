import { describe, expect, it } from 'vitest';
import { empty } from './demo.ts';
import { draw, drawTrams } from './draw.ts';
import type { Coat } from './draw.ts';
import { layout } from './geometry.ts';
import { dot, inside, length, normal, offset, point, required, stations, sub } from './math.ts';
import { addRoad, removeRoad, types } from './network.ts';
import { railDirections } from './rail.ts';
import {
  joinTram,
  laneTrack,
  layTram,
  linkTrack,
  pickTrack,
  planTramLink,
  trackConnection,
  tramApron,
  visibleLaneTrack,
} from './tram.ts';

const p = (x: number, y: number) => ({ p: point(x, y) });
const connectedRoads = () =>
  addRoad(addRoad(empty, p(-60, 0), p(0, 0), 'lane'), { ...p(0, 0), node: 1 }, p(60, 0), 'lane');
const first = { road: 0, lane: 1, t: 0.5 };
const second = { road: 1, lane: 1, t: 0.5 };

const coat = (coats: Coat[], id: string): Coat | undefined => coats.find((c) => c.id === id);

describe('tram track', () => {
  it('picks an individual lane, leaves a gap after separate placements, and draws it only after an explicit link', () => {
    const roads = connectedRoads();
    const geometry = layout(roads);
    expect(pickTrack(roads, geometry, point(-30, 1.75), 2)).toEqual(first);
    expect(pickTrack(roads, geometry, point(-30, -1.75), 2)).toMatchObject({ road: 0, lane: 0 });
    const laid = layTram(layTram(roads, first), second);
    expect(laid.tramLanes).toHaveLength(2);
    expect(laid.tramLinks).toHaveLength(0);
    const a = required(laneTrack(laid, geometry, first).at(-1)).p;
    const b = required(laneTrack(laid, geometry, second)[0]).p;
    expect(b.x - a.x).toBeGreaterThan(2);
    const link = planTramLink(laid, geometry, first, second);
    const joined = joinTram(laid, link);
    const rails = linkTrack(joined, geometry, link);
    expect(required(rails[0]).p).toEqual(a);
    expect(required(rails.at(-1)).p).toEqual(b);
    expect(
      drawTrams(joined, geometry).filter(({ data }) => data?.['tram'] === 'link'),
    ).toHaveLength(1);
    expect(joinTram(joined, { a: link.b, b: link.a })).toBe(joined);
  });

  it('spreads a two-to-one lane merge over the approach, trims stubs, and preserves the through track', () => {
    const build = (distance: number) =>
      addRoad(
        addRoad(empty, p(-distance, 0), p(0, 0), 'avenue'),
        { ...p(0, 0), node: 1 },
        p(distance, 0),
        'avenue',
      );
    const graph = build(60);
    const geometry = layout(graph);
    const inner = { ...first, lane: 2 };
    const outer = { ...first, lane: 3 };
    const receiver = { ...second, lane: 2 };
    const through = joinTram(graph, planTramLink(graph, geometry, inner, receiver));
    const link = planTramLink(through, geometry, outer, receiver);
    const merged = joinTram(through, link);
    const result = layout(merged);
    const { a, b, rows } = trackConnection(merged, result, link);
    expect(b.p.x - a.p.x).toBeGreaterThan(10);
    expect(a.p.x).toBeLessThan(-2);
    expect(required(visibleLaneTrack(merged, result, outer).at(-1)).p).toEqual(a.p);
    expect(required(visibleLaneTrack(merged, result, receiver)[0]).p.x).toBeCloseTo(1.15);
    for (let i = 1; i < rows.length; i++) {
      const p = required(rows[i - 1]);
      const q = required(rows[i]);
      const turn = Math.acos(Math.max(-1, Math.min(1, dot(p.dir, q.dir))));
      expect(turn).toBeLessThanOrEqual(length(sub(p.p, q.p)) / 9.99);
    }
    const short = build(5);
    expect(() => planTramLink(short, layout(short), outer, receiver)).toThrow(/more room/);
    expect(draw(merged, result).map(({ id }) => id)).toEqual(
      expect.arrayContaining(['street-rails', 'street-railheads']),
    );
  });

  it('turns a wide junction corner on the asphalt, and refuses a hairpin round an acute one', () => {
    // Six-lane roads west, east and north of node 1, and one 30 degrees off the east road.
    const west = addRoad(empty, p(-80, 0), p(0, 0), 'sixLane');
    const east = addRoad(west, { ...p(0, 0), node: 1 }, p(80, 0), 'sixLane');
    const graph = addRoad(east, { ...p(0, 0), node: 1 }, p(0, 80), 'sixLane');
    const geometry = layout(graph);
    const asphalt = [0, 2].map((road) => required(geometry.streets[road]).asphalt);
    const junction = required(geometry.junctions.find(({ node }) => node === 1)).asphalt;
    const lanes = types.sixLane.lanes;
    let turns = 0;
    for (let a = 0; a < lanes; a++) {
      for (let b = 0; b < lanes; b++) {
        let link;
        try {
          link = planTramLink(
            graph,
            geometry,
            { road: 0, lane: a, t: 1 },
            { road: 2, lane: b, t: 0 },
          );
        } catch {
          continue;
        }
        turns++;
        for (const row of trackConnection(graph, geometry, link).rows) {
          for (const across of [-0.7, 0.7]) {
            const rail = offset(row.p, normal(row.dir), across);
            expect([...asphalt, junction].some((poly) => inside(rail, poly))).toBe(true);
          }
        }
      }
    }
    expect(turns).toBeGreaterThan(0);

    const sharp = addRoad(
      graph,
      { ...p(0, 0), node: 1 },
      { p: point(80 * Math.cos(Math.PI / 6), 80 * Math.sin(Math.PI / 6)) },
      'sixLane',
    );
    const sharpLayout = layout(sharp);
    const hairpins = [0, 1, 2, 3, 4, 5].flatMap((a) =>
      [0, 1, 2, 3, 4, 5].map(
        (b) => () =>
          planTramLink(sharp, sharpLayout, { road: 1, lane: a, t: 1 }, { road: 3, lane: b, t: 0 }),
      ),
    );
    const refused = hairpins.filter((plan) => {
      try {
        plan();
        return false;
      } catch (error) {
        return /too tight to stay on the road/.test((error as Error).message);
      }
    });
    expect(refused.length).toBeGreaterThan(0);
  });

  it('rejects two incoming or two outgoing lanes and orders a valid link by traffic', () => {
    const graph = connectedRoads();
    const result = layout(graph);
    expect(() => planTramLink(graph, result, first, { ...second, lane: 0 })).toThrow(
      /entering.*leaving/,
    );
    expect(() => planTramLink(graph, result, { ...first, lane: 0 }, second)).toThrow(
      /entering.*leaving/,
    );
    expect(planTramLink(graph, result, second, first)).toEqual({
      a: { ...first, t: 1 },
      b: { ...second, t: 0 },
    });
    const backwards = planTramLink(graph, result, { ...first, lane: 0 }, { ...second, lane: 0 });
    expect(backwards).toEqual({ a: { ...second, lane: 0, t: 0 }, b: { ...first, lane: 0, t: 1 } });
    expect(required(linkTrack(graph, result, backwards)[0]).dir.x).toBeLessThan(0);
  });

  it('sets railway direction from the tram, then rejects a conflicting connection', () => {
    const graph = addRoad(connectedRoads(), p(33, 45), p(33, 12), 'rail');
    const result = layout(graph);
    const rail = { road: 2, lane: null, t: 1 };
    const tram = { ...second, t: 0.3 };
    expect(railDirections(graph).get(2)).toBeUndefined();
    const link = planTramLink(graph, result, tram, rail);
    expect(link).toEqual({ a: tram, b: rail, railSigns: [1, -1] });
    expect(planTramLink(graph, result, rail, tram)).toEqual(link);
    const linked = joinTram(graph, link);
    expect(railDirections(linked).get(2)).toBe(-1);
    expect(() => planTramLink(linked, result, { ...tram, lane: 0 }, rail)).toThrow(/wrong way/);
    const inbound = planTramLink(graph, result, { ...tram, lane: 0 }, rail);
    expect(inbound).toMatchObject({ a: rail, railSigns: [1, 1] });
    expect(coat(draw(joinTram(graph, inbound), result), 'pavement')?.cut).toBeDefined();
  });

  it('can link to a standalone railway without merging the road and railway graphs', () => {
    const graph = addRoad(connectedRoads(), p(33, -30), p(33, 30), 'rail');
    const geometry = layout(graph);
    const railway = required(pickTrack(graph, geometry, point(33, 14), 2));
    expect(railway).toMatchObject({ road: 2, lane: null });
    expect(geometry.crossings).toHaveLength(1);
    const link = planTramLink(graph, geometry, { ...second, t: 0.3 }, railway);
    const next = joinTram(graph, link);
    expect(next.tramLanes).toHaveLength(1);
    expect(next.tramLinks).toEqual([link]);
    expect(next.nodes).toBe(graph.nodes);
    expect(next.roads).toBe(graph.roads);
    expect(required(linkTrack(next, geometry, link).at(-1)).p.y).toBeCloseTo(14);
    expect(removeRoad(next, 2).tramLinks).toHaveLength(0);
    expect(removeRoad(next, 2).tramLanes).toHaveLength(1);
  });

  it('opens the kerb, edge paint and pavement only where a tram exits onto standalone rail', () => {
    const graph = addRoad(connectedRoads(), p(33, 12), p(33, 45), 'rail');
    const geometry = layout(graph);
    expect(geometry.crossings).toHaveLength(0);
    expect(coat(draw(graph, geometry), 'kerbs')?.cut).toBeUndefined();
    const link = planTramLink(
      graph,
      geometry,
      { ...second, t: 0.3 },
      { road: 2, lane: null, t: 0 },
    );
    const coats = draw(joinTram(graph, link), geometry);
    const reversed = draw(joinTram(graph, planTramLink(graph, geometry, link.b, link.a)), geometry);
    expect(coat(coats, 'concrete')?.fills).toBeDefined();
    expect(coat(reversed, 'concrete')?.fills).toEqual(coat(coats, 'concrete')?.fills);
    const ids = coats.map(({ id }) => id);
    // Asphalt goes back over the opened pavement, so the kerb gap shows only off the road.
    expect(ids.indexOf('pavement')).toBe(ids.indexOf('asphalt') - 1);
    expect(coat(coats, 'pavement')?.cut).toBeDefined();
    // The pavement also loses the asphalt, leaving the raised sidewalk.
    const opened = coat(coats, 'kerbs')?.cut ?? [];
    expect(opened.length).toBeGreaterThan(0);
    expect(coat(coats, 'pavement')?.cut).toEqual(expect.arrayContaining(opened));
    expect(coat(coats, 'markings')?.cut).toEqual(expect.arrayContaining(opened));
    // Connector sleepers stay inside the connector bed and give way to the railway's own.
    const connector = coat(coats, 'connector-sleepers');
    expect(connector?.keep).toBeDefined();
    expect(connector?.cut).toBeDefined();
    expect(connector?.strokes[0]?.dash).toEqual([0.24, 0.41]);
  });

  it('ends the concrete three metres beyond the pavement, or at the railway if closer', () => {
    const pavement = [[point(-1, -2), point(5, -2), point(5, 2), point(-1, 2)]];
    const rows = stations([point(0, 0), point(4, 0), point(8, 0), point(12, 0)]);
    expect(required(tramApron(rows, pavement).at(-1)).p.x).toBeCloseTo(8, 2);
    const short = stations([point(0, 0), point(2, 0), point(4, 0), point(6, 0)]);
    expect(tramApron(short, pavement)).toEqual(short);
  });

  it('preserves a laid track when a later road edit splits its segment', () => {
    const graph = connectedRoads();
    const joined = joinTram(graph, planTramLink(graph, layout(graph), first, second));
    const split = addRoad(joined, { ...p(-30, 0), edge: { road: 0, t: 0.5 } }, p(-30, 30), 'lane');
    expect(split.tramLanes.map(({ road }) => road)).toEqual([0, 1, 2]);
    expect(split.tramLinks.map(({ a, b }) => [a.road, b.road])).toEqual([
      [1, 2],
      [0, 1],
    ]);
    expect(layout(split).junctions).toHaveLength(1);
    expect(removeRoad(split, 0).tramLinks.map(({ a, b }) => [a.road, b.road])).toEqual([[0, 1]]);
  });
});
