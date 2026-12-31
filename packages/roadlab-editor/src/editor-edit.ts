import './style.css';
import { add, length, required, sub } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { moveNode, nodeHeight, nodeLevel, removeRoad } from '@neon-transit/roadlab/network.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { placeRoad } from '@neon-transit/roadlab/placement.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import { surfacesOf } from './chunks.ts';
import { joinTram, layTram, planTramLink } from '@neon-transit/roadlab/tram.ts';
import type { Move } from './editor-state.ts';
import {
  addedProblem,
  build,
  ghost,
  history,
  isInspector,
  map,
  pool,
  problemsOf,
  state,
  tolerant,
} from './editor-state.ts';
import { movedSurfaces, paintGraph, paintProblems, paintRoads, refresh } from './editor-paint.ts';
import { nearNode, nearRoad, pickAt, showHeight, snap, toWorld } from './editor-pick.ts';
import { laneAt, preview, tramTarget } from './editor-preview.ts';

export function cancel(): void {
  if (state.moving !== undefined) {
    state.moving = undefined;
    map.classList.remove('moving-node');
    ghost.hide();
    paintRoads();
    paintGraph();
    paintProblems();
  }
  state.origin = state.handle = state.tramStart = state.selectedNode = undefined;
  showHeight();
  if (state.selectedLane !== undefined) {
    state.selectedLane = undefined;
    paintGraph();
  }
  state.message = undefined;
  preview();
}

export function apply(next: Network, nextLayout = build(next)): void {
  history.push(state.graph);
  state.graph = next;
  state.result = nextLayout;
  state.problems = problemsOf.get(nextLayout) ?? [];
  state.selectedProblem = undefined;
  cancel();
  refresh();
}

export function undo(): void {
  const previous = history.pop();
  if (previous !== undefined) {
    state.graph = previous;
    ({ layout: state.result, problems: state.problems } = tolerant(state.graph));
    state.selectedProblem = undefined;
    cancel();
    refresh();
  }
}

export function placeTram(p: Point): void {
  const picked = tramTarget(p);
  if (picked === undefined) {
    throw new Error('Tap a road lane, boulevard reservation, or railway.');
  }
  if (state.tramMode === 'lay') {
    if (picked.lane === null) {
      throw new Error('That railway already has rails. Tap a road lane to lay tram track.');
    }
    const next = layTram(state.graph, picked);
    if (next !== state.graph) {
      apply(next, state.result);
    } else {
      state.message = {
        text: 'This lane already has track. Choose Link tracks to connect it.',
        error: false,
      };
    }
  } else if (state.tramStart === undefined) {
    state.tramStart = picked;
  } else {
    const link = planTramLink(state.graph, state.result, state.tramStart, picked);
    const next = joinTram(state.graph, link);
    if (next !== state.graph) {
      apply(next);
    } else {
      cancel();
      state.message = { text: 'These tracks are already linked.', error: false };
    }
  }
}

