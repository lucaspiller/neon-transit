import './style.css';
import type { City, StreetIndex } from '@neon-transit/core';
import type { AgentStats, SceneMemoryRow } from '@neon-transit/render-3d';
import type { MapOverlay, MapView } from '@neon-transit/render-map';
import type { CityPoint, CityView } from './city/view.ts';
import type { OutputMessage } from './protocol.ts';
import type { Command, TrackPick, TrackStep, VehicleMode } from '@neon-transit/sim';
import type { DraftPlanner } from './draft-route.ts';
import type { PanelRef, Selected } from './desk.ts';
import type { ToolName } from './tools.ts';
import { Tools } from './tools.ts';
import { element } from './game-dom.ts';
import type { UrlOptions } from './game-url.ts';

/** The map from above, or the city in 3D. Both draw the same simulation. */
export type Mode = 'map' | 'city';

export const MODES: readonly Mode[] = ['map', 'city'];

/** The loaded city, for captions and scripts. */
export interface CitySummary {
  readonly seed: number;
  readonly generator: number;
  readonly nodes: number;
  readonly edges: number;
  readonly blocks: number;
  readonly lots: number;
  readonly districts: readonly string[];
  /** Milliseconds generateCity took in the worker; null for a city from a save. */
  readonly generateMs: number | null;
}

/** What scripts (and people in the console) can read off the page. */
export interface NeonTransitApi {
  readonly tick: number;
  readonly clock: string;
  /** Who's out: walking, driving, and of the drivers, held at a full street. */
  readonly moving: { walking: number; driving: number; stuck: number };
  readonly backend: string;
  /** Null until a city is loaded. */
  readonly city: CitySummary | null;
  readonly mode: Mode;
  /** Switches view; the first switch to the city builds it, which takes a few seconds. */
  setMode(mode: Mode): Promise<void>;
  /** 3D only: points the camera from `eye` at `target`, city space, and draws. */
  look(eye: CityPoint, target: CityPoint): Promise<void>;
  /** What's under a point of the screen (CSS pixels) in the current view. */
  pick(px: number, py: number): CursorHit | undefined;
  /** The bus network: money, stops, lines and buses on each, depots and the service profile. */
  readonly transit: {
    money: number;
    stops: number;
    lines: {
      id: number;
      stops: number[];
      /** Out on the line or driving to it ("has"). */
      buses: number;
      needs: number;
      depot: number;
      fare: number;
      /** Real seconds between buses with the buses it has. */
      headway: number;
      /** Real seconds it's meant to run at now; 0 with no service. */
      targetHeadway: number;
      condition: number;
    }[];
    depots: {
      id: number;
      lot: number;
      lots: number[];
      spaces: number;
      x: number;
      y: number;
      buses: number;
      inDepot: number;
      spares: number;
      lines: number[];
    }[];
    profile: number[];
    /** The service period now: peak, day, evening or night. */
    period: string;
    boardings: number;
    riding: number;
    waiting: number;
  };
  readonly tool: ToolName;
  setTool(tool: ToolName): void;
  /** Clicks with the current tool at a screen point (CSS pixels), as a person would. */
  click(px: number, py: number, shift?: boolean): void;
  /** Clicks with the current tool at a map point, metres, snapping to a street as the cursor does. */
  clickWorld(x: number, y: number, shift?: boolean): void;
  /** Where a map point (metres) is in the page, CSS pixels from its top left: for a real mouse. */
  screenOf(x: number, y: number): { x: number; y: number };
  /** Presses a key for the tools (Enter, Escape, Backspace). */
  key(key: string): void;
  /** Sends sim commands straight to the worker. */
  command(...commands: Command[]): void;
  /** Runs the sim on by `ticks` and draws. */
  advance(ticks: number): Promise<void>;
  /** Resolves once the worker has handled everything sent so far and the page has drawn it. */
  settle(): Promise<void>;
  /** Map only: centre and span in metres, or the whole city. */
  setView(focus?: { x: number; y: number; span: number }): void;
  /** Moving agents the 3D view drew last frame; null before it's built. */
  readonly agents: AgentStats | null;
  /** 3D only: every finer level of detail the camera wants is built; false before the city is. */
  readonly detailSettled: boolean;
  /** Where the buses are, from the latest output, city space; mode 1 out to its line, 2 on it, 3 back. */
  readonly buses: {
    x: number;
    y: number;
    z: number;
    line: number;
    depot: number;
    mode: number;
    condition: number;
  }[];
  /** People out and about in the latest output (walking, driving, waiting): citizen number and where, city space. */
  readonly people: { id: number; x: number; y: number }[];
  hash(): Promise<string>;
  /** What the 3D scene's parts hold in arrays (see sceneMemory); empty before the city view is made. */
  sceneMemory(): SceneMemoryRow[];
}

