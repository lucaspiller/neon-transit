import './style.css';
import { empty, example } from '@neon-transit/roadlab/demo.ts';
import {
  drawGraph,
  drawLaneLinks,
  drawTrams,
  layers as levels,
} from '@neon-transit/roadlab/draw.ts';
import { layout, RoadClearanceError } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import type { Layout, Problem } from '@neon-transit/roadlab/geometry.ts';
import { laneLinks } from '@neon-transit/roadlab/lanes.ts';
import { dot, label, line } from '@neon-transit/roadlab/marks.ts';
import type { Mark } from '@neon-transit/roadlab/marks.ts';
import type { LaneLinks, LanePort } from '@neon-transit/roadlab/lanes.ts';
import {
  required,
  add,
  length,
  mix,
  mul,
  nearest,
  offset,
  point,
  stations,
  sub,
} from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import {
  addRoad,
  isReservationLane,
  moveNode,
  nodeHeight,
  nodeLevel,
  removeRoad,
  sameNetwork,
  setNodeHeight,
  types,
  verge,
} from '@neon-transit/roadlab/network.ts';
import type { Network, RoadType, Target, TrackPoint } from '@neon-transit/roadlab/network.ts';
import { placeRoad, snapRoadTarget } from '@neon-transit/roadlab/placement.ts';
import {
  elevation,
  nodeKey,
  roadField,
  roadKey,
  step as heightStep,
} from '@neon-transit/roadlab/elevation.ts';
import { railDirections } from '@neon-transit/roadlab/rail.ts';
import { GroundMesh } from '@neon-transit/roadlab/terrain3d.ts';
import { Ghost, Scene3D } from './scene3d.ts';
import { boxOf, changedAreas, ChunkedRoads, meets, surfacesOf } from './chunks.ts';
import type { Box } from './chunks.ts';
import { ChunkPool } from './pool.ts';
import { cityRequest, loadCity } from './city.ts';
import { groundAt, hills } from '@neon-transit/roadlab/terrain.ts';
import { trackLinks } from '@neon-transit/roadlab/tracks.ts';
import {
  joinTram,
  laneTrack,
  layTram,
  linkTrack,
  pickTrack,
  planTramLink,
  trackAttachment,
} from '@neon-transit/roadlab/tram.ts';

const byId = (id: string): HTMLElement => required(document.getElementById(id));
const map = byId('map');
const scene = new Scene3D(map);
// Roads are meshes from the geometry, built chunk by chunk by a few workers, nearest the camera
// first; the editing overlays are drawn on top. `?workers=0` builds them all on the page.
const workers = Number(
  new URLSearchParams(location.search).get('workers') ??
    Math.max(1, Math.min(6, navigator.hardwareConcurrency - 1)),
);
const pool = workers > 0 ? new ChunkPool(workers, () => scene.view.center) : undefined;
// The map says how many chunks are still to come, for tests and the smoke run.
const base = new ChunkedRoads(pool, () => {
  map.dataset['waiting'] = String(base.waiting);
  scene.render();
});
scene.scene.add(base.group);
// During a node drag, the surfaces the node reshapes as the drag would leave them, drawn flat
// over the roads as they were: the real meshes are built when the node is let go.
const ghost = new Ghost(scene);
const earth = new GroundMesh();
scene.scene.add(earth.group);
const ink = scene.layer(10);
const topology = scene.layer(1_000_000);
const overlay = scene.layer(2_000_000);
// The rule breaks the network already has, outlined above the roads.
const alerts = scene.layer(1_500_000);
// The rule breaks each layout found, for the edit that installs it.
const problemsOf = new WeakMap<Layout, Problem[]>();
const status = byId('status');
const step = byId('step');
const counts = byId('counts');
const undoButton = byId('undo') as HTMLButtonElement;
const cancelButton = byId('cancel') as HTMLButtonElement;
const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-mode]')];
const tramButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-tram-mode]')];
const tramModes = byId('tram-modes');
const typeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-type]')];
const elevationButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-elevation]')];
const elevationOutput = required(document.querySelector<HTMLOutputElement>('#elevation'));
const problemSection = byId('problems');
const problemList = byId('problem-list');

type Mode = 'straight' | 'curve' | 'move' | 'delete' | 'tram';
type TramMode = 'lay' | 'link';
type Layer = 'roads' | 'graph' | 'overlay' | 'lanes' | 'tracks';
interface Move {
  id: number;
  anchor: Point;
  draft?: { graph: Network; layout: Layout };
  rejected?: Point;
  // The surfaces the node's position shapes. A drag redraws only these; the rest stay put.
  around?: Set<string>;
  // The pointer's latest position, laid out at the next frame.
  pending?: Point;
}
let moving: Move | undefined;
// The node the move tool last grabbed: the elevation buttons raise and lower it.
let selectedNode: number | undefined;
// A seeded city from the address (?seed=1&x=..&y=..&r=..), else the example.
const request = cityRequest(location.search);
const city = request === undefined ? undefined : loadCity(request);
let graph = city?.graph ?? example();
pool?.prepare(graph);
// Rules the network already breaks: a generated city can arrive with a few. Edits are refused
// when they add a new one, but the ones there are don't block editing elsewhere.
// Every layout of the session shares one memo, so a drag, an edit, a hover preview or an undo
// works out again only the roads and nodes it changed.
const memo = layoutMemo();
const laidOut = performance.now();
const first = tolerant(graph);
const layoutTime = performance.now() - laidOut;
let result = first.layout;
let problems = first.problems;
let selectedProblem: number | undefined;
let lanePlan: LaneLinks | undefined;
let selectedLane: LanePort | undefined;
const history: Network[] = [];
let mode: Mode = 'straight';
let tramMode: TramMode = 'lay';
let tramStart: TrackPoint | undefined;
let layer: Layer = 'roads';
let type: RoadType = 'street';
let origin: Target | undefined;
let height = 0;
let handle: Point | undefined;
let cursor: Point | undefined;
let message: { text: string; error: boolean } | undefined;
let center = point(0, 0);
let zoom = 4;

