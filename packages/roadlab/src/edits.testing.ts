import { expect } from 'vitest';
import { layout } from './geometry.ts';
import type { Layout, Problem } from './geometry.ts';
import { frame, length, required, sub } from './math.ts';
import { findLaneLinks } from './lanes.ts';
import type { LaneLinks } from './lanes.ts';
import { layoutMemo } from './memo.ts';
import { addRoad, moveNode, removeRoad, sameNetwork, setNodeHeight, types } from './network.ts';
import type { Network, RoadType, Target } from './network.ts';

// Helpers for tests that edit a network at random and check layouts kept in a memo.

/** A seeded random number in [0, 1). */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rand: () => number, list: readonly T[]): T =>
  required(list[Math.floor(rand() * list.length)]);

/** The roads with both ends inside the box, and their nodes, numbered afresh. */
export function crop(
  graph: Network,
  [l, t, r, b]: readonly [number, number, number, number],
): Network {
  const inside = (id: number): boolean => {
    const { x, y } = required(graph.nodes[id]);
    return x >= l && x <= r && y >= t && y <= b;
  };
  const ids = new Map<number, number>();
  const nodes: Network['nodes'] = [];
  const keep = (id: number): number => {
    let next = ids.get(id);
    if (next === undefined) {
      next = nodes.length;
      nodes.push(required(graph.nodes[id]));
      ids.set(id, next);
    }
    return next;
  };
  const roads = graph.roads
    .filter((road) => inside(road.a) && inside(road.b))
    .map((road) => ({ ...road, a: keep(road.a), b: keep(road.b) }));
  return { ...graph, nodes, roads, tramLanes: [], tramLinks: [] };
}

const roadTypes = Object.keys(types) as RoadType[];

/** One edit an editor could make: move a node, add or remove a road, change a type or height. */
export function randomEdit(graph: Network, rand: () => number): Network {
  const used = new Set(graph.roads.flatMap((road) => [road.a, road.b]));
  const nodes = [...used];
  const kind = rand();
  if (kind < 0.35 && nodes.length > 0) {
    const id = pick(rand, nodes);
    const node = required(graph.nodes[id]);
    return moveNode(graph, id, {
      x: node.x + (rand() - 0.5) * 24,
      y: node.y + (rand() - 0.5) * 24,
    });
  }
  if (kind < 0.55 && nodes.length > 0) {
    const a = pick(rand, nodes);
    const from = required(graph.nodes[a]);
    const rail = graph.roads.some((road) => (road.a === a || road.b === a) && road.type === 'rail');
    const type = rail
      ? 'rail'
      : pick(
          rand,
          roadTypes.filter((t) => t !== 'rail'),
        );
    const start: Target = { p: from, node: a };
    let end: Target;
    const where = rand();
    if (where < 0.3) {
      // Onto a nearby node.
      const near = nodes.filter((id) => {
        const d = length(sub(required(graph.nodes[id]), from));
        return id !== a && d > 20 && d < 160;
      });
      if (near.length === 0) return graph;
      const b = pick(rand, near);
      end = { p: required(graph.nodes[b]), node: b };
    } else if (where < 0.55 && graph.roads.length > 0) {
      // Onto another road, splitting it.
      const road = Math.floor(rand() * graph.roads.length);
      const t = 0.3 + rand() * 0.4;
      if (!sameNetwork(required(graph.roads[road]).type, type)) return graph;
      end = { p: frame(required(graph.roads[road]).curve, t).p, edge: { road, t } };
    } else {
      const angle = rand() * Math.PI * 2;
      const d = 30 + rand() * 60;
      end = { p: { x: from.x + Math.cos(angle) * d, y: from.y + Math.sin(angle) * d } };
    }
    return addRoad(graph, start, end, type);
  }
  if (kind < 0.7 && graph.roads.length > 1) {
    return removeRoad(graph, Math.floor(rand() * graph.roads.length));
  }
  if (kind < 0.85 && graph.roads.length > 0) {
    const id = Math.floor(rand() * graph.roads.length);
    const road = required(graph.roads[id]);
    const type = pick(
      rand,
      roadTypes.filter((t) => t !== road.type && sameNetwork(t, road.type)),
    );
    const roads = graph.roads.with(id, { ...road, type });
    return { ...graph, roads };
  }
  if (nodes.length === 0) return graph;
  return setNodeHeight(graph, pick(rand, nodes), pick(rand, [0, 0, 3, 6, 8]));
}

