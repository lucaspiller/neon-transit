import './style.css';
import {
  drawGraph,
  drawLaneLinks,
  drawTrams,
  layers as levels,
} from '@neon-transit/roadlab/draw.ts';
import type { Problem } from '@neon-transit/roadlab/geometry.ts';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { dot } from '@neon-transit/roadlab/marks.ts';
import type { Mark } from '@neon-transit/roadlab/marks.ts';
import { add, mix, mul, point } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Network } from '@neon-transit/roadlab/network.ts';
import { elevation, nodeKey, roadKey } from '@neon-transit/roadlab/elevation.ts';
import { changedAreas } from './chunks.ts';
import { trackLinks } from '@neon-transit/roadlab/tracks.ts';
import {
  alerts,
  base,
  byId,
  count,
  counts,
  earth,
  history,
  ink,
  isInspector,
  map,
  modeButtons,
  overlay,
  problemList,
  problemSection,
  scene,
  state,
  topology,
  tramButtons,
  tramModes,
  typeButtons,
  undoButton,
  viewButtons,
} from './editor-state.ts';
import { preview } from './editor-preview.ts';

export function paintGraph(): void {
  if (state.layer === 'lanes' || state.layer === 'tracks') {
    // Junctions sit in the lowest layer; the default field would lift them onto a bridge above.
    const lift = elevation(state.graph, state.result, state.result.layers.size > 0 ? 0 : -1);
    topology.height = lift.raised ? lift.at : undefined;
    topology.marks =
      state.lanePlan === undefined
        ? []
        : drawLaneLinks(state.lanePlan, state.zoom, state.selectedLane);
    state.topologyFor = undefined;
    return;
  }
  // A node drag leaves the marks as they were; its ghost shows where the node goes.
  const marks = drawGraph(
    state.graph,
    state.result,
    state.layer,
    state.zoom,
    state.mode === 'move',
    state.moving?.id,
  );
  // After an edit, only the marks near the chunks it changed need their heights looked up again.
  const areas =
    state.edited?.to === state.result &&
    state.topologyFor?.layout === state.edited.from &&
    state.topologyFor.layer === state.layer
      ? state.edited.areas
      : undefined;
  if (areas === undefined) topology.marks = marks;
  else topology.edit(marks, areas);
  state.topologyFor = { layout: state.result, layer: state.layer };
}

// What moving a node can reshape: the node, its roads, the junctions or bends at their far ends,
// and the other roads there, whose visible stretch those ends trim.
export function movedSurfaces(g: Network, id: number): Set<string> {
  const keys = new Set([nodeKey(id)]);
  const ends = new Set<number>();
  for (const [i, road] of g.roads.entries()) {
    if (road.a !== id && road.b !== id) continue;
    keys.add(roadKey(i));
    ends.add(road.a === id ? road.b : road.a);
  }
  for (const end of ends) {
    keys.add(nodeKey(end));
    for (const [i, road] of g.roads.entries()) {
      if (road.a === end || road.b === end) keys.add(roadKey(i));
    }
  }
  return keys;
}

// The roads and ground; the graph and problem marks on them are left to the caller. A node drag
// leaves them as they are and draws its ghost over them.
export function paintRoads(): void {
  state.lanePlan =
    state.layer === 'lanes'
      ? laneLinks(state.graph, state.result)
      : state.layer === 'tracks'
        ? trackLinks(state.graph, state.result)
        : undefined;
  const lift = elevation(state.graph, state.result);
  // The road meshes take a while to build on a big network: switching tools or road types, which
  // changes no road, keeps the ones there are, and an edit rebuilds only the chunks it changed.
  base.group.visible = state.layer !== 'graph';
  base.build(state.graph, state.result);
  map.dataset['waiting'] = String(base.waiting);
  if (state.built !== state.result) {
    const areas =
      state.groundAreas === undefined ? undefined : changedAreas(state.groundAreas, base.areas);
    state.edited =
      state.built === undefined || areas === undefined
        ? undefined
        : { from: state.built, to: state.result, areas };
    state.built = state.result;
    // The ground is earthworked to the roads: slow on a big map, so only round the road chunks
    // that changed since it was last built.
    earth.build(
      state.graph.terrain,
      levels(state.result).map((level) =>
        elevation(state.graph, state.result, state.result.layers.size > 0 ? level : -1),
      ),
      [
        ...state.result.streets,
        ...state.result.junctions,
        ...state.result.bends,
        ...state.result.transitions,
      ].map(({ pavement }) => pavement),
      areas,
    );
    state.groundAreas = base.areas;
    scene.grid = state.graph.terrain === undefined;
  }
  ink.height = topology.height = overlay.height = alerts.height = lift.raised ? lift.at : undefined;
  ink.marks = state.layer === 'graph' ? drawTrams(state.graph, state.result) : [];
  listProblems();
  counts.textContent = [
    count(state.graph.roads.length, 'segment'),
    count(state.graph.nodes.length, 'node'),
    count(state.result.junctions.length, 'junction'),
    ...(state.result.crossings.length > 0
      ? [count(state.result.crossings.length, 'level crossing')]
      : []),
    ...(state.problems.length > 0 ? [count(state.problems.length, 'rule break')] : []),
    ...(state.graph.tramLanes.length > 0
      ? [
          count(state.graph.tramLanes.length, 'tram lane'),
          count(state.graph.tramLinks.length, 'track link'),
        ]
      : []),
  ].join(' · ');
}

