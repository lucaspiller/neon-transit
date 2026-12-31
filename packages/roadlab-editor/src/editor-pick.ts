import './style.css';
import { add, length, nearest, required, sub } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import {
  nodeHeight,
  nodeLevel,
  setNodeHeight,
  types,
  verge,
} from '@neon-transit/roadlab/network.ts';
import type { Target } from '@neon-transit/roadlab/network.ts';
import { snapRoadTarget } from '@neon-transit/roadlab/placement.ts';
import { elevation, step as heightStep } from '@neon-transit/roadlab/elevation.ts';
import { groundAt } from '@neon-transit/roadlab/terrain.ts';
import { elevationOutput, scene, state } from './editor-state.ts';
import { preview } from './editor-preview.ts';
import { apply } from './editor-edit.ts';

export const ground = (p: Point): number => groundAt(state.graph.terrain, p);

export const toWorld = (p: Point, height = 0): Point => {
  scene.view.center = state.center;
  scene.view.zoom = state.zoom;
  return scene.toWorld(p, height);
};

// Where the pointer meets the roads as drawn, raised or not, else the ground.
export function pickAt(p: Point): Point {
  const lift = elevation(state.graph, state.result);
  if (!lift.raised) {
    state.pickedHeight = undefined;
    return toWorld(p);
  }
  scene.view.center = state.center;
  scene.view.zoom = state.zoom;
  const hit = scene.pick(p, lift.surface, lift.top, lift.ground);
  state.pickedHeight = lift.surface(hit.p) === undefined ? undefined : hit.h;
  return hit.p;
}

export const atLevel = (h: number): boolean =>
  state.pickedHeight === undefined || Math.abs(h - state.pickedHeight) < 2;

// Drag the ground: whatever was under the pointer stays under it.
export function panBy(from: Point, to: Point): void {
  state.center = add(state.center, sub(toWorld(from), toWorld(to)));
}

export function orbit(dx: number, dy: number): void {
  scene.view.yaw -= dx * 0.008;
  scene.view.pitch -= dy * 0.006;
  scene.clampPitch();
}

export function scaleAt(p: Point, factor: number): void {
  const before = toWorld(p);
  state.zoom = Math.min(160, Math.max(0.35, state.zoom * factor));
  state.center = add(state.center, sub(before, toWorld(p)));
}

export function nearRoad(p: Point): { road: number; t: number } | undefined {
  let best: { road: number; t: number; distance: number } | undefined;
  state.result.streets.forEach(({ rows }, road) => {
    const hit = nearest(rows, p);
    const roadType = required(state.graph.roads[road]).type;
    const tolerance = Math.max(11 / state.zoom, types[roadType].half + verge(roadType));
    if (
      hit.distance <= tolerance &&
      (best === undefined || hit.distance < best.distance) &&
      atLevel(elevation(state.graph, state.result).road(road, hit.t))
    ) {
      best = { road, ...hit };
    }
  });
  return best;
}

export function nearNode(p: Point, radius: number): number | undefined {
  let best = radius;
  let found: number | undefined;
  state.graph.nodes.forEach((node, id) => {
    const d = length(sub(node, p));
    if (d < best && atLevel(nodeLevel(state.graph, id))) {
      best = d;
      found = id;
    }
  });
  return found;
}

// New points take the chosen height; a point on an existing road takes that road's height there.
export const snap = (p: Point): Target => {
  const target = snapRoadTarget(
    state.graph,
    state.result,
    p,
    state.type,
    state.zoom,
    state.pickedHeight,
  );
  if (target.node !== undefined) return target;
  if (target.edge !== undefined) {
    const level = elevation(state.graph, state.result).road(target.edge.road, target.edge.t);
    return { ...target, h: Math.round((level - ground(target.p)) * 10) / 10 };
  }
  return { ...target, h: state.height };
};

export const dot2 = (d: Point): number => d.x * d.x + d.y * d.y;

export const heightLabel = (h: number): string => (h === 0 ? 'Ground' : `${String(h)} m`);

export const clampHeight = (h: number): number => Math.max(0, Math.min(60, h));

export function raise(steps: number): void {
  if (state.mode === 'move' && state.selectedNode !== undefined) {
    const id = state.selectedNode;
    const h = clampHeight(nodeHeight(state.graph, id) + steps * heightStep);
    try {
      apply(setNodeHeight(state.graph, id, h));
      state.selectedNode = id;
      state.message = {
        text: `N${String(id + 1)} at ${heightLabel(h).toLowerCase()}.`,
        error: false,
      };
    } catch (error) {
      state.message = {
        text: error instanceof Error ? error.message : 'That height does not fit.',
        error: true,
      };
    }
    showHeight();
    preview();
    return;
  }
  // A height picked up from a ramp is off the steps; the next press lands back on one.
  state.height = clampHeight(
    Math.round((state.height + steps * heightStep) / heightStep) * heightStep,
  );
  showHeight();
  preview();
}

// The buttons show the grabbed node's height in the move tool, else the height for new roads.
export function showHeight(): void {
  elevationOutput.value = heightLabel(
    state.mode === 'move' && state.selectedNode !== undefined
      ? nodeHeight(state.graph, state.selectedNode)
      : state.height,
  );
}
