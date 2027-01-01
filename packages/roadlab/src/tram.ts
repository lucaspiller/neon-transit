import { PortableMath } from './portable-math.ts';
import type { Layout } from './geometry.ts';
import {
  add,
  atDistance,
  cross,
  dot,
  frame,
  hasBendRadius,
  inside,
  length,
  mix,
  mul,
  nearest,
  normal,
  offset,
  required,
  stations,
  sub,
  unit,
} from './math.ts';
import type { Curve, Point, Station } from './math.ts';
import { carriageHalf, laneOffset, travelDirection, types } from './network.ts';
import type { Network, TrackPoint, TramLane, TramLink } from './network.ts';

import { elevation } from './elevation.ts';
import { railDirections } from './rail.ts';

const inset = 1.15;

export function pickTrack(
  graph: Network,
  layout: Layout,
  p: Point,
  railTolerance: number,
  height?: number,
): TrackPoint | undefined {
  let best: { target: TrackPoint; distance: number } | undefined;
  const lift = height === undefined ? undefined : elevation(graph, layout);
  graph.roads.forEach((road, i) => {
    const { rows } = required(layout.streets[i]);
    const hit = nearest(rows, p);
    if (lift !== undefined && Math.abs(lift.road(i, hit.t) - (height ?? 0)) >= 2) return;
    const type = types[road.type];
    const rail = road.type === 'rail';
    if (
      hit.distance > (rail ? railTolerance : type.half) ||
      (best !== undefined && hit.distance >= best.distance)
    ) {
      return;
    }
    const center = frame(road.curve, hit.t);
    const lateral = dot(sub(p, center.p), normal(center.dir));
    const lane = rail
      ? null
      : Math.max(
          0,
          Math.min(type.lanes - 1, Math.floor((lateral + carriageHalf(road.type)) / type.lane)),
        );
    const t =
      rail && length(sub(center.p, road.curve[0])) < 1.5
        ? 0
        : rail && length(sub(center.p, road.curve[3])) < 1.5
          ? 1
          : hit.t;
    best = { target: { road: i, lane, t }, distance: hit.distance };
  });
  return best?.target;
}

function laneBase(graph: Network, layout: Layout, road: number): Station[] {
  const { rows } = required(layout.streets[road]);
  const first = required(rows[0]);
  const last = required(rows.at(-1));
  const gap = Math.min(inset, (last.s - first.s) / 4);
  const samples = required(layout.samples[road]);
  const curve = required(graph.roads[road]).curve;
  const a = atDistance(curve, samples, first.s + gap);
  const b = atDistance(curve, samples, last.s - gap);
  return [a, ...rows.filter(({ s }) => s > a.s && s < b.s), b];
}

function laneStation(graph: Network, lane: TramLane, row: Station): Station {
  const type = required(graph.roads[lane.road]).type;
  return { ...row, p: offset(row.p, row.dir, laneOffset(type, lane.lane)) };
}

export function laneTrack(
  graph: Network,
  layout: Layout,
  lane: TramLane,
  from = 0,
  to = 1,
): Station[] {
  const base = laneBase(graph, layout, lane.road);
  const lo = Math.max(required(base[0]).t, from);
  const hi = Math.min(required(base.at(-1)).t, to);
  if (lo >= hi) {
    return [];
  }
  const curve = required(graph.roads[lane.road]).curve;
  const at = (t: number): Station => ({ t, s: 0, ...frame(curve, t) });
  const rows = [at(lo), ...base.filter(({ t }) => t > lo && t < hi), at(hi)].map((row) =>
    laneStation(graph, lane, row),
  );
  for (let i = 1; i < rows.length; i++) {
    const previous = required(rows[i - 1]);
    const row = required(rows[i]);
    row.s = previous.s + length(sub(row.p, previous.p));
  }
  return travelDirection(required(graph.roads[lane.road]).type, lane.lane) === 1
    ? rows
    : reverseTrack(rows);
}

