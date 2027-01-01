import './style.css';
import type { TransitDraft } from '@neon-transit/render-3d';
import {
  daylightAt,
  SECONDS_PER_TICK,
  TICKS_PER_DAY,
  TICKS_PER_HOUR,
  TICKS_PER_SECOND,
} from '@neon-transit/core';
import type { OutputMessage } from './protocol.ts';
import type { City } from '@neon-transit/core';
import type { Command, DepotView } from '@neon-transit/sim';
import { depotOpenSpots } from '@neon-transit/sim';
import { DEPOT_HINT, state, tools } from './game-state.ts';
import {
  debugPanel,
  hintText,
  moneyText,
  noticeBox,
  buildMenus,
  menuButtons,
  toolButtons,
  tipFor,
} from './game-dom.ts';
import { send } from './game-worker.ts';
import { TOOL_HINTS, TRAM_HINTS, trackHint } from './game-hints.ts';
import {
  busPosition,
  follow,
  openPicked,
  pickRadius,
  showPanels,
  showPersonMarks,
  showProfile,
} from './game-desk.ts';
import { draftPlanner } from './game-city.ts';

export function sendCommands(commands: readonly Command[]): void {
  for (const command of commands) {
    send({ type: 'command', command });
  }
}

export function money(value: number): string {
  return `${value < 0 ? '−' : ''}§${Math.abs(Math.round(value)).toLocaleString('en')}`;
}

/** Money, notices and the selected line's panel; and the tools' view of the network. */
export function showTransit(output: OutputMessage): void {
  tools.update(output.transit);
  // A line or depot the sim just made for the tools opens; one taken away doesn't open its parent.
  openPicked(state.selectedBefore, undefined);
  sendCommands(tools.drain());
  const { economy } = output;
  moneyText.textContent = money(economy.money);
  tipFor(
    moneyText,
    `Money${economy.locked ? ' (credit used up)' : ''} · ${String(output.counts.waiting)} waiting · ${String(output.counts.riding)} on buses`,
  );
  moneyText.classList.toggle('debt', economy.money < 0);
  // The hint to place a depot is stale once every line has one.
  if (output.transit.lines.every((l) => l.depot >= 0)) {
    for (const item of noticeBox.querySelectorAll('div')) {
      if (item.textContent === DEPOT_HINT) {
        item.remove();
      }
    }
  }
  for (const notice of output.notices) {
    const item = document.createElement('div');
    item.textContent = notice;
    noticeBox.append(item);
    setTimeout(() => {
      item.remove();
    }, 5000);
  }
  showToolState();
}

/** The line being drawn, with the route the buses would drive (to the stop under the cursor too). */
export function plannedDraft(): TransitDraft | undefined {
  const draft = tools.draft();
  const stops = tools.routeStops(state.lastHover, pickRadius());
  // The planner only once there is a line to plan: a new city's takes a quarter of a second.
  const planner = draft === undefined || stops === undefined ? undefined : draftPlanner();
  if (draft === undefined || stops === undefined || planner === undefined) {
    return draft;
  }
  if (state.lastOutput !== undefined) {
    planner.setClosed(state.lastOutput.edgeLoad);
  }
  const route = planner.plan(stops.stops, stops.hover);
  return route === undefined ? draft : { ...draft, ...route };
}

export function showToolState(): void {
  state.view?.setDraft(tools.draft());
  state.view?.setSelection(tools.selection);
  state.city3d?.setDraft(plannedDraft());
  state.city3d?.setSelection(tools.selection);
  showPanels();
  showProfile();
  // A tool in hand shows the menu it's in (it may come from a key or a panel).
  if (tools.tool !== 'select') {
    state.buildMenu = tools.tool === 'track' ? 'tram' : tools.vehicle;
  }
  for (const button of menuButtons) {
    button.classList.toggle('active', button.dataset['menu'] === state.buildMenu);
  }
  for (const menu of buildMenus) {
    menu.hidden = menu.dataset['menu'] !== state.buildMenu;
  }
  for (const button of toolButtons) {
    const mode = button.dataset['trackMode'];
    button.classList.toggle(
      'active',
      button.dataset['tool'] === tools.tool && (mode === undefined || mode === tools.trackMode),
    );
  }
  hintText.textContent =
    tools.tool === 'track'
      ? trackHint()
      : ((tools.vehicle === 'tram' ? TRAM_HINTS[tools.tool] : undefined) ?? TOOL_HINTS[tools.tool]);
  showDepotOpen();
  state.dirty = true;
}

/** The lots a depot could go on, for the city, vehicle and taken lots they were worked out for. */
let openLots: { city: City; taken: string; lots: number[] } | undefined;

/** With the Depot tool out: lights the lots a depot could go on, faintly, in both views; otherwise hides them. */
export function showDepotOpen(): void {
  const city = state.currentCity;
  let lots: number[] | undefined;
  if (tools.tool === 'depot' && city !== undefined) {
    const taken = tools.depotLots();
    const key = `${tools.vehicle}:${[...taken].sort((a, b) => a - b).join(',')}`;
    if (openLots?.city !== city || openLots.taken !== key) {
      openLots = { city, taken: key, lots: depotOpenSpots(city, taken, tools.vehicle) };
    }
    lots = openLots.lots;
  }
  state.view?.setDepotOpen(lots);
  state.city3d?.setDepotOpen(lots);
}

