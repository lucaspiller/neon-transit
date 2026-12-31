import './style.css';
import { empty, example } from '@neon-transit/roadlab/demo.ts';
import { add, length, mix, point, sub } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import { sameNetwork } from '@neon-transit/roadlab/network.ts';
import type { Network, RoadType } from '@neon-transit/roadlab/network.ts';
import { hills } from '@neon-transit/roadlab/terrain.ts';
export { state } from './editor-state.ts';

import type { Layer, Mode, TramMode } from './editor-state.ts';
import {
  base,
  byId,
  cancelButton,
  city,
  count,
  earth,
  elevationButtons,
  isInspector,
  layoutTime,
  map,
  modeButtons,
  pool,
  scene,
  start,
  state,
  tramButtons,
  typeButtons,
  undoButton,
  viewButtons,
} from './editor-state.ts';
import { fit, refresh, view } from './editor-paint.ts';
import { orbit, panBy, raise, scaleAt } from './editor-pick.ts';
import { preview, schedulePreview } from './editor-preview.ts';
import { apply, beginMove, cancel, finishMove, place, undo, updateMove } from './editor-edit.ts';

scene.scene.add(base.group);
scene.scene.add(earth.group);
// The node the move tool last grabbed: the elevation buttons raise and lower it.

pool?.prepare(start);

// What the graph marks were last drawn for.

// The last edit's layouts and where their road chunks differ.

// What the ground was last built for.

// The road chunks the ground was last earthworked to, by signature (see ChunkedRoads.areas).

// The zoom the graph and problem marks were last drawn at, or undefined to draw them at the next
// view. Panning and turning the view leave them as they are; zooming changes them, as they are
// sized for the screen.

// Height of the surface the last pick landed on, or undefined when it missed every road. Hit tests
// then only consider what is at that level, so a bridge and the road under it are told apart.

// Hover previews build the road in full, so draw at most one per frame however fast the mouse.

const localPoint = (event: MouseEvent): Point => {
  const rect = map.getBoundingClientRect();
  return point(event.clientX - rect.left, event.clientY - rect.top);
};
const pointers = new Map<number, Point>();

// Left drag on empty ground or right drag pans; middle drag (or two fingers) rotates and tilts.

map.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});
map.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1 && event.button !== 2) {
    return;
  }
  const p = localPoint(event);
  if (pointers.size === 0) {
    state.down = p;
    state.dragging = event.button !== 0;
    state.gesture = event.button === 1 ? 'orbit' : 'pan';
    if (!state.dragging && state.mode === 'move' && !isInspector()) {
      beginMove(p, event.pointerType === 'touch');
    } else if (!state.dragging && event.pointerType === 'touch') {
      state.cursor = p;
      preview();
    }
  } else {
    if (state.moving !== undefined) {
      cancel();
    }
    state.dragging = true;
  }
  pointers.set(event.pointerId, p);
  map.setPointerCapture(event.pointerId);
});
map.addEventListener('pointermove', (event) => {
  const p = localPoint(event);
  const before = pointers.get(event.pointerId);
  if (before === undefined) {
    if (event.pointerType === 'mouse') {
      state.cursor = p;
      schedulePreview();
    }
    return;
  }
  if (state.moving !== undefined) {
    pointers.set(event.pointerId, p);
    // So the hover mark is where the node was let go, not where it was grabbed.
    if (event.pointerType === 'mouse') state.cursor = p;
    if (
      length(sub(p, state.down)) > 2 ||
      state.moving.draft !== undefined ||
      state.moving.rejected !== undefined
    ) {
      updateMove(p);
    }
    return;
  }
  const wasDragging = state.dragging;
  if (length(sub(p, state.down)) > (event.pointerType === 'touch' ? 14 : 5)) {
    state.dragging = true;
  }
  const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
  pointers.set(event.pointerId, p);
  if (state.dragging) {
    state.cursor = undefined;
    map.classList.add('panning');
    if (other !== undefined) {
      // Two fingers: pinch zooms, swiping together tilts and turns, twisting turns.
      const mid = mix(p, other, 0.5);
      const oldMid = mix(before, other, 0.5);
      scaleAt(oldMid, length(sub(p, other)) / Math.max(1, length(sub(before, other))));
      const twist =
        Math.atan2(p.y - other.y, p.x - other.x) -
        Math.atan2(before.y - other.y, before.x - other.x);
      scene.view.yaw += Math.atan2(Math.sin(twist), Math.cos(twist));
      orbit(mid.x - oldMid.x, mid.y - oldMid.y);
    } else if (state.gesture === 'orbit') {
      const from = wasDragging ? before : state.down;
      orbit(p.x - from.x, p.y - from.y);
    } else {
      panBy(wasDragging ? before : state.down, p);
    }
    view();
  }
});
function release(event: PointerEvent): void {
  if (!pointers.delete(event.pointerId)) {
    return;
  }
  if (pointers.size === 0) {
    map.classList.remove('panning');
  }
  const up = event.type === 'pointerup';
  if (state.moving !== undefined) {
    if (up) {
      finishMove();
    } else {
      cancel();
    }
  } else if (!state.dragging && up && (state.mode !== 'move' || isInspector())) {
    const p = event.pointerType === 'touch' ? state.down : localPoint(event);
    state.cursor = event.pointerType === 'mouse' ? p : undefined;
    place(p);
  } else {
    state.cursor = undefined;
    preview();
  }
}
map.addEventListener('pointerup', release);
map.addEventListener('pointercancel', release);
map.addEventListener('lostpointercapture', release);
map.addEventListener('pointerleave', () => {
  state.cursor = undefined;
  preview();
});
map.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    state.cursor = localPoint(event);
    scaleAt(state.cursor, Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004));
    view();
  },
  { passive: false },
);

modeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    state.mode = button.dataset['mode'] as Mode;
    if (isInspector()) {
      state.layer = 'roads';
    }
    if (state.mode === 'move' && state.layer === 'roads') {
      state.layer = 'overlay';
    }
    cancel();
    refresh();
  });
});
typeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const next = button.dataset['type'] as RoadType;
    if (!sameNetwork(state.type, next)) {
      cancel();
    }
    state.type = next;
    if (isInspector()) {
      state.layer = 'roads';
    }
    if (state.mode === 'delete' || state.mode === 'move' || state.mode === 'tram') {
      cancel();
      state.mode = 'straight';
    }
    state.message = undefined;
    refresh();
  });
});
tramButtons.forEach((button) => {
  button.addEventListener('click', () => {
    state.tramMode = button.dataset['tramMode'] as TramMode;
    cancel();
    refresh();
  });
});
byId('fit').addEventListener('click', fit);
byId('top-view').addEventListener('click', () => {
  scene.view.yaw = 0;
  scene.view.pitch = 0;
  view();
});
byId('zoom-in').addEventListener('click', () => {
  scaleAt(point(map.clientWidth / 2, map.clientHeight / 2), 1.3);
  view();
});
byId('zoom-out').addEventListener('click', () => {
  scaleAt(point(map.clientWidth / 2, map.clientHeight / 2), 1 / 1.3);
  view();
});
// Apply, or say why not: a network that fits flat ground can be too steep on hills.
function tryApply(next: Network): void {
  try {
    apply(next);
  } catch (error) {
    state.message = {
      text: error instanceof Error ? error.message : 'That does not fit.',
      error: true,
    };
    preview();
  }
}
byId('example').addEventListener('click', () => {
  tryApply(
    state.graph.terrain === undefined ? example() : { ...example(), terrain: state.graph.terrain },
  );
  fit();
});
byId('terrain').addEventListener('click', () => {
  const { terrain, ...flat } = state.graph;
  tryApply(terrain === undefined ? { ...state.graph, terrain: hills() } : flat);
});
byId('clear').addEventListener('click', () => {
  if (state.graph.roads.length > 0) {
    apply(state.graph.terrain === undefined ? empty : { ...empty, terrain: state.graph.terrain });
  } else {
    cancel();
  }
});
viewButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const next = button.dataset['view'] as Layer;
    if (isInspector() || isInspector(next)) {
      cancel();
    }
    state.layer = next;
    refresh();
  });
});
undoButton.addEventListener('click', undo);
cancelButton.addEventListener('click', cancel);
elevationButtons.forEach((button) => {
  button.addEventListener('click', () => {
    raise(Number(button.dataset['elevation']));
  });
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'PageUp' || event.key === ']') {
    event.preventDefault();
    raise(1);
  } else if (event.key === 'PageDown' || event.key === '[') {
    event.preventDefault();
    raise(-1);
  } else if (event.key === 'Escape') {
    state.dragging = pointers.size > 0;
    cancel();
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    undo();
  }
});
map.addEventListener('keydown', (event) => {
  const moves: Record<string, Point> = {
    ArrowLeft: point(-10, 0),
    ArrowRight: point(10, 0),
    ArrowUp: point(0, -10),
    ArrowDown: point(0, 10),
  };
  const move = moves[event.key];
  const active = state.cursor ?? point(map.clientWidth / 2, map.clientHeight / 2);
  if (move !== undefined) {
    event.preventDefault();
    const p = add(active, move);
    state.cursor = point(
      Math.max(0, Math.min(map.clientWidth, p.x)),
      Math.max(0, Math.min(map.clientHeight, p.y)),
    );
    if (state.moving !== undefined) {
      updateMove(state.cursor);
    } else {
      preview();
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    state.cursor = active;
    if (state.mode === 'move' && !isInspector()) {
      if (state.moving === undefined) {
        beginMove(active, false);
      } else {
        finishMove();
      }
    } else {
      place(active);
    }
  }
});
new ResizeObserver(() => {
  scene.resize();
  view();
}).observe(map);
const drawing = performance.now();
refresh();
const drawTime = performance.now() - drawing;
fit();
if (city !== undefined) {
  const eyebrow = document.querySelector('.eyebrow');
  if (eyebrow !== null) eyebrow.textContent = `NEON TRANSIT / ${city.title.toUpperCase()}`;
  document.title = `Road Lab · ${city.title}`;
  state.message = {
    text: `${city.title}: generated in ${String(Math.round(city.generated))} ms, laid out in ${String(Math.round(layoutTime))} ms, drawn in ${String(Math.round(drawTime))} ms.${state.problems.length > 0 ? ` ${count(state.problems.length, 'rule break')} to fix.` : ''}`,
    error: false,
  };
  preview();
}