export function place(local: Point): void {
  state.message = undefined;
  // The pointer marks the ground spot: changing the height raises the point, it doesn't move it.
  const p = pickAt(local);
  if (isInspector()) {
    const hit = laneAt(p);
    if (hit?.incoming === true) {
      state.selectedLane = hit.lane;
      paintGraph();
    } else {
      state.message = {
        text:
          hit === undefined
            ? 'Tap an arrow to inspect its connections.'
            : 'That arrow leaves the junction. Select an incoming arrow.',
        error: false,
      };
    }
    preview();
    return;
  }
  try {
    if (state.mode === 'move') {
      return;
    }
    if (state.mode === 'tram') {
      placeTram(p);
    } else if (state.mode === 'delete') {
      const hit = nearRoad(p);
      if (hit !== undefined) {
        apply(removeRoad(state.graph, hit.road));
      } else {
        state.message = { text: 'No segment here. Select a road to delete it.', error: false };
      }
    } else if (state.origin === undefined) {
      state.origin = snap(p);
      // Starting on a road carries on at its height, until the height buttons change it.
      if (state.origin.node !== undefined || state.origin.edge !== undefined) {
        const h =
          state.origin.node === undefined
            ? (state.origin.h ?? 0)
            : nodeHeight(state.graph, state.origin.node);
        state.height = Math.round(h * 10) / 10;
        showHeight();
      }
    } else if (state.mode === 'curve' && state.handle === undefined) {
      if (length(sub(p, state.origin.p)) < 1) {
        throw new Error('Place the handle away from the start.');
      }
      state.handle = p;
    } else {
      const target = snap(p);
      const built = placeRoad(
        state.graph,
        state.origin,
        target,
        state.type,
        state.handle,
        false,
        build,
      );
      const reused =
        built.end.node ?? (built.start !== state.origin ? built.start.node : undefined);
      apply(built.graph, built.layout);
      if (reused !== undefined) {
        state.message = {
          text: `Joined existing node N${String(reused + 1)}. Tap to start another road.`,
          error: false,
        };
      }
    }
  } catch (error) {
    state.message = {
      text: error instanceof Error ? error.message : 'That edit could not be built.',
      error: true,
    };
  }
  preview();
}

export function beginMove(p: Point, touch: boolean): boolean {
  const id = nearNode(pickAt(p), (touch ? 26 : 20) / state.zoom);
  if (id === undefined) {
    return false;
  }
  // Drag on the node's own level, so it stays under the pointer at any height.
  const node = required(state.graph.nodes[id]);
  state.moving = { id, anchor: sub(node, toWorld(p, nodeLevel(state.graph, id))) };
  state.selectedNode = id;
  showHeight();
  state.message = undefined;
  map.classList.add('moving-node');
  paintGraph();
  preview();
  return true;
}

// Pointer moves can come faster than a big network lays out: each frame takes the latest.
export function updateMove(p: Point): void {
  const move = required(state.moving);
  const queued = move.pending !== undefined;
  move.pending = p;
  if (queued) return;
  requestAnimationFrame(() => {
    if (state.moving === move) flushMove(move);
  });
}

export function flushMove(move: Move): void {
  const p = move.pending;
  if (p === undefined) return;
  delete move.pending;
  const position = add(toWorld(p, nodeLevel(state.graph, move.id)), move.anchor);
  try {
    // Laid out every frame, to tell whether the node may go there, but drawn as a ghost: the
    // real meshes wait for the node to be let go.
    const next = moveNode(state.graph, move.id, position);
    const { layout: draft, problems: found } = tolerant(next);
    const added = addedProblem(next, found);
    move.around ??= movedSurfaces(state.graph, move.id);
    const lift = elevation(state.graph, state.result);
    ghost.show(
      surfacesOf(draft, move.around),
      lift.raised ? lift.at : () => 0,
      { at: position, h: nodeLevel(next, move.id), radius: 8 / state.zoom },
      added !== undefined,
    );
    if (added !== undefined) {
      move.rejected = position;
      state.message = { text: added.message, error: true };
    } else {
      const first = move.draft === undefined;
      move.draft = { graph: next, layout: draft };
      delete move.rejected;
      state.message = undefined;
      if (first) paintProblems();
    }
  } catch (error) {
    ghost.hide();
    move.rejected = position;
    state.message = {
      text: error instanceof Error ? error.message : 'That position does not fit.',
      error: true,
    };
  }
  preview();
}

export function finishMove(): void {
  const move = required(state.moving);
  flushMove(move);
  const draft = move.draft;
  state.moving = undefined;
  map.classList.remove('moving-node');
  ghost.hide();
  if (move.rejected !== undefined || draft === undefined) {
    paintRoads();
    paintGraph();
    paintProblems();
    preview();
  } else {
    // The workers lay the new network out while the page redraws.
    pool?.prepare(draft.graph);
    apply(draft.graph, draft.layout);
    state.selectedNode = move.id;
    showHeight();
  }
}