const isInspector = (view = layer): boolean => view === 'lanes' || view === 'tracks';

const count = (n: number, noun: string): string => `${String(n)} ${noun}${n === 1 ? '' : 's'}`;

/** The layout of a network that may break rules, with the rules it breaks. */
function tolerant(g: Network): { layout: Layout; problems: Problem[] } {
  const found: Problem[] = [];
  const built = layout(g, { problems: found, memo });
  problemsOf.set(built, found);
  return { layout: built, problems: found };
}
// Where a problem is: round its nodes and the curves of its roads.
function problemBox(g: Network, problem: Problem): Box {
  return boxOf([
    ...problem.nodes.flatMap((id) => {
      const node = g.nodes[id];
      return node === undefined ? [] : [node];
    }),
    ...problem.roads.flatMap((id) => g.roads[id]?.curve ?? []),
  ]);
}
/**
 * Lays out an edited network, throwing like a strict layout when the edit breaks a rule the
 * network didn't already break. Edits renumber nodes and roads, so a problem counts as one the
 * network had when one with the same message was in the same place.
 */
function checked(next: Network): { layout: Layout; problems: Problem[] } {
  const built = tolerant(next);
  const added = addedProblem(next, built.problems);
  if (added !== undefined) {
    throw added.clearance === true
      ? new RoadClearanceError(added.message)
      : new Error(added.message);
  }
  return built;
}
// The first of an edited network's problems the network didn't already have.
function addedProblem(next: Network, found: readonly Problem[]): Problem | undefined {
  const known = problems.map((problem) => ({
    message: problem.message,
    box: problemBox(graph, problem),
  }));
  return found.find((problem) => {
    const box = problemBox(next, problem);
    const near = { minX: box.minX - 2, maxX: box.maxX + 2, minY: box.minY - 2, maxY: box.maxY + 2 };
    return !known.some((old) => old.message === problem.message && meets(old.box, near));
  });
}
const build = (next: Network): Layout => checked(next).layout;

function paintGraph(): void {
  if (layer === 'lanes' || layer === 'tracks') {
    // Junctions sit in the lowest layer; the default field would lift them onto a bridge above.
    const lift = elevation(graph, result, result.layers.size > 0 ? 0 : -1);
    topology.height = lift.raised ? lift.at : undefined;
    topology.marks = lanePlan === undefined ? [] : drawLaneLinks(lanePlan, zoom, selectedLane);
    topologyFor = undefined;
    return;
  }
  // A node drag leaves the marks as they were; its ghost shows where the node goes.
  const marks = drawGraph(graph, result, layer, zoom, mode === 'move', moving?.id);
  // After an edit, only the marks near the chunks it changed need their heights looked up again.
  const areas =
    edited?.to === result && topologyFor?.layout === edited.from && topologyFor.layer === layer
      ? edited.areas
      : undefined;
  if (areas === undefined) topology.marks = marks;
  else topology.edit(marks, areas);
  topologyFor = { layout: result, layer };
}
// What the graph marks were last drawn for.
let topologyFor: { layout: Layout; layer: Layer } | undefined;
// The last edit's layouts and where their road chunks differ.
let edited: { from: Layout; to: Layout; areas: Box[] } | undefined;

// What the ground was last built for.
let built: Layout | undefined;
// The road chunks the ground was last earthworked to, by signature (see ChunkedRoads.areas).
let groundAreas: ReadonlyMap<string, Box> | undefined;

