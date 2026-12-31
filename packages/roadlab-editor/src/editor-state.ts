import './style.css';
import { example } from '@neon-transit/roadlab/demo.ts';
import { RoadClearanceError, layout } from '@neon-transit/roadlab/geometry.ts';
import { layoutMemo } from '@neon-transit/roadlab/memo.ts';
import type { Layout, Problem } from '@neon-transit/roadlab/geometry.ts';
import type { LaneLinks, LanePort } from '@neon-transit/roadlab/lanes.ts';
import { point, required } from '@neon-transit/roadlab/math.ts';
import type { Point } from '@neon-transit/roadlab/math.ts';
import type { Network, RoadType, Target, TrackPoint } from '@neon-transit/roadlab/network.ts';
import { GroundMesh } from '@neon-transit/roadlab/terrain3d.ts';
import { Ghost, Scene3D } from './scene3d.ts';
import { ChunkedRoads, boxOf, meets } from './chunks.ts';
import type { Box } from './chunks.ts';
import { ChunkPool } from './pool.ts';
import { cityRequest, loadCity } from './city.ts';

export const byId = (id: string): HTMLElement => required(document.getElementById(id));

export const map = byId('map');

export const scene = new Scene3D(map);

// Roads are meshes from the geometry, built chunk by chunk by a few workers, nearest the camera
// first; the editing overlays are drawn on top. `?workers=0` builds them all on the page.
export const workers = Number(
  new URLSearchParams(location.search).get('workers') ??
    Math.max(1, Math.min(6, navigator.hardwareConcurrency - 1)),
);

export const pool = workers > 0 ? new ChunkPool(workers, () => scene.view.center) : undefined;

// The map says how many chunks are still to come, for tests and the smoke run.
export const base = new ChunkedRoads(pool, () => {
  map.dataset['waiting'] = String(base.waiting);
  scene.render();
});

// During a node drag, the surfaces the node reshapes as the drag would leave them, drawn flat
// over the roads as they were: the real meshes are built when the node is let go.
export const ghost = new Ghost(scene);

export const earth = new GroundMesh();

export const ink = scene.layer(10);

export const topology = scene.layer(1_000_000);

export const overlay = scene.layer(2_000_000);

// The rule breaks the network already has, outlined above the roads.
export const alerts = scene.layer(1_500_000);

// The rule breaks each layout found, for the edit that installs it.
export const problemsOf = new WeakMap<Layout, Problem[]>();

export const status = byId('status');

export const step = byId('step');

export const counts = byId('counts');

export const undoButton = byId('undo') as HTMLButtonElement;

export const cancelButton = byId('cancel') as HTMLButtonElement;

export const viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];

export const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-mode]')];

export const tramButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-tram-mode]')];

export const tramModes = byId('tram-modes');

export const typeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-type]')];

export const elevationButtons = [
  ...document.querySelectorAll<HTMLButtonElement>('[data-elevation]'),
];

export const elevationOutput = required(document.querySelector<HTMLOutputElement>('#elevation'));

export const problemSection = byId('problems');

export const problemList = byId('problem-list');

export type Mode = 'straight' | 'curve' | 'move' | 'delete' | 'tram';

export type TramMode = 'lay' | 'link';

export type Layer = 'roads' | 'graph' | 'overlay' | 'lanes' | 'tracks';

export interface Move {
  id: number;
  anchor: Point;
  draft?: { graph: Network; layout: Layout };
  rejected?: Point;
  // The surfaces the node's position shapes. A drag redraws only these; the rest stay put.
  around?: Set<string>;
  // The pointer's latest position, laid out at the next frame.
  pending?: Point;
}

// A seeded city from the address (?seed=1&x=..&y=..&r=..), else the example.
export const request = cityRequest(location.search);

export const city = request === undefined ? undefined : loadCity(request);

export const start = city?.graph ?? example();