function attachmentRange(graph: Network, layout: Layout, target: TrackPoint): Station[] {
  return target.lane === null
    ? required(layout.streets[target.road]).rows
    : laneBase(graph, layout, target.road);
}

function attachmentStation(
  graph: Network,
  target: TrackPoint,
  row: Station,
  railSign = 1,
): Station {
  const type = required(graph.roads[target.road]).type;
  const offsetRow =
    target.lane === null ? row : laneStation(graph, { road: target.road, lane: target.lane }, row);
  return { ...offsetRow, dir: mul(row.dir, railSign * travelDirection(type, target.lane)) };
}

export function trackAttachment(
  graph: Network,
  layout: Layout,
  target: TrackPoint,
): { p: Point; dir: Point } {
  const rows = attachmentRange(graph, layout, target);
  const t = Math.max(required(rows[0]).t, Math.min(required(rows.at(-1)).t, target.t));
  return attachmentStation(graph, target, {
    t,
    s: 0,
    ...frame(required(graph.roads[target.road]).curve, t),
  });
}

export function reverseTrack(rows: Station[]): Station[] {
  const end = required(rows.at(-1)).s;
  return rows
    .toReversed()
    .map((row) => ({ ...row, s: end - row.s, t: 1 - row.t, dir: mul(row.dir, -1) }));
}

export interface TrackConnection {
  a: Station;
  b: Station;
  rows: Station[];
}

export const trackBendRadius = 10;
const atTrackEnd = (t: number): boolean => t === 0 || t === 1;

// A tangent fillet handles unequal approaches (e.g. a short portal at a fixed rail end): straight
// runs, then an arc. `share` of the widest arc that fits between the two approaches, but no
// tighter than a tram can take.
function trackFillet(a: Station, b: Station, share = 1): Station[] | undefined {
  const det = cross(a.dir, b.dir);
  if (Math.abs(det) < 1e-4) {
    return undefined;
  }
  const delta = sub(b.p, a.p);
  const approach = cross(delta, b.dir) / det;
  const departure = cross(a.dir, delta) / det;
  const turn = PortableMath.atan2(Math.abs(det), dot(a.dir, b.dir));
  const widest = Math.min(approach, departure) / PortableMath.tan(turn / 2);
  if (widest < trackBendRadius) {
    return undefined;
  }
  const r = Math.max(trackBendRadius, widest * share);
  if (share < 1 && r >= widest) {
    return undefined;
  }
  const trim = r * PortableMath.tan(turn / 2);
  const before = approach - trim;
  const after = departure - trim;
  const start = add(a.p, mul(a.dir, before));
  const end = sub(b.p, mul(b.dir, after));
  const h = ((4 * r) / 3) * PortableMath.tan(turn / 4);
  const curve: Curve = [start, add(start, mul(a.dir, h)), sub(end, mul(b.dir, h)), end];
  if (!hasBendRadius(curve, trackBendRadius)) {
    return undefined;
  }
  const rows = stations(curve, 0.5).map((row) => ({ ...row, s: row.s + before }));
  if (before > 1e-6) {
    rows.unshift({ ...a, s: 0 });
  }
  if (after > 1e-6) {
    rows.push({ ...b, s: required(rows.at(-1)).s + after });
  }
  const endS = required(rows.at(-1)).s;
  return rows.map((row) => ({ ...row, t: row.s / endS }));
}

// Shares of the widest fillet tried after it, narrower each time; 0 is the tightest bend.
const filletSteps = [0.8, 0.64, 0.5, 0.4, 0.32, 0.25, 0.2, 0.16, 0.12, 0.08, 0];
const halfGauge = 0.7175;

