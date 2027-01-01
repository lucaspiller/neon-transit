import './style.css';
import { STREET_KIND_NAMES, stopSide } from '@neon-transit/core';
import type { StopGhost } from '@neon-transit/render-3d';
import type { TrackGhost } from '@neon-transit/render-3d';
import type { TrackPick, TrackStep } from '@neon-transit/sim';
import { DEPOT_NO_ROOM, depotSpot, trackLaneLine, trackPickAt, trackStep } from '@neon-transit/sim';
import type { CursorHit } from './game-state.ts';
import { SNAP_RADIUS, state, tools } from './game-state.ts';
import { cursorTag, cursorText, hintText } from './game-dom.ts';
import { TOOL_HINTS, trackHint, trackHover } from './game-hints.ts';
import { pickRadius, useTool } from './game-desk.ts';
import { depotLabel, money, plannedDraft, showDepotOpen } from './game-show.ts';

export function pick(px: number, py: number): CursorHit | undefined {
  let point: { x: number; y: number; z: number | null } | undefined;
  if (state.mode === 'city') {
    const hit = state.city3d?.pick(px, py);
    point = hit === undefined ? undefined : { x: hit[0], y: hit[1], z: hit[2] };
  } else if (state.view !== undefined) {
    point = { ...state.view.screenToWorld(px, py), z: null };
  }
  if (point === undefined) {
    return undefined;
  }
  const track = trackAt(point.x, point.y);
  return { ...point, street: snap(point.x, point.y), track, trackStep: stepAt(track) };
}

/** With the Track tool over a lane: what a click there does, from the lane picked last. */
export function stepAt(track: TrackPick | null): TrackStep | null {
  const city = state.currentCity;
  if (track === null || city === undefined) {
    return null;
  }
  const laid = state.lastOutput?.transit.track ?? { lanes: [], links: [] };
  return trackStep(city, laid, tools.trackStart, track);
}

/** With the Track tool: the lane under (x, y). Others don't pay for the pick. */
export function trackAt(x: number, y: number): TrackPick | null {
  if (tools.tool !== 'track' || state.currentCity === undefined) {
    return null;
  }
  return trackPickAt(state.currentCity, x, y) ?? null;
}

/** The street point under (x, y), and which kerb (x, y) is on: where a stop placed there goes. */
export function snap(x: number, y: number): CursorHit['street'] {
  const near = state.streets?.nearest(x, y, SNAP_RADIUS);
  if (near === undefined || state.currentCity === undefined) {
    return null;
  }
  return {
    edge: near.edge,
    t: near.t,
    x: near.x,
    y: near.y,
    side: stopSide(state.currentCity, near.edge, x, y),
  };
}

export function showCursor(hit: CursorHit | undefined, event?: MouseEvent): void {
  showCursorTag(hit, event);
  if (hit === undefined) {
    cursorText.textContent = '--';
    return;
  }
  const at = `${hit.x.toFixed(0)}, ${hit.y.toFixed(0)} m`;
  const kind = hit.street === null ? undefined : state.currentCity?.edges.kind[hit.street.edge];
  const street =
    hit.street === null || kind === undefined
      ? at
      : `${at} · ${STREET_KIND_NAMES[kind] ?? 'street'} ${String(hit.street.edge)}`;
  const node = nearNode(hit.x, hit.y);
  cursorText.textContent =
    node === undefined
      ? street
      : `${street} · ${node.streets > 2 ? 'junction' : 'bend'} ${String(node.id)}`;
}