// What moving a node can reshape: the node, its roads, the junctions or bends at their far ends,
// and the other roads there, whose visible stretch those ends trim.
function movedSurfaces(g: Network, id: number): Set<string> {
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
function paintRoads(): void {
  lanePlan =
    layer === 'lanes'
      ? laneLinks(graph, result)
      : layer === 'tracks'
        ? trackLinks(graph, result)
        : undefined;
  const lift = elevation(graph, result);
  // The road meshes take a while to build on a big network: switching tools or road types, which
  // changes no road, keeps the ones there are, and an edit rebuilds only the chunks it changed.
  base.group.visible = layer !== 'graph';
  base.build(graph, result);
  map.dataset['waiting'] = String(base.waiting);
  if (built !== result) {
    const areas = groundAreas === undefined ? undefined : changedAreas(groundAreas, base.areas);
    edited =
      built === undefined || areas === undefined ? undefined : { from: built, to: result, areas };
    built = result;
    // The ground is earthworked to the roads: slow on a big map, so only round the road chunks
    // that changed since it was last built.
    earth.build(
      graph.terrain,
      levels(result).map((level) => elevation(graph, result, result.layers.size > 0 ? level : -1)),
      [...result.streets, ...result.junctions, ...result.bends, ...result.transitions].map(
        ({ pavement }) => pavement,
      ),
      areas,
    );
    groundAreas = base.areas;
    scene.grid = graph.terrain === undefined;
  }
  ink.height = topology.height = overlay.height = alerts.height = lift.raised ? lift.at : undefined;
  ink.marks = layer === 'graph' ? drawTrams(graph, result) : [];
  listProblems();
  counts.textContent = [
    count(graph.roads.length, 'segment'),
    count(graph.nodes.length, 'node'),
    count(result.junctions.length, 'junction'),
    ...(result.crossings.length > 0 ? [count(result.crossings.length, 'level crossing')] : []),
    ...(problems.length > 0 ? [count(problems.length, 'rule break')] : []),
    ...(graph.tramLanes.length > 0
      ? [count(graph.tramLanes.length, 'tram lane'), count(graph.tramLinks.length, 'track link')]
      : []),
  ].join(' · ');
}

// The surfaces a problem concerns: its roads and the junctions or bends at its nodes.
function problemAreas(problem: Problem): Point[][] {
  const nodes = new Set(problem.nodes);
  return [
    ...problem.roads.flatMap((road) => {
      const street = result.streets[road];
      return street === undefined ? [] : [street.pavement];
    }),
    ...[...result.junctions, ...result.bends, ...result.transitions]
      .filter(({ node }) => nodes.has(node))
      .map(({ pavement }) => pavement),
  ];
}
function problemPoints(problem: Problem): Point[] {
  return [
    ...problem.nodes.flatMap((id) => {
      const node = graph.nodes[id];
      return node === undefined ? [] : [node];
    }),
    ...problemAreas(problem).flat(),
  ];
}
// Red outlines over every rule break, brighter on the one picked in the list.
function paintProblems(): void {
  alerts.marks =
    isInspector() || moving?.draft !== undefined
      ? []
      : problems.flatMap((problem, i) => {
          const picked = i === selectedProblem;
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
              const node = graph.nodes[id];
              return node === undefined
                ? []
                : [
                    dot(node, (picked ? 16 : 11) / zoom, undefined, {
                      stroke: color,
                      screen: true,
                    }),
                  ];
            }),
          ];
        });
}
// The list of rule breaks in the panel.
function listProblems(): void {
  problemSection.hidden = problems.length === 0;
  const items = problems.map((problem, i) => {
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
    button.setAttribute('aria-pressed', String(i === selectedProblem));
    button.addEventListener('click', () => {
      focusProblem(i);
    });
    item.append(button);
    return item;
  });
  problemList.replaceChildren(...items);
}
// Centre the view on a rule break and pick it in the list.
function focusProblem(i: number): void {
  const problem = problems[i];
  if (problem === undefined) return;
  selectedProblem = i;
  const points = problemPoints(problem);
  if (points.length > 0) {
    const sum = points.reduce((a, b) => add(a, b), point(0, 0));
    center = mul(sum, 1 / points.length);
    zoom = Math.max(zoom, 3);
  }
  listProblems();
  markedZoom = undefined;
  view();
}

function refresh(): void {
  base.fade = isInspector() ? 0.24 : 0;
  paintRoads();
  map.classList.toggle('moving', mode === 'move' && !isInspector());
  map.classList.toggle('lane-view', isInspector());
  tramModes.hidden = mode !== 'tram' || isInspector();
  tramButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['tramMode'] === tramMode));
  });
  viewButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['view'] === layer));
  });
  undoButton.disabled = history.length === 0;
  modeButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(!isInspector() && b.dataset['mode'] === mode));
  });
  typeButtons.forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset['type'] === type));
  });
  byId('terrain').setAttribute('aria-pressed', String(graph.terrain !== undefined));
  markedZoom = undefined;
  view();
}

// The zoom the graph and problem marks were last drawn at, or undefined to draw them at the next
// view. Panning and turning the view leave them as they are; zooming changes them, as they are
// sized for the screen.
let markedZoom: number | undefined;
let settle: ReturnType<typeof setTimeout> | undefined;
function paintMarks(): void {
  clearTimeout(settle);
  paintGraph();
  paintProblems();
  markedZoom = zoom;
}

function view(): void {
  scene.view.center = center;
  scene.view.zoom = zoom;
  ink.rezoom();
  if (zoom !== markedZoom) {
    // The marks take a while to draw on a big network: a small step, like a trackpad's, waits
    // until zooming stops.
    if (markedZoom === undefined || Math.abs(Math.log(zoom / markedZoom)) > Math.log(1.25)) {
      paintMarks();
    } else {
      clearTimeout(settle);
      settle = setTimeout(() => {
        paintMarks();
        scene.render();
      }, 150);
    }
  }
  preview();
  scene.render();
}

