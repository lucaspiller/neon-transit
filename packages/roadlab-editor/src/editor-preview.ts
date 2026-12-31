import './style.css';
import type { Layout } from '@neon-transit/roadlab/geometry.ts';
import { dot, label, line } from '@neon-transit/roadlab/marks.ts';
import type { Mark } from '@neon-transit/roadlab/marks.ts';
import type { LanePort } from '@neon-transit/roadlab/lanes.ts';
import { add, length, mul, offset, required, stations, sub } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { addRoad, isReservationLane, nodeLevel, types } from '@neon-transit/roadlab/network.ts';
import type { Network, Target, TrackPoint } from '@neon-transit/roadlab/network.ts';
import { placeRoad } from '@neon-transit/roadlab/placement.ts';
import { roadField } from '@neon-transit/roadlab/elevation.ts';
import { railDirections } from '@neon-transit/roadlab/rail.ts';
import {
  laneTrack,
  linkTrack,
  pickTrack,
  planTramLink,
  trackAttachment,
} from '@neon-transit/roadlab/tram.ts';
import {
  build,
  cancelButton,
  count,
  isInspector,
  overlay,
  state,
  status,
  step,
} from './editor-state.ts';
import { dot2, ground, nearNode, nearRoad, pickAt, snap } from './editor-pick.ts';

export function tramTarget(world: Point): TrackPoint | undefined {
  return pickTrack(
    state.graph,
    state.result,
    world,
    Math.max(1.75, Math.min(4, 9 / state.zoom)),
    state.pickedHeight,
  );
}

export function tramPreview(): Mark[] {
  const hit = state.cursor === undefined ? undefined : tramTarget(pickAt(state.cursor));
  const accent = '#ffd2a5';
  const railSigns = railDirections(state.graph);
  const show = (target: TrackPoint, picked: boolean): Mark[] => {
    const field = roadField(state.graph, state.result, target.road);
    const marks = marksFor(target, picked);
    return field.raised ? marks.map((mark) => ({ ...mark, lift: field.at })) : marks;
  };
  const marksFor = (target: TrackPoint, picked: boolean): Mark[] => {
    const { p, dir: tangent } = trackAttachment(state.graph, state.result, target);
    const dir = target.lane === null ? mul(tangent, railSigns.get(target.road) ?? 0) : tangent;
    const marker = dot(p, (picked ? 6 : 4) / state.zoom, '#433a30', {
      stroke: accent,
      width: 1.7 / state.zoom,
    });
    const back = sub(p, mul(dir, 2 / state.zoom));
    const tip = add(p, mul(dir, 3 / state.zoom));
    const direction = [
      marker,
      line(
        [offset(back, dir, -2.5 / state.zoom), tip, offset(back, dir, 2.5 / state.zoom)],
        accent,
        1.4 / state.zoom,
      ),
    ];
    if (target.lane === null) {
      return state.tramMode === 'link'
        ? [...direction, label(p, picked ? 'PICKED' : 'RAIL', state.zoom)]
        : [];
    }
    const rows = laneTrack(state.graph, state.result, { road: target.road, lane: target.lane });
    return [
      line(
        rows.map((row) => row.p),
        accent,
        2.8,
        { opacity: picked ? 0.55 : 0.3 },
      ),
      ...direction,
      label(p, picked ? 'PICKED' : `LANE ${String(target.lane + 1)}`, state.zoom),
    ];
  };
  let connection: Mark[] = [];
  if (state.tramStart !== undefined && hit !== undefined) {
    try {
      const link = planTramLink(state.graph, state.result, state.tramStart, hit);
      connection = [
        line(
          linkTrack(state.graph, state.result, link).map(({ p }) => p),
          accent,
          1.6,
          { screen: true, dash: [5, 4] },
        ),
      ];
    } catch {
      // Moving past an invalid candidate doesn't change the selected start.
    }
  }
  return [
    ...(hit === undefined ? [] : show(hit, false)),
    ...connection,
    ...(state.tramStart === undefined ? [] : show(state.tramStart, true)),
  ];
}