// Rules the network already breaks: a generated city can arrive with a few. Edits are refused
// when they add a new one, but the ones there are don't block editing elsewhere.
// Every layout of the session shares one memo, so a drag, an edit, a hover preview or an undo
// works out again only the roads and nodes it changed.
export const memo = layoutMemo();

export const laidOut = performance.now();

export const first = tolerant(start);

export const layoutTime = performance.now() - laidOut;

/** What the editor is showing and doing, shared by its parts (they all read and write it). */
export const state = {
  moving: undefined as Move | undefined,
  // The node the move tool last grabbed: the elevation buttons raise and lower it.
  selectedNode: undefined as number | undefined,
  graph: start,
  result: first.layout,
  problems: first.problems,
  selectedProblem: undefined as number | undefined,
  lanePlan: undefined as LaneLinks | undefined,
  selectedLane: undefined as LanePort | undefined,
  mode: 'straight' as Mode,
  tramMode: 'lay' as TramMode,
  tramStart: undefined as TrackPoint | undefined,
  layer: 'roads' as Layer,
  type: 'street' as RoadType,
  origin: undefined as Target | undefined,
  height: 0,
  handle: undefined as Point | undefined,
  cursor: undefined as Point | undefined,
  message: undefined as { text: string; error: boolean } | undefined,
  center: point(0, 0),
  zoom: 4,
  // What the graph marks were last drawn for.
  topologyFor: undefined as { layout: Layout; layer: Layer } | undefined,
  // The last edit's layouts and where their road chunks differ.
  edited: undefined as { from: Layout; to: Layout; areas: Box[] } | undefined,
  // What the ground was last built for.
  built: undefined as Layout | undefined,
  // The road chunks the ground was last earthworked to, by signature (see ChunkedRoads.areas).
  groundAreas: undefined as ReadonlyMap<string, Box> | undefined,
  // The zoom the graph and problem marks were last drawn at, or undefined to draw them at the next
  // view. Panning and turning the view leave them as they are; zooming changes them, as they are
  // sized for the screen.
  markedZoom: undefined as number | undefined,
  settle: undefined as ReturnType<typeof setTimeout> | undefined,
  // Height of the surface the last pick landed on, or undefined when it missed every road. Hit tests
  // then only consider what is at that level, so a bridge and the road under it are told apart.
  pickedHeight: undefined as number | undefined,
  // Hover previews build the road in full, so draw at most one per frame however fast the mouse.
  previewQueued: false,
  down: point(0, 0),
  dragging: false,
  // Left drag on empty ground or right drag pans; middle drag (or two fingers) rotates and tilts.
  gesture: 'pan' as 'pan' | 'orbit',
};

export const history: Network[] = [];

export const isInspector = (view = state.layer): boolean => view === 'lanes' || view === 'tracks';

export const count = (n: number, noun: string): string =>
  `${String(n)} ${noun}${n === 1 ? '' : 's'}`;

/** The layout of a network that may break rules, with the rules it breaks. */
export function tolerant(g: Network): { layout: Layout; problems: Problem[] } {
  const found: Problem[] = [];
  const built = layout(g, { problems: found, memo });
  problemsOf.set(built, found);
  return { layout: built, problems: found };
}

// Where a problem is: round its nodes and the curves of its roads.
export function problemBox(g: Network, problem: Problem): Box {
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
export function checked(next: Network): { layout: Layout; problems: Problem[] } {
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
export function addedProblem(next: Network, found: readonly Problem[]): Problem | undefined {
  const known = state.problems.map((problem) => ({
    message: problem.message,
    box: problemBox(state.graph, problem),
  }));
  return found.find((problem) => {
    const box = problemBox(next, problem);
    const near = { minX: box.minX - 2, maxX: box.maxX + 2, minY: box.minY - 2, maxY: box.maxY + 2 };
    return !known.some((old) => old.message === problem.message && meets(old.box, near));
  });
}

export const build = (next: Network): Layout => checked(next).layout;