/** Deep equality, at least as strict as toEqual and much faster on a whole city's layout. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [key, value] of a) {
      if (!b.has(key) || !same(value, b.get(key))) return false;
    }
    return true;
  }
  if (a instanceof Set || ArrayBuffer.isView(a)) {
    return same([...(a as Iterable<unknown>)], [...(b as Iterable<unknown>)]);
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return keys.every((key) => Object.hasOwn(y, key) && same(x[key], y[key]));
}

type Outcome = { layout: Layout; problems: Problem[] } | { error: string };

function laidOut(graph: Network, memo?: ReturnType<typeof layoutMemo>): Outcome {
  const problems: Problem[] = [];
  try {
    return { layout: layout(graph, { problems, ...(memo && { memo }) }), problems };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** Lane links as text, for comparing two. */
const linksText = (links: LaneLinks): string =>
  JSON.stringify([links.incoming, links.outgoing, [...links.exits]]);

/**
 * Edits the network at random `steps` times, laying it out after each edit with one memo, and
 * checks every `every`-th layout and the last against one made from scratch. Edits the editor
 * would refuse are skipped. Returns how many edits were laid out.
 */
export function checkEdits(start: Network, steps: number, seed: number, every = 1): number {
  const rand = random(seed);
  const memo = layoutMemo();
  let graph = start;
  let done = 0;
  for (let attempt = 0; done < steps && attempt < steps * 4; attempt++) {
    if (attempt > 0) {
      try {
        graph = randomEdit(graph, rand);
      } catch {
        continue;
      }
    }
    const kept = laidOut(graph, memo);
    const keptLinks = 'layout' in kept ? findLaneLinks(graph, kept.layout) : undefined;
    done++;
    if (done % every !== 0 && done < steps) continue;
    const fresh = laidOut(graph);
    // toEqual is slow on a whole city: it only runs to show what differs.
    if (!same(kept, fresh)) {
      expect(kept, `edit ${String(done - 1)} of seed ${String(seed)}`).toEqual(fresh);
    }
    if (keptLinks !== undefined && 'layout' in fresh) {
      const freshLinks = findLaneLinks(graph, fresh.layout, false);
      if (linksText(keptLinks) !== linksText(freshLinks)) {
        expect(keptLinks, `links after edit ${String(done - 1)} of seed ${String(seed)}`).toEqual(
          freshLinks,
        );
      }
    }
  }
  return done;
}

/**
 * Lays out the graph after each of `steps` random edits both quietly and with its problems, and
 * checks the two layouts match. Returns how many edits it checked.
 */
export function checkQuiet(start: Network, steps: number, seed: number): number {
  const rand = random(seed);
  let graph = start;
  let done = 0;
  const memo = layoutMemo(true);
  for (let attempt = 0; done < steps && attempt < steps * 4; attempt++) {
    if (attempt > 0) {
      try {
        graph = randomEdit(graph, rand);
      } catch {
        continue;
      }
    }
    const full = laidOut(graph);
    let quiet: Outcome;
    try {
      // Every other one from the memo kept over the edits, so both ways are checked.
      const options = done % 2 === 0 ? { quiet: true, memo } : { quiet: true };
      quiet = { layout: layout(graph, options), problems: [] };
    } catch (error) {
      quiet = { error: (error as Error).message };
    }
    done++;
    const fullLayout = 'layout' in full ? full.layout : full;
    const quietLayout = 'layout' in quiet ? quiet.layout : quiet;
    if (!same(quietLayout, fullLayout)) {
      expect(quietLayout, `edit ${String(done - 1)} of seed ${String(seed)}`).toEqual(fullLayout);
    }
  }
  return done;
}