export function laneAt(p: Point): { lane: LanePort; incoming: boolean } | undefined {
  const plan = state.lanePlan;
  if (plan === undefined) {
    return undefined;
  }
  let best: { lane: LanePort; incoming: boolean } | undefined;
  let least = 16 / state.zoom;
  for (const [lanes, incoming] of [
    [plan.incoming, true],
    [plan.outgoing, false],
  ] as const) {
    for (const lane of lanes) {
      const distance = length(sub(lane.p, p));
      if (distance < least) {
        least = distance;
        best = { lane, incoming };
      }
    }
  }
  return best;
}

export function previewLanes(): void {
  const plan = state.lanePlan;
  const lane = state.selectedLane;
  const tracks = state.layer === 'tracks';
  let title = tracks ? 'TRACK LINKS' : 'LANE LINKS';
  let prompt =
    plan?.incoming.length === 0
      ? tracks
        ? 'Lay tram or railway track to see its direction.'
        : 'Build connected roads to inspect their lanes.'
      : tracks
        ? 'Arrows show travel direction. Dots mark railway with no direction yet.'
        : 'Colours match incoming lanes. Dashed links merge. Tap a lane to isolate it.';
  if (lane !== undefined && plan !== undefined && tracks) {
    title =
      lane.lane < 0
        ? 'RAILWAY TRACK'
        : isReservationLane(required(state.graph.roads[lane.road]).type, lane.lane)
          ? 'RESERVED TRAM TRACK'
          : 'TRAM LANE';
    const n = plan.exits.get(lane.id)?.length ?? 0;
    prompt =
      length(lane.dir) === 0
        ? 'No direction yet. Connect to a tram lane to set it.'
        : n === 0
          ? 'No outgoing link from this point.'
          : `${count(n, 'outgoing track link')}.`;
  } else if (lane !== undefined && plan !== undefined) {
    const siblings = plan.incoming.filter((p) => p.node === lane.node && p.road === lane.road);
    const name =
      siblings.length === 1
        ? 'INCOMING LANE'
        : lane.rank === 0
          ? 'INNER LANE'
          : lane.rank === siblings.length - 1
            ? 'OUTER LANE'
            : 'MIDDLE LANE';
    const moves = plan.exits.get(lane.id) ?? [];
    const turns = moves.map(({ turn }) => turn);
    const allowed = (['left', 'straight', 'right'] as const).filter((turn) => turns.includes(turn));
    title = `N${String(lane.node + 1)} · ${name}`;
    prompt =
      allowed.length === 0
        ? 'No valid exits from this lane.'
        : `Valid exits: ${allowed.map((turn) => (turn === 'straight' && moves.some(({ merge }) => merge === true) ? 'straight (merges with another lane)' : turn)).join(', ')}.`;
  }
  if (step.textContent !== title) {
    step.textContent = title;
  }
  const text = state.message?.text ?? prompt;
  if (status.textContent !== text) {
    status.textContent = text;
  }
  status.dataset['kind'] = 'hint';
  cancelButton.hidden = lane === undefined;
  const hovered = state.cursor === undefined ? undefined : laneAt(pickAt(state.cursor));
  overlay.marks =
    hovered === undefined
      ? []
      : [
          dot(hovered.lane.p, 9 / state.zoom, undefined, {
            stroke: hovered.incoming ? '#e5fff7' : '#9aafbe',
            screen: true,
          }),
        ];
}

