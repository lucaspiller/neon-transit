import { carries } from './network.ts';
import type { Network } from './network.ts';

/** The most roads that may meet at one junction: beyond this it turns into a shapeless plaza. */
export const MAX_ARMS = 5;

type Fail = (message: string, where: { nodes?: number[]; roads?: number[] }) => void;

/** Junctions with too many roads: each road end at a node counts, railways and paths don't. */
export function checkArms(graph: Network, fail: Fail): void {
  const arms = graph.nodes.map((): number[] => []);
  graph.roads.forEach((road, id) => {
    if (carries(road.type)) {
      arms[road.a]?.push(id);
      arms[road.b]?.push(id);
    }
  });
  arms.forEach((roads, node) => {
    if (roads.length > MAX_ARMS) {
      fail(
        `Too many roads at one junction: at most ${String(MAX_ARMS)} may meet (now ${String(roads.length)}).`,
        { nodes: [node], roads: [...new Set(roads)] },
      );
    }
  });
}
