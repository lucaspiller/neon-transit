import { required } from './math.ts';
import type { Network } from './network.ts';

// Curve order is just geometry. Rail-to-rail joins constrain relative direction;
// only a tram connection supplies a direction for the whole connected component.
export function railDirections(graph: Network): Map<number, number> {
  const ends = new Map<number, { road: number; sign: number }>();
  const edges = new Map<number, { road: number; sign: number }[]>();
  const anchors = new Map<number, number>();
  const conflict = (): never => {
    throw new Error('This join conflicts with the railway’s existing travel direction.');
  };
  const add = (a: number, b: number, sign: number): void => {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const list = edges.get(from) ?? [];
      list.push({ road: to, sign });
      edges.set(from, list);
    }
  };
  graph.roads.forEach(({ type, a, b }, road) => {
    if (type !== 'rail') {
      return;
    }
    for (const [node, sign] of [
      [a, 1],
      [b, -1],
    ] as const) {
      const other = ends.get(node);
      if (other !== undefined) {
        add(other.road, road, -other.sign * sign);
      }
      ends.set(node, { road, sign });
    }
  });
  for (const { a, b, railSigns = [1, 1] as const } of graph.tramLinks) {
    if (a.lane === null && b.lane === null) {
      add(a.road, b.road, railSigns[0] * railSigns[1]);
    } else {
      [a, b].forEach((port, i) => {
        if (port.lane === null) {
          const sign = railSigns[i] ?? 1;
          if (anchors.has(port.road) && anchors.get(port.road) !== sign) {
            conflict();
          }
          anchors.set(port.road, sign);
        }
      });
    }
  }
  const directions = new Map<number, number>();
  for (const root of new Set([...edges.keys(), ...anchors.keys()])) {
    if (directions.has(root)) {
      continue;
    }
    const relative = new Map([[root, 1]]);
    const pending = [root];
    let orientation = 0;
    while (pending.length > 0) {
      const road = required(pending.pop());
      const sign = required(relative.get(road));
      const anchor = anchors.get(road);
      if (anchor !== undefined) {
        if (orientation !== 0 && orientation !== anchor * sign) {
          conflict();
        }
        orientation = anchor * sign;
      }
      for (const next of edges.get(road) ?? []) {
        const assigned = relative.get(next.road);
        const expected = sign * next.sign;
        if (assigned === undefined) {
          relative.set(next.road, expected);
          pending.push(next.road);
        } else if (assigned !== expected) {
          conflict();
        }
      }
    }
    for (const [road, sign] of relative) {
      directions.set(road, orientation === 0 ? 0 : sign * orientation);
    }
  }
  return directions;
}