function fit(): void {
  const points = [
    ...result.streets,
    ...result.bends,
    ...result.transitions,
    ...result.junctions,
  ].flatMap((r) => r.pavement);
  const min = point(Infinity, Infinity);
  const max = point(-Infinity, -Infinity);
  for (const { x, y } of points) {
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
  }
  center = points.length > 0 ? mix(min, max, 0.5) : point(0, 0);
  zoom = Math.max(
    0.35,
    Math.min(
      7,
      (map.clientWidth - 44) / Math.max(130, max.x - min.x + 28),
      (map.clientHeight - 108) / Math.max(90, max.y - min.y + 24),
    ),
  );
  view();
}

const ground = (p: Point): number => groundAt(graph.terrain, p);
const toWorld = (p: Point, height = 0): Point => {
  scene.view.center = center;
  scene.view.zoom = zoom;
  return scene.toWorld(p, height);
};
// Height of the surface the last pick landed on, or undefined when it missed every road. Hit tests
// then only consider what is at that level, so a bridge and the road under it are told apart.
let pickedHeight: number | undefined;
// Where the pointer meets the roads as drawn, raised or not, else the ground.
function pickAt(p: Point): Point {
  const lift = elevation(graph, result);
  if (!lift.raised) {
    pickedHeight = undefined;
    return toWorld(p);
  }
  scene.view.center = center;
  scene.view.zoom = zoom;
  const hit = scene.pick(p, lift.surface, lift.top, lift.ground);
  pickedHeight = lift.surface(hit.p) === undefined ? undefined : hit.h;
  return hit.p;
}
const atLevel = (h: number): boolean =>
  pickedHeight === undefined || Math.abs(h - pickedHeight) < 2;
// Drag the ground: whatever was under the pointer stays under it.
function panBy(from: Point, to: Point): void {
  center = add(center, sub(toWorld(from), toWorld(to)));
}
function orbit(dx: number, dy: number): void {
  scene.view.yaw -= dx * 0.008;
  scene.view.pitch -= dy * 0.006;
  scene.clampPitch();
}
function scaleAt(p: Point, factor: number): void {
  const before = toWorld(p);
  zoom = Math.min(160, Math.max(0.35, zoom * factor));
  center = add(center, sub(before, toWorld(p)));
}

function nearRoad(p: Point): { road: number; t: number } | undefined {
  let best: { road: number; t: number; distance: number } | undefined;
  result.streets.forEach(({ rows }, road) => {
    const hit = nearest(rows, p);
    const roadType = required(graph.roads[road]).type;
    const tolerance = Math.max(11 / zoom, types[roadType].half + verge(roadType));
    if (
      hit.distance <= tolerance &&
      (best === undefined || hit.distance < best.distance) &&
      atLevel(elevation(graph, result).road(road, hit.t))
    ) {
      best = { road, ...hit };
    }
  });
  return best;
}

function nearNode(p: Point, radius: number): number | undefined {
  let best = radius;
  let found: number | undefined;
  graph.nodes.forEach((node, id) => {
    const d = length(sub(node, p));
    if (d < best && atLevel(nodeLevel(graph, id))) {
      best = d;
      found = id;
    }
  });
  return found;
}

// New points take the chosen height; a point on an existing road takes that road's height there.
const snap = (p: Point): Target => {
  const target = snapRoadTarget(graph, result, p, type, zoom, pickedHeight);
  if (target.node !== undefined) return target;
  if (target.edge !== undefined) {
    const level = elevation(graph, result).road(target.edge.road, target.edge.t);
    return { ...target, h: Math.round((level - ground(target.p)) * 10) / 10 };
  }
  return { ...target, h: height };
};
const dot2 = (d: Point): number => d.x * d.x + d.y * d.y;
const heightLabel = (h: number): string => (h === 0 ? 'Ground' : `${String(h)} m`);
const clampHeight = (h: number): number => Math.max(0, Math.min(60, h));
function raise(steps: number): void {
  if (mode === 'move' && selectedNode !== undefined) {
    const id = selectedNode;
    const h = clampHeight(nodeHeight(graph, id) + steps * heightStep);
    try {
      apply(setNodeHeight(graph, id, h));
      selectedNode = id;
      message = { text: `N${String(id + 1)} at ${heightLabel(h).toLowerCase()}.`, error: false };
    } catch (error) {
      message = {
        text: error instanceof Error ? error.message : 'That height does not fit.',
        error: true,
      };
    }
    showHeight();
    preview();
    return;
  }
  // A height picked up from a ramp is off the steps; the next press lands back on one.
  height = clampHeight(Math.round((height + steps * heightStep) / heightStep) * heightStep);
  showHeight();
  preview();
}
// The buttons show the grabbed node's height in the move tool, else the height for new roads.
function showHeight(): void {
  elevationOutput.value = heightLabel(
    mode === 'move' && selectedNode !== undefined ? nodeHeight(graph, selectedNode) : height,
  );
}

function tramTarget(world: Point): TrackPoint | undefined {
  return pickTrack(graph, result, world, Math.max(1.75, Math.min(4, 9 / zoom)), pickedHeight);
}