/** A point on the ground, and the street it snaps to if one is close. */
export interface CursorHit {
  readonly x: number;
  readonly y: number;
  readonly z: number | null;
  readonly street: { edge: number; t: number; x: number; y: number; side: 1 | -1 } | null;
  /** The Track tool's: the track lane under the point. */
  readonly track?: TrackPick | null;
  /** The Track tool's: what a click there does (see trackStep). */
  readonly trackStep?: TrackStep | null;
}

/** Pause, 1×, 4× and 10×: at 10× a 45-minute day takes 4.5 minutes, if the sim keeps up. */
export const SPEEDS = [0, 1, 4, 10];

/** Slow motion, from the URL only (the movement viewer uses it). */
export const SLOW_SPEEDS = [0.25, 0.5];

/** How close, metres, the cursor has to be for a street to count as under it. */
export const SNAP_RADIUS = 15;

/** Movement, CSS pixels, that turns a click into a drag. */
export const CLICK_SLOP = 4;

/** Must match the sim's notice for a line drawn with no depot. */
export const DEPOT_HINT = 'Place a depot so this line can run';

export const profilePanel = element('#profile-panel', HTMLDivElement);

export const serviceButton = element('#service', HTMLButtonElement);

export const periodText = element('#period', HTMLSpanElement);

/** Ms between asking the worker who's on the open bus. */
export const RIDERS_POLL = 500;

/** Map span, metres, when following a bus without a view set. */
export const FOLLOW_SPAN = 400;

/** How much of the way the 3D camera closes on a followed bus per 1/60 s. */
export const FOLLOW_EASE = 0.12;

/** How near, metres, and how steeply, radians, the 3D camera closes in on a bus it starts following. */
export const FOLLOW_CLOSE = { distance: 220, pitch: 1.05 };

/** What the game is showing and doing, shared by the parts of main (they all read and write it). */
export const state = {
  profileOpen: false,
  nextId: 1,
  view: undefined as MapView | undefined,
  city3d: undefined as CityView | undefined,
  city3dFor: undefined as City | undefined,
  /** Set when the 3D city is rebuilt for an edited city: its next build leaves the camera alone. */
  keepPose: false,
  currentCity: undefined as City | undefined,
  /** The city an edit being prepared will make (see the 'coming' message). */
  comingCity: undefined as City | undefined,
  streets: undefined as StreetIndex | undefined,
  mode: 'map' as Mode,
  tick: 0,
  moving: { walking: 0, driving: 0, stuck: 0 },
  speed: 1,
  overlay: undefined as MapOverlay | undefined,
  focus: undefined as UrlOptions['focus'],
  citySummary: null as CitySummary | null,
  dirty: false,
  lastOutput: undefined as OutputMessage | undefined,
  planner: undefined as DraftPlanner | undefined,
  lastHover: undefined as CursorHit | undefined,
  selectedBefore: {} as Selected,
  following: undefined as PanelRef | undefined,
  followPans: 0,
  followZoom: undefined as typeof FOLLOW_CLOSE | undefined,
  placeLit: undefined as { person: number; lot: number } | undefined,
  lastFrame: performance.now(),
  cityViewReady: undefined as Promise<CityView> | undefined,
  building: undefined as { city: City; done: Promise<void>; over: boolean } | undefined,
  press: undefined as { x: number; y: number } | undefined,
  /** The build menu open over the dock, Bus's or Tram's. */
  buildMenu: undefined as VehicleMode | undefined,
};

/** The city the 3D view was built for; it's rebuilt when this changes. */
/**
 * The overlay button picked, if any; clicking it again turns it off. Off,
 * the map shows land use (its normal look) and the 3D city its own lights.
 */
/** Kept so a view made after the output arrived (on load) can show it. */
/** Plans the line being drawn with the sim's planner; per city, made when first needed (draftPlanner). */
/** Where the pointer last was, for the draft's pending leg. */
/** The tools' selection before the latest output updated it. */
export const tools = new Tools();