// The surfaces a problem concerns: its roads and the junctions or bends at its nodes.
export function problemAreas(problem: Problem): Point[][] {
  const nodes = new Set(problem.nodes);
  return [
    ...problem.roads.flatMap((road) => {
      const street = state.result.streets[road];
      return street === undefined ? [] : [street.pavement];
    }),
    ...[...state.result.junctions, ...state.result.bends, ...state.result.transitions]
      .filter(({ node }) => nodes.has(node))
      .map(({ pavement }) => pavement),
  ];
}

export function problemPoints(problem: Problem): Point[] {
  return [
    ...problem.nodes.flatMap((id) => {
      const node = state.graph.nodes[id];
      return node === undefined ? [] : [node];
    }),
    ...problemAreas(problem).flat(),
  ];
}

// Red outlines over every rule break, brighter on the one picked in the list.
export function paintProblems(): void {
  alerts.marks =
    isInspector() || state.moving?.draft !== undefined
      ? []
      : state.problems.flatMap((problem, i) => {
          const picked = i === state.selectedProblem;
          const color = picked ? '#ffb199' : '#ff6b57';
          return [
            ...problemAreas(problem).map((polygon): Mark => ({
              kind: 'area',
              polygon,
              fill: color,
              fillOpacity: picked ? 0.45 : 0.28,
              stroke: color,
              width: 0.4,
            })),
            ...problem.nodes.flatMap((id): Mark[] => {
              const node = state.graph.nodes[id];
              return node === undefined
                ? []
                : [
                    dot(node, (picked ? 16 : 11) / state.zoom, undefined, {
                      stroke: color,
                      screen: true,
                    }),
                  ];
            }),
          ];
        });
}

// The list of rule breaks in the panel.
export function listProblems(): void {
  problemSection.hidden = state.problems.length === 0;
  const items = state.problems.map((problem, i) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const where = [
      ...problem.nodes.map((id) => `N${String(id + 1)}`),
      ...problem.roads.map((id) => `R${String(id + 1)}`),
    ].join(' ');
    button.textContent = problem.message;
    const small = document.createElement('small');
    small.textContent = where;
    button.append(small);
    button.setAttribute('aria-pressed', String(i === state.selectedProblem));
    button.addEventListener('click', () => {
      focusProblem(i);
    });
    item.append(button);
    return item;
  });
  problemList.replaceChildren(...items);
}

// Centre the view on a rule break and pick it in the list.
export function focusProblem(i: number): void {
  const problem = state.problems[i];
  if (problem === undefined) return;
  state.selectedProblem = i;
  const points = problemPoints(problem);
  if (points.length > 0) {
    const sum = points.reduce((a, b) => add(a, b), point(0, 0));
    state.center = mul(sum, 1 / points.length);
    state.zoom = Math.max(state.zoom, 3);
  }
  listProblems();
  state.markedZoom = undefined;
  view();
}

export function refresh(): void {
  base.fade = isInspector() ? 0.24 : 0;
  paintRoads();
  map.classList.toggle('moving', state.mode === 'move' && !isInspector());
  map.classList.toggle('lane-view', isInspector());
  tramModes.hidden = state.mode !== 'tram' || isInspector();
  tramButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['tramMode'] === state.tramMode));
  });
  viewButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['view'] === state.layer));
  });
  undoButton.disabled = history.length === 0;
  modeButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(!isInspector() && b.dataset['mode'] === state.mode));
  });
  typeButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['type'] === state.type));
  });
  byId('terrain').setAttribute('aria-pressed', String(state.graph.terrain !== undefined));
  state.markedZoom = undefined;
  view();
}

export function paintMarks(): void {
  clearTimeout(state.settle);
  paintGraph();
  paintProblems();
  state.markedZoom = state.zoom;
}

export function view(): void {
  scene.view.center = state.center;
  scene.view.zoom = state.zoom;
  ink.rezoom();
  if (state.zoom !== state.markedZoom) {
    // The marks take a while to draw on a big network: a small step, like a trackpad's, waits
    // until zooming stops.
    if (
      state.markedZoom === undefined ||
      Math.abs(Math.log(state.zoom / state.markedZoom)) > Math.log(1.25)
    ) {
      paintMarks();
    } else {
      clearTimeout(state.settle);
      state.settle = setTimeout(() => {
        paintMarks();
        scene.render();
      }, 150);
    }
  }
  preview();
  scene.render();
}

export function fit(): void {
  const points = [
    ...state.result.streets,
    ...state.result.bends,
    ...state.result.transitions,
    ...state.result.junctions,
  ].flatMap((r) => r.pavement);
  const min = point(Infinity, Infinity);
  const max = point(-Infinity, -Infinity);
  for (const { x, y } of points) {
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
  }
  state.center = points.length > 0 ? mix(min, max, 0.5) : point(0, 0);
  state.zoom = Math.max(
    0.35,
    Math.min(
      7,
      (map.clientWidth - 44) / Math.max(130, max.x - min.x + 28),
      (map.clientHeight - 108) / Math.max(90, max.y - min.y + 24),
    ),
  );
  view();
}