function tramPreview(): Mark[] {
  const hit = cursor === undefined ? undefined : tramTarget(pickAt(cursor));
  const accent = '#ffd2a5';
  const railSigns = railDirections(graph);
  const show = (target: TrackPoint, picked: boolean): Mark[] => {
    const field = roadField(graph, result, target.road);
    const marks = marksFor(target, picked);
    return field.raised ? marks.map((mark) => ({ ...mark, lift: field.at })) : marks;
  };
  const marksFor = (target: TrackPoint, picked: boolean): Mark[] => {
    const { p, dir: tangent } = trackAttachment(graph, result, target);
    const dir = target.lane === null ? mul(tangent, railSigns.get(target.road) ?? 0) : tangent;
    const marker = dot(p, (picked ? 6 : 4) / zoom, '#433a30', {
      stroke: accent,
      width: 1.7 / zoom,
    });
    const back = sub(p, mul(dir, 2 / zoom));
    const tip = add(p, mul(dir, 3 / zoom));
    const direction = [
      marker,
      line(
        [offset(back, dir, -2.5 / zoom), tip, offset(back, dir, 2.5 / zoom)],
        accent,
        1.4 / zoom,
      ),
    ];
    if (target.lane === null) {
      return tramMode === 'link' ? [...direction, label(p, picked ? 'PICKED' : 'RAIL', zoom)] : [];
    }
    const rows = laneTrack(graph, result, { road: target.road, lane: target.lane });
    return [
      line(
        rows.map((row) => row.p),
        accent,
        2.8,
        { opacity: picked ? 0.55 : 0.3 },
      ),
      ...direction,
      label(p, picked ? 'PICKED' : `LANE ${String(target.lane + 1)}`, zoom),
    ];
  };
  let connection: Mark[] = [];
  if (tramStart !== undefined && hit !== undefined) {
    try {
      const link = planTramLink(graph, result, tramStart, hit);
      connection = [
        line(
          linkTrack(graph, result, link).map(({ p }) => p),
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
    ...(tramStart === undefined ? [] : show(tramStart, true)),
  ];
}

function laneAt(p: Point): { lane: LanePort; incoming: boolean } | undefined {
  const plan = lanePlan;
  if (plan === undefined) {
    return undefined;
  }
  let best: { lane: LanePort; incoming: boolean } | undefined;
  let least = 16 / zoom;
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

function previewLanes(): void {
  const plan = lanePlan;
  const lane = selectedLane;
  const tracks = layer === 'tracks';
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
        : isReservationLane(required(graph.roads[lane.road]).type, lane.lane)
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
  const text = message?.text ?? prompt;
  if (status.textContent !== text) {
    status.textContent = text;
  }
  status.dataset['kind'] = 'hint';
  cancelButton.hidden = lane === undefined;
  const hovered = cursor === undefined ? undefined : laneAt(pickAt(cursor));
  overlay.marks =
    hovered === undefined
      ? []
      : [
          dot(hovered.lane.p, 9 / zoom, undefined, {
            stroke: hovered.incoming ? '#e5fff7' : '#9aafbe',
            screen: true,
          }),
        ];
}

function preview(): void {
  if (isInspector()) {
    previewLanes();
    return;
  }
  const active =
    origin === undefined
      ? 1
      : mode === 'curve' && handle === undefined
        ? 2
        : mode === 'curve'
          ? 3
          : 2;
  const steps = mode === 'curve' ? 3 : 2;
  const tool =
    mode === 'move'
      ? 'MOVE NODES'
      : mode === 'delete'
        ? 'DELETE SEGMENT'
        : mode === 'tram'
          ? tramMode === 'lay'
            ? 'TRAM · LAY TRACK'
            : `TRAM · LINK TRACKS · STEP ${tramStart === undefined ? '1' : '2'} OF 2`
          : `${mode.toUpperCase()} ${type === 'rail' ? 'TRACK' : 'ROAD'} · STEP ${String(active)} OF ${String(steps)}`;
  const prompt =
    mode === 'move'
      ? moving === undefined
        ? 'Drag a node to reshape its roads.'
        : 'Release to move the node. Invalid positions are rejected.'
      : mode === 'delete'
        ? 'Tap a road or track to remove it.'
        : mode === 'tram'
          ? tramMode === 'lay'
            ? 'Tap a road lane or a boulevard reservation to lay track.'
            : tramStart === undefined
              ? 'Tap a lane or railway to start the link.'
              : 'Tap an adjoining lane or nearby track with a compatible direction.'
          : active === 1
            ? 'Tap the map to set the start.'
            : active < steps
              ? 'Tap a point to pull the bend toward.'
              : type === 'rail'
                ? 'Tap to finish. Railway direction is set when linked to tram track.'
                : 'Tap to finish. Tap an existing road to join it.';
  const text = message?.text ?? prompt;
  if (step.textContent !== tool) {
    step.textContent = tool;
  }
  if (status.textContent !== text) {
    status.textContent = text;
  }
  status.dataset['kind'] = message?.error === true ? 'error' : 'hint';
  cancelButton.hidden = origin === undefined && moving === undefined && tramStart === undefined;
  if (mode === 'tram') {
    overlay.marks = tramPreview();
    return;
  }
  const parts: Mark[] = [];
  let accent = '#87efd4';
  const addTarget = (p: Point, snapped: boolean, h = ground(p)): void => {
    // A disc on the ground below, and off the ground a dashed post up to the point, show its height.
    const floor = ground(p);
    parts.push(
      dot(p, 14 / zoom, accent, {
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
        dot(p, 14 / zoom, accent, { opacity: 0.35, lift: () => h, occluded: true }),
      );
    }
    parts.push(
      dot(p, (snapped ? 7 : 4) / zoom, snapped ? '#203b3d' : '#203640', {
        stroke: accent,
        width: 1.5 / zoom,
        lift: () => h,
      }),
    );
  };
  const heightOf = (target: Target): number =>
    target.node === undefined ? ground(target.p) + (target.h ?? 0) : nodeLevel(graph, target.node);
  if (mode === 'move') {
    const nodeRing = (id: number, radius: number, color: string): Mark => {
      const h = nodeLevel(graph, id);
      return dot(required(graph.nodes[id]), radius / zoom, undefined, {
        stroke: color,
        screen: true,
        lift: () => h,
      });
    };
    if (selectedNode !== undefined && moving === undefined) {
      parts.push(nodeRing(selectedNode, 13, '#ffd2a5'));
    }
    if (moving?.rejected !== undefined) {
      const h = nodeLevel(graph, moving.id);
      parts.push(dot(moving.rejected, 8 / zoom, '#ff997c', { opacity: 0.8, lift: () => h }));
    } else if (cursor !== undefined && moving === undefined) {
      const at = pickAt(cursor);
      const id = nearNode(at, 20 / zoom);
      const h = pickedHeight ?? ground(at);
      parts.push(
        id === undefined ? dot(at, 3 / zoom, accent, { lift: () => h }) : nodeRing(id, 10, accent),
      );
    }
  } else if (mode === 'delete') {
    const hit = cursor === undefined ? undefined : nearRoad(pickAt(cursor));
    if (hit !== undefined) {
      parts.push({
        kind: 'area',
        polygon: required(result.streets[hit.road]).pavement,
        fill: '#f97272',
        fillOpacity: 0.35,
        stroke: '#ff9a94',
        width: 0.3,
      });
    }
  } else {
    let start = origin;
    const p = cursor === undefined ? undefined : pickAt(cursor);
    const placingHandle = mode === 'curve' && origin !== undefined && handle === undefined;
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
        const placement = placeRoad(graph, start, target, type, handle, false, build);
        start = placement.start;
        target = placement.end;
        draft = placement.graph;
        built = placement.layout;
      } catch (error) {
        invalid = error instanceof Error ? error.message : 'That road could not be built.';
        try {
          // Still show the shape it would have.
          draft = addRoad(graph, start, target, type, handle);
        } catch {
          // Endpoints too close for a shape: fall back to a straight guide.
        }
      }
    }
    if (invalid !== undefined) accent = '#ff8a7a';
    const band = invalid === undefined ? '#51d1b3' : '#f05a4a';
    if (invalid !== undefined && message === undefined) {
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
          zoom,
        ),
        lift: () => from,
      });
    }
    const to = target === undefined ? height : heightOf(target);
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
    if (handle !== undefined) {
      const mid = (from + to) / 2;
      addTarget(handle, true, mid);
      parts.push({ ...label(handle, 'BEND', zoom), lift: () => mid });
      if (start !== undefined && target === undefined) {
        parts.unshift(
          line([start.p, handle], '#a4b6c4', 1 / zoom, { opacity: 0.6, lift: () => from }),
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
          guides.unshift(line(points, band, 2 * types[type].half, { opacity: 0.23, lift: climb }));
        }
        if (handle !== undefined) {
          guides.push(
            line([start.p, handle, target.p], '#a4b6c4', 1 / zoom, { opacity: 0.5, lift: climb }),
          );
        }
        parts.unshift(...guides);
      }
      addTarget(target.p, target.node !== undefined || target.edge !== undefined, to);
      if (target.node !== undefined) {
        parts.push({
          ...label(target.p, `SNAP · N${String(target.node + 1)}`, zoom),
          lift: () => to,
        });
      } else {
        parts.push({
          ...label(target.p, `${String(Math.round(to * 10) / 10)} m`, zoom),
          size: 16 / zoom,
          lift: () => to,
        });
      }
    }
  }
  overlay.marks = parts;
}

