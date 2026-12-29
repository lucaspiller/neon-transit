import { required, frame, point } from './math.ts';
import { addRoad } from './network.ts';
import type { Network } from './network.ts';

export const empty: Network = { nodes: [], roads: [], tramLanes: [], tramLinks: [] };

export function example(): Network {
  const west = point(-73, 0);
  const east = point(65, 0);
  const boulevard = addRoad(empty, { p: west }, { p: east }, 'avenue');
  const t = 73 / 138;
  const hub = frame(required(boulevard.roads[0]).curve, t).p;
  const tee = addRoad(boulevard, { p: hub, edge: { road: 0, t } }, { p: point(0, 55) }, 'street');
  const fork = addRoad(tee, { p: hub, node: 2 }, { p: point(54, -48) }, 'oneWay', point(34, -22));
  const city = addRoad(
    fork,
    { p: west, node: 0 },
    { p: point(-118, -36) },
    'avenue',
    point(-103, 0),
  );
  const railway = addRoad(city, { p: point(-35, 36) }, { p: point(40, 40) }, 'rail');
  // A street on a bridge over the avenue and the railway, ramping up from the ground each side.
  const south = addRoad(railway, { p: point(-20, -165) }, { p: point(-20, -40), h: 6 }, 'street');
  const span = addRoad(
    south,
    { p: point(-20, -40), node: south.nodes.length - 1 },
    { p: point(-20, 80), h: 6 },
    'street',
  );
  return addRoad(
    span,
    { p: point(-20, 80), node: span.nodes.length - 1 },
    { p: point(-20, 205) },
    'street',
  );
}