// The asphalt a link between two lanes may run on: both streets and the node they meet at.
function linkSurface(graph: Network, layout: Layout, link: TramLink): Point[][] | undefined {
  if (link.a.lane === null || link.b.lane === null) {
    return undefined;
  }
  const a = required(graph.roads[link.a.road]);
  const b = required(graph.roads[link.b.road]);
  const node = [a.a, a.b].find((n) => n === b.a || n === b.b);
  if (node === undefined) {
    return undefined;
  }
  return [
    required(layout.streets[link.a.road]).asphalt,
    required(layout.streets[link.b.road]).asphalt,
    ...[...layout.junctions, ...layout.transitions, ...layout.bends]
      .filter((piece) => piece.node === node)
      .map((piece) => piece.asphalt),
  ];
}

// Rail points (every half metre, on either rail) a planned turn may put over the kerb: a tight
// turn from a kerb lane clips the corner a little, a hairpin sweeps across the pavement.
const offRoadAllowance = 8;

// How many rail points of `rows` fall off the asphalt.
function offSurface(rows: readonly Station[], surface: Point[][]): number {
  let off = 0;
  for (const row of rows) {
    const side = normal(row.dir);
    for (const across of [-halfGauge, halfGauge]) {
      const p = add(row.p, mul(side, across));
      if (!surface.some((poly) => inside(p, poly))) {
        off++;
      }
    }
  }
  return off;
}

export function trackConnection(graph: Network, layout: Layout, link: TramLink): TrackConnection {
  const cached = layout.trackConnections.get(link);
  if (cached !== undefined) {
    return cached;
  }
  const attachment = (target: TrackPoint, sign: number, source: boolean) => {
    const { curve, type } = required(graph.roads[target.road]);
    const samples = required(layout.samples[target.road]);
    const bounds = attachmentRange(graph, layout, target);
    const lo = required(bounds[0]);
    const hi = required(bounds.at(-1));
    const t = Math.max(lo.t, Math.min(hi.t, target.t));
    const i = Math.max(
      1,
      samples.findIndex(({ t: q }) => q >= t),
    );
    const left = required(samples[i - 1]);
    const right = required(samples[i]);
    const center = left.s + (right.s - left.s) * ((t - left.t) / (right.t - left.t));
    const step = sign * travelDirection(type, target.lane) * (source ? -1 : 1);
    // Keep a railway end welded to the extension; only a turnout can slide along the rail.
    const room =
      target.lane === null && atTrackEnd(target.t) ? 0 : step > 0 ? hi.s - center : center - lo.s;
    return {
      room: Math.max(0, room),
      at: (setback: number): Station =>
        attachmentStation(
          graph,
          target,
          setback === 0
            ? { t, s: center, ...frame(curve, t) }
            : atDistance(curve, samples, center + step * setback),
          sign,
        ),
    };
  };
  const surface = linkSurface(graph, layout, link);
  const [aSign, bSign] = link.railSigns ?? [1, 1];
  const from = attachment(link.a, aSign, true);
  const to = attachment(link.b, bSign, false);
  for (let setback = 0; setback <= 36; setback += 2) {
    const low = Math.max(0, setback - to.room);
    const high = Math.min(from.room, setback);
    if (low > high) {
      break;
    }
    for (const share of setback === 0 ? [0] : [0.5, 0, 1, 0.25, 0.75]) {
      const shift = Math.max(low, Math.min(high, setback * share));
      const a = from.at(shift);
      const b = to.at(setback - shift);
      const distance = length(sub(b.p, a.p));
      const candidates: Station[][] = [];
      for (const scale of [0.42, 1 / 3, 0.5, 0.6]) {
        const h = distance * scale;
        const curve: Curve = [a.p, add(a.p, mul(a.dir, h)), sub(b.p, mul(b.dir, h)), b.p];
        if (hasBendRadius(curve, trackBendRadius)) {
          candidates.push(stations(curve, 0.5));
          if (surface === undefined) break;
        }
      }
      const widest = candidates.length > 0 && surface === undefined ? undefined : trackFillet(a, b);
      if (widest !== undefined) {
        candidates.push(widest);
      }
      // A corner tighter than the curve cuts across the pavement: turn tighter, later, instead.
      if (surface !== undefined && widest !== undefined) {
        for (const share of filletSteps) {
          const rows = trackFillet(a, b, share);
          if (rows !== undefined) candidates.push(rows);
        }
      }
      let best: { rows: Station[]; off: number } | undefined;
      for (const rows of candidates) {
        const off = surface === undefined ? 0 : offSurface(rows, surface);
        if (best === undefined || off < best.off) best = { rows, off };
        if (off === 0) break;
      }
      if (best !== undefined) {
        return { a, b, rows: best.rows };
      }
    }
  }
  throw new Error(
    'This track link needs more room for a smooth curve. Choose farther apart tracks or extend the approach.',
  );
}