// Hover previews build the road in full, so draw at most one per frame however fast the mouse.
let previewQueued = false;
function schedulePreview(): void {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(() => {
    previewQueued = false;
    preview();
  });
}

function cancel(): void {
  if (moving !== undefined) {
    moving = undefined;
    map.classList.remove('moving-node');
    ghost.hide();
    paintRoads();
    paintGraph();
    paintProblems();
  }
  origin = handle = tramStart = selectedNode = undefined;
  showHeight();
  if (selectedLane !== undefined) {
    selectedLane = undefined;
    paintGraph();
  }
  message = undefined;
  preview();
}

function apply(next: Network, nextLayout = build(next)): void {
  history.push(graph);
  graph = next;
  result = nextLayout;
  problems = problemsOf.get(nextLayout) ?? [];
  selectedProblem = undefined;
  cancel();
  refresh();
}

function undo(): void {
  const previous = history.pop();
  if (previous !== undefined) {
    graph = previous;
    ({ layout: result, problems } = tolerant(graph));
    selectedProblem = undefined;
    cancel();
    refresh();
  }
}

function placeTram(p: Point): void {
  const picked = tramTarget(p);
  if (picked === undefined) {
    throw new Error('Tap a road lane, boulevard reservation, or railway.');
  }
  if (tramMode === 'lay') {
    if (picked.lane === null) {
      throw new Error('That railway already has rails. Tap a road lane to lay tram track.');
    }
    const next = layTram(graph, picked);
    if (next !== graph) {
      apply(next, result);
    } else {
      message = {
        text: 'This lane already has track. Choose Link tracks to connect it.',
        error: false,
      };
    }
  } else if (tramStart === undefined) {
    tramStart = picked;
  } else {
    const link = planTramLink(graph, result, tramStart, picked);
    const next = joinTram(graph, link);
    if (next !== graph) {
      apply(next);
    } else {
      cancel();
      message = { text: 'These tracks are already linked.', error: false };
    }
  }
}