/** The street (S) and junction (J) under the mouse, by it, as the junction numbers label them. */
export function showCursorTag(hit: CursorHit | undefined, event: MouseEvent | undefined): void {
  const parts: string[] = [];
  if (
    hit !== undefined &&
    event !== undefined &&
    state.mode === 'city' &&
    state.city3d?.junctionNumbers === true
  ) {
    const edge = hit.street?.edge;
    const kind = edge === undefined ? undefined : state.currentCity?.edges.kind[edge];
    if (edge !== undefined) {
      parts.push(`S${String(edge)} ${STREET_KIND_NAMES[kind ?? 1] ?? 'street'}`);
    }
    const node = nearNode(hit.x, hit.y);
    if (node !== undefined) {
      parts.push(`J${String(node.id)} ${node.streets > 2 ? 'junction' : 'bend'}`);
    }
  }
  cursorTag.hidden = parts.length === 0;
  if (event !== undefined && parts.length > 0) {
    cursorTag.textContent = parts.join(' · ');
    cursorTag.style.transform = `translate(${String(event.clientX + 14)}px, ${String(event.clientY + 14)}px)`;
  }
}

/** How near a junction or bend node the cursor has to be to name it. */
export const NODE_RADIUS = 15;

/** The junction or bend node nearest (x, y) within NODE_RADIUS, with how many streets meet there. */
export function nearNode(x: number, y: number): { id: number; streets: number } | undefined {
  const city = state.currentCity;
  if (city === undefined) {
    return undefined;
  }
  let best = -1;
  let bestDistance = NODE_RADIUS;
  for (let n = 0; n < city.nodes.x.length; n++) {
    const distance = Math.hypot((city.nodes.x[n] ?? 0) - x, (city.nodes.y[n] ?? 0) - y);
    if (distance < bestDistance) {
      best = n;
      bestDistance = distance;
    }
  }
  if (best < 0) {
    return undefined;
  }
  let streets = 0;
  for (let e = 0; e < city.edges.from.length; e++) {
    if (city.edges.from[e] === best || city.edges.to[e] === best) {
      streets++;
    }
  }
  return streets < 2 ? undefined : { id: best, streets };
}

/** A click with the current tool. */
export function clickAt(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  useTool(event.clientX - rect.left, event.clientY - rect.top, event.shiftKey);
}

export function hover(target: HTMLCanvasElement, event: MouseEvent): void {
  const rect = target.getBoundingClientRect();
  const hit = pick(event.clientX - rect.left, event.clientY - rect.top);
  state.lastHover = hit;
  showCursor(hit, event);
  showDepotGhost(hit);
  showTrackGhost(hit);
  if (state.mode === 'city') {
    state.city3d?.setGhost(stopGhost(hit));
    if (tools.tool === 'line') {
      state.city3d?.setDraft(plannedDraft());
    }
  }
}

/** With the Depot tool: outlines the lots a click would take with the road it would get, and says what they hold and cost, or why not. */
export function showDepotGhost(hit: CursorHit | undefined): void {
  showDepotOpen();
  if (tools.tool !== 'depot' || hit === undefined || state.currentCity === undefined) {
    state.view?.setDepotGhost(undefined);
    state.city3d?.setDepotGhost(undefined);
    if (tools.tool === 'depot') {
      hintText.textContent = TOOL_HINTS.depot;
    }
    return;
  }
  const onDepot = tools.depotNear(hit, pickRadius());
  const spot =
    onDepot === undefined
      ? depotSpot(state.currentCity, hit.x, hit.y, tools.depotLots(), tools.vehicle)
      : undefined;
  const found = spot === undefined || 'reason' in spot ? undefined : spot;
  const ghost =
    found === undefined
      ? undefined
      : { lots: found.lots, junction: found.junction, end: found.end };
  state.view?.setDepotGhost(ghost);
  state.city3d?.setDepotGhost(ghost);
  state.dirty = true;
  if (onDepot !== undefined) {
    hintText.textContent = `${depotLabel(onDepot)} · click to look, shift-click to close it`;
  } else if (found === undefined) {
    // Refused here, for whatever reason: the lit lots show where one can go.
    hintText.textContent = DEPOT_NO_ROOM;
  } else {
    const afford = (state.lastOutput?.economy.money ?? 0) >= found.cost;
    const holds = `${String(found.capacity)} ${tools.vehicle === 'tram' ? 'trams' : 'buses'}`;
    const bare =
      tools.vehicle === 'tram' &&
      !(state.lastOutput?.transit.track.lanes ?? []).some((l) => l.road === found.site.edge);
    hintText.textContent = `Depot here: holds ${holds} · ${money(found.cost)}${bare ? " and the street's track" : ''}${afford ? '' : ' (more than you have)'}`;
  }
}