// A terminal lane ends at the farthest fitted attachment, not at the old stub.
// A through lane keeps its full length so an interior turnout does not erase it.
export function visibleLaneTrack(graph: Network, layout: Layout, lane: TramLane): Station[] {
  const ports = graph.tramLinks.flatMap((link) =>
    (['a', 'b'] as const).flatMap((side) => {
      const port = link[side];
      return port.road === lane.road && port.lane === lane.lane
        ? [{ requested: port.t, actual: trackConnection(graph, layout, link)[side].t }]
        : [];
    }),
  );
  return laneTrack(
    graph,
    layout,
    lane,
    ports.some(({ requested }) => requested === 0)
      ? Math.min(...ports.map(({ actual }) => actual))
      : 0,
    ports.some(({ requested }) => requested === 1)
      ? Math.max(...ports.map(({ actual }) => actual))
      : 1,
  );
}

export function linkTrack(graph: Network, layout: Layout, link: TramLink): Station[] {
  return trackConnection(graph, layout, link).rows;
}

const apronLength = 3;

// Rows run from the lane toward the railway, regardless of which one was picked first.
export function tramApron(rows: Station[], pavement: Point[][]): Station[] {
  const inRoad = (p: Point): boolean => pavement.some((poly) => inside(p, poly));
  const firstOutside = rows.findIndex(({ p }) => !inRoad(p));
  const last = required(rows.at(-1));
  let edgeDistance = last.s;
  if (firstOutside === 0) {
    edgeDistance = required(rows[0]).s;
  } else if (firstOutside > 0) {
    const a = required(rows[firstOutside - 1]);
    const b = required(rows[firstOutside]);
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (inRoad(mix(a.p, b.p, mid))) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    edgeDistance = a.s + (b.s - a.s) * hi;
  }
  const end = edgeDistance + apronLength;
  if (end >= last.s) {
    return rows;
  }
  const prefix = rows.filter(({ s }) => s < end);
  const a = required(prefix.at(-1));
  const b = required(rows[prefix.length]);
  const t = (end - a.s) / (b.s - a.s);
  return [
    ...prefix,
    { s: end, t: a.t + (b.t - a.t) * t, p: mix(a.p, b.p, t), dir: unit(mix(a.dir, b.dir, t)) },
  ];
}

export function layTram(graph: Network, target: TrackPoint): Network {
  const { road, lane } = target;
  if (
    lane === null ||
    graph.tramLanes.some((entry) => entry.road === road && entry.lane === lane)
  ) {
    return graph;
  }
  return { ...graph, tramLanes: [...graph.tramLanes, { road, lane }] };
}