export function preview(): void {
  if (isInspector()) {
    previewLanes();
    return;
  }
  const active =
    state.origin === undefined
      ? 1
      : state.mode === 'curve' && state.handle === undefined
        ? 2
        : state.mode === 'curve'
          ? 3
          : 2;
  const steps = state.mode === 'curve' ? 3 : 2;
  const tool =
    state.mode === 'move'
      ? 'MOVE NODES'
      : state.mode === 'delete'
        ? 'DELETE SEGMENT'
        : state.mode === 'tram'
          ? state.tramMode === 'lay'
            ? 'TRAM · LAY TRACK'
            : `TRAM · LINK TRACKS · STEP ${state.tramStart === undefined ? '1' : '2'} OF 2`
          : `${state.mode.toUpperCase()} ${state.type === 'rail' ? 'TRACK' : 'ROAD'} · STEP ${String(active)} OF ${String(steps)}`;
  const prompt =
    state.mode === 'move'
      ? state.moving === undefined
        ? 'Drag a node to reshape its roads.'
        : 'Release to move the node. Invalid positions are rejected.'
      : state.mode === 'delete'
        ? 'Tap a road or track to remove it.'
        : state.mode === 'tram'
          ? state.tramMode === 'lay'
            ? 'Tap a road lane or a boulevard reservation to lay track.'
            : state.tramStart === undefined
              ? 'Tap a lane or railway to start the link.'
              : 'Tap an adjoining lane or nearby track with a compatible direction.'
          : active === 1
            ? 'Tap the map to set the start.'
            : active < steps
              ? 'Tap a point to pull the bend toward.'
              : state.type === 'rail'
                ? 'Tap to finish. Railway direction is set when linked to tram track.'
                : 'Tap to finish. Tap an existing road to join it.';
  const text = state.message?.text ?? prompt;
  if (step.textContent !== tool) {
    step.textContent = tool;
  }
  if (status.textContent !== text) {
    status.textContent = text;
  }
  status.dataset['kind'] = state.message?.error === true ? 'error' : 'hint';
  cancelButton.hidden =
    state.origin === undefined && state.moving === undefined && state.tramStart === undefined;
  if (state.mode === 'tram') {
    overlay.marks = tramPreview();
    return;
  }
  const parts: Mark[] = [];
  let accent = '#87efd4';
  const addTarget = (p: Point, snapped: boolean, h = ground(p)): void => {
    // A disc on the ground below, and off the ground a dashed post up to the point, show its height.
    const floor = ground(p);
    parts.push(
      dot(p, 14 / state.zoom, accent, {
        opacity: 0.5,
        stroke: accent,
        width: 1.5,
        screen: true,
        lift: () => floor,
        occluded: true,
      }),
    );
    if (Math.abs(h - floor) > 0.05) {
      parts.push(
        {
          kind: 'pole',
          at: p,
          from: floor,
          to: h,
          color: accent,
          width: 2,
          dash: [5, 4],
          occluded: true,
        },
        dot(p, 14 / state.zoom, accent, { opacity: 0.35, lift: () => h, occluded: true }),
      );
    }
    parts.push(
      dot(p, (snapped ? 7 : 4) / state.zoom, snapped ? '#203b3d' : '#203640', {
        stroke: accent,
        width: 1.5 / state.zoom,
        lift: () => h,
      }),
    );
  };
  const heightOf = (target: Target): number =>
    target.node === undefined
      ? ground(target.p) + (target.h ?? 0)
      : nodeLevel(state.graph, target.node);
  if (state.mode === 'move') {
    const nodeRing = (id: number, radius: number, color: string): Mark => {
      const h = nodeLevel(state.graph, id);
      return dot(required(state.graph.nodes[id]), radius / state.zoom, undefined, {
        stroke: color,
        screen: true,
        lift: () => h,
      });
    };
    if (state.selectedNode !== undefined && state.moving === undefined) {
      parts.push(nodeRing(state.selectedNode, 13, '#ffd2a5'));
    }
    if (state.moving?.rejected !== undefined) {
      const h = nodeLevel(state.graph, state.moving.id);
      parts.push(
        dot(state.moving.rejected, 8 / state.zoom, '#ff997c', { opacity: 0.8, lift: () => h }),
      );
    } else if (state.cursor !== undefined && state.moving === undefined) {
      const at = pickAt(state.cursor);
      const id = nearNode(at, 20 / state.zoom);
      const h = state.pickedHeight ?? ground(at);
      parts.push(
        id === undefined
          ? dot(at, 3 / state.zoom, accent, { lift: () => h })
          : nodeRing(id, 10, accent),
      );
    }
  } else if (state.mode === 'delete') {
    const hit = state.cursor === undefined ? undefined : nearRoad(pickAt(state.cursor));
    if (hit !== undefined) {
      parts.push({
        kind: 'area',
        polygon: required(state.result.streets[hit.road]).pavement,
        fill: '#f97272',
        fillOpacity: 0.35,
        stroke: '#ff9a94',
        width: 0.3,
      });
    }
  } else {
    let start = state.origin;
    const p = state.cursor === undefined ? undefined : pickAt(state.cursor);
    const placingHandle =
      state.mode === 'curve' && state.origin !== undefined && state.handle === undefined;
    let target = p === undefined ? undefined : placingHandle ? { p } : snap(p);
    let draft: Network | undefined;
    let built: Layout | undefined;
    let invalid: string | undefined;
    if (
      start !== undefined &&
      target !== undefined &&
      !placingHandle &&
      length(sub(target.p, start.p)) >= 5
    ) {
      try {
        // Build it in full while hovering, so the guide turns red as soon as it can't be placed.
        const placement = placeRoad(
          state.graph,
          start,
          target,
          state.type,
          state.handle,
          false,
          build,
        );
        start = placement.start;
        target = placement.end;
        draft = placement.graph;
        built = placement.layout;
      } catch (error) {
        invalid = error instanceof Error ? error.message : 'That road could not be built.';
        try {
          // Still show the shape it would have.
          draft = addRoad(state.graph, start, target, state.type, state.handle);
        } catch {
          // Endpoints too close for a shape: fall back to a straight guide.
        }
      }
    }
    if (invalid !== undefined) accent = '#ff8a7a';
    const band = invalid === undefined ? '#51d1b3' : '#f05a4a';
    if (invalid !== undefined && state.message === undefined) {
      status.textContent = invalid;
      status.dataset['kind'] = 'error';
    }
    const from = start === undefined ? 0 : heightOf(start);
    if (start !== undefined) {
      addTarget(start.p, true, from);
      parts.push({
        ...label(
          start.p,
          start.node === undefined ? 'START' : `START · N${String(start.node + 1)}`,
          state.zoom,
        ),
        lift: () => from,
      });
    }
    const to = target === undefined ? state.height : heightOf(target);
    // The guide follows the new road's height line, or a straight climb while it can't be built.
    const end = target?.p;
    const climb: (q: Point) => number =
      draft !== undefined && built !== undefined
        ? roadField(draft, built, draft.roads.length - 1).at
        : start === undefined || end === undefined
          ? () => to
          : (q) => {
              const d = sub(end, start.p);
              const u = Math.max(
                0,
                Math.min(1, ((q.x - start.p.x) * d.x + (q.y - start.p.y) * d.y) / (dot2(d) || 1)),
              );
              return from + (to - from) * u;
            };
    if (state.handle !== undefined) {
      const mid = (from + to) / 2;
      addTarget(state.handle, true, mid);
      parts.push({ ...label(state.handle, 'BEND', state.zoom), lift: () => mid });
      if (start !== undefined && target === undefined) {
        parts.unshift(
          line([start.p, state.handle], '#a4b6c4', 1 / state.zoom, {
            opacity: 0.6,
            lift: () => from,
          }),
        );
      }
    }
    if (target !== undefined) {
      if (start !== undefined) {
        const points =
          draft === undefined
            ? [start.p, target.p]
            : stations(required(draft.roads.at(-1)).curve).map((s) => s.p);
        const guides = [line(points, accent, 1.5, { screen: true, dash: [4, 3], lift: climb })];
        if (draft !== undefined) {
          guides.unshift(
            line(points, band, 2 * types[state.type].half, { opacity: 0.23, lift: climb }),
          );
        }
        if (state.handle !== undefined) {
          guides.push(
            line([start.p, state.handle, target.p], '#a4b6c4', 1 / state.zoom, {
              opacity: 0.5,
              lift: climb,
            }),
          );
        }
        parts.unshift(...guides);
      }
      addTarget(target.p, target.node !== undefined || target.edge !== undefined, to);
      if (target.node !== undefined) {
        parts.push({
          ...label(target.p, `SNAP · N${String(target.node + 1)}`, state.zoom),
          lift: () => to,
        });
      } else {
        parts.push({
          ...label(target.p, `${String(Math.round(to * 10) / 10)} m`, state.zoom),
          size: 16 / state.zoom,
          lift: () => to,
        });
      }
    }
  }
  overlay.marks = parts;
}

export function schedulePreview(): void {
  if (state.previewQueued) return;
  state.previewQueued = true;
  requestAnimationFrame(() => {
    state.previewQueued = false;
    preview();
  });
}