/** Works out the Track tool's ghost again where the cursor last was: after a click, or once laid track shows. */
export function refreshTrackGhost(): void {
  const hit = state.lastHover;
  if (tools.tool !== 'track') {
    showTrackGhost(undefined);
    return;
  }
  const again = hit === undefined ? undefined : { ...hit, trackStep: stepAt(hit.track ?? null) };
  state.lastHover = again;
  showTrackGhost(again);
}

/** The Track tool's ghost colours: the picked lane, a link that will be made, a lane laid unlinked, one that won't link, laid track to pick. The picked lane is the gold of a lane laid. */
export const TRACK_GHOST = {
  picked: 0xffd400,
  link: 0x3dff8a,
  lay: 0xffd400,
  unlinked: 0xff7a30,
  pick: 0xf4f8ff,
} as const;

/**
 * With the Track tool: the picked lane, and what a click would do under the cursor, as a ghost
 * (a green curve where it will link), with the hint saying so or why it won't link.
 */
export function showTrackGhost(hit: CursorHit | undefined): void {
  const city = state.currentCity;
  if (tools.tool !== 'track' || city === undefined) {
    trackHover.text = undefined;
    state.view?.setTrackGhost(undefined);
    state.city3d?.setTrackGhost(undefined);
    return;
  }
  const lines: TrackGhost['lines'][number][] = [];
  const start = tools.trackStart;
  if (start !== undefined) {
    lines.push({ points: trackLaneLine(city, start), colour: TRACK_GHOST.picked });
  }
  const step = hit?.trackStep ?? null;
  let hint: string | undefined;
  if (step !== null) {
    const same =
      start !== undefined && hit?.track?.road === start.road && hit.track.lane === start.lane;
    if (step.kind === 'link') {
      for (const points of [...step.lanes, ...step.curves]) {
        lines.push({ points, colour: TRACK_GHOST.link });
      }
      hint =
        step.lanes.length > 1
          ? `Track · click to lay and link ${String(step.lanes.length)} lanes on to here`
          : 'Track · click to lay and link it through the junction';
    } else if (step.kind === 'lay') {
      const unlinked = step.why !== undefined;
      lines.push({
        points: step.lanes[0] ?? [],
        colour: unlinked ? TRACK_GHOST.unlinked : TRACK_GHOST.lay,
      });
      hint = unlinked
        ? `Track · won't link: ${step.why ?? ''} · click lays it unlinked`
        : 'Track · click to lay this lane, one way';
    } else if (!same) {
      lines.push({ points: step.lanes[0] ?? [], colour: TRACK_GHOST.pick });
      hint =
        step.why === undefined
          ? 'Track · click to pick this track and link on from it'
          : `Track · won't link: ${step.why} · click picks it`;
    }
  }
  trackHover.text = hint;
  hintText.textContent = trackHint();
  const ghost = lines.length === 0 ? undefined : { lines };
  state.view?.setTrackGhost(ghost);
  state.city3d?.setTrackGhost(ghost);
  state.dirty = true;
}

/** With the Stop or Line tool over a street: the stop a click would place, on the kerb the cursor is nearer. */
export function stopGhost(hit: CursorHit | undefined): StopGhost | undefined {
  const street = hit?.street;
  if (
    hit === undefined ||
    street === null ||
    street === undefined ||
    (tools.tool !== 'stop' && tools.tool !== 'line')
  ) {
    return undefined;
  }
  return { edge: street.edge, t: street.t, x: street.x, y: street.y, side: street.side };
}