export function planTramLink(
  graph: Network,
  layout: Layout,
  from: TrackPoint,
  to: TrackPoint,
): TramLink {
  if (from.road === to.road) {
    throw new Error('Choose tracks on different segments. A track cannot turn back into itself.');
  }
  const direction = (target: TrackPoint): number =>
    travelDirection(required(graph.roads[target.road]).type, target.lane);
  if (from.lane === null || to.lane === null) {
    const a = trackAttachment(graph, layout, from);
    const b = trackAttachment(graph, layout, to);
    const distance = length(sub(b.p, a.p));
    if (distance < 1.25 || distance > 30) {
      throw new Error('Choose a nearby railway point, with a little room for the curve.');
    }
    const delta = mul(sub(b.p, a.p), 1 / distance);
    const assigned = railDirections(graph);
    const signs = (port: TrackPoint): number[] => {
      if (port.lane !== null) {
        return [1]; // trackAttachment already applied the lane's sign.
      }
      const sign = assigned.get(port.road);
      return sign !== undefined && sign !== 0 ? [sign] : [1, -1];
    };
    const laneEnd = (port: TrackPoint, source: boolean): TrackPoint => {
      if (port.lane === null) {
        return port;
      }
      const t = source === direction(port) > 0 ? 1 : 0;
      const end = { ...port, t };
      return length(
        sub(trackAttachment(graph, layout, port).p, trackAttachment(graph, layout, end).p),
      ) <= 3
        ? end
        : port;
    };
    let tooTight = false;
    for (const reversed of [false, true]) {
      const [source, target] = reversed ? [to, from] : [from, to];
      const [leave, arrive] = reversed
        ? [-dot(b.dir, delta), -dot(a.dir, delta)]
        : [dot(a.dir, delta), dot(b.dir, delta)];
      for (const x of signs(source)) {
        for (const y of signs(target)) {
          const atStart = x * direction(source) > 0 ? source.t < 0.001 : source.t > 0.999;
          const atEnd = y * direction(target) > 0 ? target.t > 0.999 : target.t < 0.001;
          if (
            atStart ||
            atEnd ||
            x * leave < -0.05 ||
            y * arrive < -0.05 ||
            x * leave + y * arrive <= 0.22
          ) {
            continue;
          }
          const link: TramLink = {
            a: laneEnd(source, true),
            b: laneEnd(target, false),
            railSigns: [x, y],
          };
          try {
            railDirections({ ...graph, tramLinks: [...graph.tramLinks, link] });
          } catch {
            continue;
          }
          try {
            trackConnection(graph, layout, link);
            return link;
          } catch {
            tooTight = true;
          }
        }
      }
    }
    if (tooTight) {
      throw new Error(
        'This track link needs more room for a smooth curve. Try tapping farther along the track.',
      );
    }
    throw new Error(
      'These tracks face the wrong way. Connect an incoming track to an outgoing one.',
    );
  }
  const a = required(graph.roads[from.road]);
  const b = required(graph.roads[to.road]);
  const common = [a.a, a.b].filter((node) => node === b.a || node === b.b);
  const node = common.length === 2 ? (from.t < 0.5 ? a.a : a.b) : common[0];
  if (node === undefined) {
    throw new Error('Tap a lane on a road that shares a junction or endpoint.');
  }
  const first: TrackPoint = { ...from, t: a.a === node ? 0 : 1 };
  const second: TrackPoint = { ...to, t: b.a === node ? 0 : 1 };
  const incoming = (target: TrackPoint): boolean => (target.t === 1) === direction(target) > 0;
  if (incoming(first) === incoming(second)) {
    throw new Error('Connect a tram lane entering the junction to one leaving it.');
  }
  const link = incoming(first) ? { a: first, b: second } : { a: second, b: first };
  const { rows } = trackConnection(graph, layout, link);
  const surface = linkSurface(graph, layout, link);
  if (surface !== undefined && offSurface(rows, surface) > offRoadAllowance) {
    throw new Error(
      'This turn is too tight to stay on the road. Try lanes that turn less sharply.',
    );
  }
  return link;
}

export function joinTram(graph: Network, link: TramLink): Network {
  const same = (a: TrackPoint, b: TrackPoint): boolean =>
    a.road === b.road && a.lane === b.lane && Math.abs(a.t - b.t) < 0.015;
  if (
    graph.tramLinks.some(
      ({ a, b }) => (same(a, link.a) && same(b, link.b)) || (same(a, link.b) && same(b, link.a)),
    )
  ) {
    return graph;
  }
  const next = layTram(layTram(graph, link.a), link.b);
  return { ...next, tramLinks: [...next.tramLinks, link] };
}