/** A depot's name: its number and the district it's in. */
export function depotLabel(depot: DepotView | undefined): string {
  if (depot === undefined) {
    return 'none';
  }
  const district = state.currentCity?.lots.district[depot.lot] ?? -1;
  const name = state.currentCity?.districts.name[district];
  return `Depot ${String(depot.id + 1)}${name === undefined ? '' : ` · ${name}`}`;
}

/** The scene and transit version the 3D lights last saw track for. */
const trackShown: { built: unknown; version: number } = { built: undefined, version: -1 };

/** Hands the sim's moving things to the 3D view. */
export function showAgents(output: OutputMessage): void {
  // The day-night cycle, unless the debug panel holds the daylight.
  state.city3d?.followClock(
    daylightAt(output.tick),
    (output.tick % TICKS_PER_DAY) / TICKS_PER_HOUR,
  );
  const agents = state.city3d?.agents;
  // While the 3D city is rebuilt for an edit, the old one stays up: the same place, so the
  // crowd keeps moving on it. Track and signals go by street and wait for the new one.
  const rebuilding = state.city3dFor !== state.currentCity && state.keepPose;
  if (agents === undefined || (state.city3dFor !== state.currentCity && !rebuilding)) {
    return;
  }
  const built = rebuilding ? undefined : state.city3d?.built;
  if (
    built !== undefined &&
    (built !== trackShown.built || output.transit.version !== trackShown.version)
  ) {
    // Laid track signals the junctions it turns through and puts up tram heads.
    built.setTrack(output.transit.track);
    trackShown.built = built;
    trackShown.version = output.transit.version;
  }
  built?.setSignalTime(output.tick * SECONDS_PER_TICK);
  agents.setFrame(
    {
      count: output.agentCount,
      x: output.agentX,
      y: output.agentY,
      kind: output.agentKind,
      id: output.agentId,
      z: output.agentZ,
      heading: output.agentHeading,
      signal: output.agentSignal,
      look: output.agentLook,
      tick: output.tick,
    },
    performance.now(),
  );
}

/**
 * ?mark=car:12 (or walker:, bus:, tram:, stop:, by citizen, bus or stop id): an
 * arrow over it in the 3D view, so the movement viewer's clips say which one to watch.
 */
export const markWanted = /^(car|walker|bus|tram|stop):(\d+)$/.exec(
  new URLSearchParams(window.location.search).get('mark') ?? '',
);

export const markTag = document.createElement('div');

/** Metres above the ground the mark floats, by what it marks. */
export const MARK_HEIGHT: Readonly<Record<string, number>> = {
  car: 2.5,
  walker: 2.6,
  bus: 4.2,
  tram: 4.6,
  stop: 4,
};

export function showMark(): void {
  if (markWanted === null || state.mode !== 'city' || state.city3d === undefined) {
    markTag.hidden = true;
    return;
  }
  const [, kind = '', idText = ''] = markWanted;
  const id = Number(idText);
  let at: { x: number; y: number; z: number } | undefined;
  if (kind === 'car' || kind === 'walker') {
    const p = state.city3d.agentAt(id);
    at = p === undefined ? undefined : { x: p[0], y: p[1], z: p[2] };
  } else if (kind === 'stop') {
    at = state.lastOutput?.transit.stops.find((s) => s.id === id);
  } else {
    at = busPosition(id);
  }
  markTag.hidden = at === undefined;
  if (at !== undefined) {
    const p = state.city3d.toScreen(at.x, at.y, at.z + (MARK_HEIGHT[kind] ?? 3));
    markTag.style.transform = `translate(${String(p.x)}px, ${String(p.y)}px)`;
  }
}

/** Milliseconds between frames with the debug panel's 60 fps limit on. */
const LIMITED_MS = 1000 / 60;
/** When the next frame is due under the limit (on the 60 fps grid, so 144 Hz screens still average 60). */
let nextDue = 0;

export function frame(now: number): void {
  if (debugPanel.limitFps) {
    // A millisecond early is on time: the screen's timestamps jitter.
    if (now < nextDue - 1) {
      requestAnimationFrame(frame);
      return;
    }
    // After a stall, start the grid again instead of drawing frames back to back to catch up.
    nextDue = now - nextDue > LIMITED_MS ? now + LIMITED_MS : nextDue + LIMITED_MS;
  }
  const dt = Math.min(0.1, (now - state.lastFrame) / 1000);
  state.lastFrame = now;
  follow(dt);
  showPersonMarks();
  if (state.mode === 'city') {
    state.city3d?.frame(performance.now(), dt);
    debugPanel.update(state.city3d, now, simRows);
    showMark();
  } else if (state.dirty && state.view !== undefined) {
    state.view.render();
    state.dirty = false;
  }
  requestAnimationFrame(frame);
}

export async function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });
}

/**
 * The debug panel's row for the sim worker: what its last tick (one step, TICKS_PER_SECOND of
 * them a second at 1×) took, and the share of each real second that costs at this speed. Near
 * 100%, the worker can't keep up and the clock runs slower than the speed asked for.
 */
function simRows(): [string, string][] {
  const output = state.lastOutput;
  if (output === undefined) {
    return [];
  }
  const busy = (output.tickMs * TICKS_PER_SECOND * state.speed) / 10;
  return [['sim', `${output.tickMs.toFixed(2)} ms (${busy.toFixed(0)}%)`]];
}