function place(local: Point): void {
  message = undefined;
  // The pointer marks the ground spot: changing the height raises the point, it doesn't move it.
  const p = pickAt(local);
  if (isInspector()) {
    const hit = laneAt(p);
    if (hit?.incoming === true) {
      selectedLane = hit.lane;
      paintGraph();
    } else {
      message = {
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
    if (mode === 'move') {
      return;
    }
    if (mode === 'tram') {
      placeTram(p);
    } else if (mode === 'delete') {
      const hit = nearRoad(p);
      if (hit !== undefined) {
        apply(removeRoad(graph, hit.road));
      } else {
        message = { text: 'No segment here. Select a road to delete it.', error: false };
      }
    } else if (origin === undefined) {
      origin = snap(p);
      // Starting on a road carries on at its height, until the height buttons change it.
      if (origin.node !== undefined || origin.edge !== undefined) {
        const h = origin.node === undefined ? (origin.h ?? 0) : nodeHeight(graph, origin.node);
        height = Math.round(h * 10) / 10;
        showHeight();
      }
    } else if (mode === 'curve' && handle === undefined) {
      if (length(sub(p, origin.p)) < 1) {
        throw new Error('Place the handle away from the start.');
      }
      handle = p;
    } else {
      const target = snap(p);
      const built = placeRoad(graph, origin, target, type, handle, false, build);
      const reused = built.end.node ?? (built.start !== origin ? built.start.node : undefined);
      apply(built.graph, built.layout);
      if (reused !== undefined) {
        message = {
          text: `Joined existing node N${String(reused + 1)}. Tap to start another road.`,
          error: false,
        };
      }
    }
  } catch (error) {
    message = {
      text: error instanceof Error ? error.message : 'That edit could not be built.',
      error: true,
    };
  }
  preview();
}

function beginMove(p: Point, touch: boolean): boolean {
  const id = nearNode(pickAt(p), (touch ? 26 : 20) / zoom);
  if (id === undefined) {
    return false;
  }
  // Drag on the node's own level, so it stays under the pointer at any height.
  const node = required(graph.nodes[id]);
  moving = { id, anchor: sub(node, toWorld(p, nodeLevel(graph, id))) };
  selectedNode = id;
  showHeight();
  message = undefined;
  map.classList.add('moving-node');
  paintGraph();
  preview();
  return true;
}

// Pointer moves can come faster than a big network lays out: each frame takes the latest.
function updateMove(p: Point): void {
  const move = required(moving);
  const queued = move.pending !== undefined;
  move.pending = p;
  if (queued) return;
  requestAnimationFrame(() => {
    if (moving === move) flushMove(move);
  });
}

function flushMove(move: Move): void {
  const p = move.pending;
  if (p === undefined) return;
  delete move.pending;
  const position = add(toWorld(p, nodeLevel(graph, move.id)), move.anchor);
  try {
    // Laid out every frame, to tell whether the node may go there, but drawn as a ghost: the
    // real meshes wait for the node to be let go.
    const next = moveNode(graph, move.id, position);
    const { layout: draft, problems: found } = tolerant(next);
    const added = addedProblem(next, found);
    move.around ??= movedSurfaces(graph, move.id);
    const lift = elevation(graph, result);
    ghost.show(
      surfacesOf(draft, move.around),
      lift.raised ? lift.at : () => 0,
      { at: position, h: nodeLevel(next, move.id), radius: 8 / zoom },
      added !== undefined,
    );
    if (added !== undefined) {
      move.rejected = position;
      message = { text: added.message, error: true };
    } else {
      const first = move.draft === undefined;
      move.draft = { graph: next, layout: draft };
      delete move.rejected;
      message = undefined;
      if (first) paintProblems();
    }
  } catch (error) {
    ghost.hide();
    move.rejected = position;
    message = {
      text: error instanceof Error ? error.message : 'That position does not fit.',
      error: true,
    };
  }
  preview();
}

function finishMove(): void {
  const move = required(moving);
  flushMove(move);
  const draft = move.draft;
  moving = undefined;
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
    selectedNode = move.id;
    showHeight();
  }
}

const localPoint = (event: MouseEvent): Point => {
  const rect = map.getBoundingClientRect();
  return point(event.clientX - rect.left, event.clientY - rect.top);
};
const pointers = new Map<number, Point>();
let down = point(0, 0);
let dragging = false;
// Left drag on empty ground or right drag pans; middle drag (or two fingers) rotates and tilts.
let gesture: 'pan' | 'orbit' = 'pan';
map.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});
map.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 && event.button !== 1 && event.button !== 2) {
    return;
  }
  const p = localPoint(event);
  if (pointers.size === 0) {
    down = p;
    dragging = event.button !== 0;
    gesture = event.button === 1 ? 'orbit' : 'pan';
    if (!dragging && mode === 'move' && !isInspector()) {
      beginMove(p, event.pointerType === 'touch');
    } else if (!dragging && event.pointerType === 'touch') {
      cursor = p;
      preview();
    }
  } else {
    if (moving !== undefined) {
      cancel();
    }
    dragging = true;
  }
  pointers.set(event.pointerId, p);
  map.setPointerCapture(event.pointerId);
});
map.addEventListener('pointermove', (event) => {
  const p = localPoint(event);
  const before = pointers.get(event.pointerId);
  if (before === undefined) {
    if (event.pointerType === 'mouse') {
      cursor = p;
      schedulePreview();
    }
    return;
  }
  if (moving !== undefined) {
    pointers.set(event.pointerId, p);
    // So the hover mark is where the node was let go, not where it was grabbed.
    if (event.pointerType === 'mouse') cursor = p;
    if (length(sub(p, down)) > 2 || moving.draft !== undefined || moving.rejected !== undefined) {
      updateMove(p);
    }
    return;
  }
  const wasDragging = dragging;
  if (length(sub(p, down)) > (event.pointerType === 'touch' ? 14 : 5)) {
    dragging = true;
  }
  const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
  pointers.set(event.pointerId, p);
  if (dragging) {
    cursor = undefined;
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
    } else if (gesture === 'orbit') {
      const from = wasDragging ? before : down;
      orbit(p.x - from.x, p.y - from.y);
    } else {
      panBy(wasDragging ? before : down, p);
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
  if (moving !== undefined) {
    if (up) {
      finishMove();
    } else {
      cancel();
    }
  } else if (!dragging && up && (mode !== 'move' || isInspector())) {
    const p = event.pointerType === 'touch' ? down : localPoint(event);
    cursor = event.pointerType === 'mouse' ? p : undefined;
    place(p);
  } else {
    cursor = undefined;
    preview();
  }
}
map.addEventListener('pointerup', release);
map.addEventListener('pointercancel', release);
map.addEventListener('lostpointercapture', release);
map.addEventListener('pointerleave', () => {
  cursor = undefined;
  preview();
});
map.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    cursor = localPoint(event);
    scaleAt(cursor, Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004));
    view();
  },
  { passive: false },
);

modeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    mode = button.dataset['mode'] as Mode;
    if (isInspector()) {
      layer = 'roads';
    }
    if (mode === 'move' && layer === 'roads') {
      layer = 'overlay';
    }
    cancel();
    refresh();
  });
});
typeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    const next = button.dataset['type'] as RoadType;
    if (!sameNetwork(type, next)) {
      cancel();
    }
    type = next;
    if (isInspector()) {
      layer = 'roads';
    }
    if (mode === 'delete' || mode === 'move' || mode === 'tram') {
      cancel();
      mode = 'straight';
    }
    message = undefined;
    refresh();
  });
});
tramButtons.forEach((button) => {
  button.addEventListener('click', () => {
    tramMode = button.dataset['tramMode'] as TramMode;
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
    message = { text: error instanceof Error ? error.message : 'That does not fit.', error: true };
    preview();
  }
}
byId('example').addEventListener('click', () => {
  tryApply(graph.terrain === undefined ? example() : { ...example(), terrain: graph.terrain });
  fit();
});
byId('terrain').addEventListener('click', () => {
  const { terrain, ...flat } = graph;
  tryApply(terrain === undefined ? { ...graph, terrain: hills() } : flat);
});
byId('clear').addEventListener('click', () => {
  if (graph.roads.length > 0) {
    apply(graph.terrain === undefined ? empty : { ...empty, terrain: graph.terrain });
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
    layer = next;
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
    dragging = pointers.size > 0;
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
  const active = cursor ?? point(map.clientWidth / 2, map.clientHeight / 2);
  if (move !== undefined) {
    event.preventDefault();
    const p = add(active, move);
    cursor = point(
      Math.max(0, Math.min(map.clientWidth, p.x)),
      Math.max(0, Math.min(map.clientHeight, p.y)),
    );
    if (moving !== undefined) {
      updateMove(cursor);
    } else {
      preview();
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    cursor = active;
    if (mode === 'move' && !isInspector()) {
      if (moving === undefined) {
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
  message = {
    text: `${city.title}: generated in ${String(Math.round(city.generated))} ms, laid out in ${String(Math.round(layoutTime))} ms, drawn in ${String(Math.round(drawTime))} ms.${problems.length > 0 ? ` ${count(problems.length, 'rule break')} to fix.` : ''}`,
    error: false,
  };
  preview();
}
