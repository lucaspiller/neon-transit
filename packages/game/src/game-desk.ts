import './style.css';
import { buildingMiddle, fitLot } from '@neon-transit/render-3d';
import type { OutputMessage } from './protocol.ts';
import type { BuildingDetail, CitizenDetail, Command } from '@neon-transit/sim';
import { AgentKind, depotSpot, Phase } from '@neon-transit/sim';
import type { Rider } from './fleet.ts';
import { fleetIndex, fleetOf, linesOf } from './fleet.ts';
import { ConfirmBox } from './confirm-box.ts';
import type { PanelRef, Selected } from './desk.ts';
import { inSelection, refOf, sameRef } from './desk.ts';
import type { Panel } from './panel.ts';
import { Desk } from './panel.ts';
import type { PanelContext, PanelModel } from './panels.ts';
import { busPanel, confirmFor, depotPanel, linePanel, withoutVisit } from './panels.ts';
import { lotName, personPanel } from './person-panel.ts';
import type { BuildingSite } from './building-panel.ts';
import { buildingPanel, lotAt, lotShape } from './building-panel.ts';
import type { Point, Rect } from './place.ts';
import { rectOf } from './place.ts';
import { stepBaseHeadway, stepPeriodHeadway, toggleOwnPeriods } from './service.ts';
import type { ToolHit, ToolName } from './tools.ts';
import { TOOL_NAMES } from './tools.ts';
import { currentProfile, reportError } from './main.ts';
import type { CursorHit } from './game-state.ts';
import {
  FOLLOW_CLOSE,
  FOLLOW_EASE,
  FOLLOW_SPAN,
  RIDERS_POLL,
  profilePanel,
  state,
  tools,
} from './game-state.ts';
import { call } from './game-worker.ts';
import { depotLabel, sendCommands, showToolState } from './game-show.ts';
import { pick, refreshTrackGhost } from './game-cursor.ts';

export const desk = new Desk(panelAct, showToolState, frontChanged, panelClosed);

export const confirmBox = new ConfirmBox();

/** The bus or person the camera follows; its panel owns the follow, and closing it lets go. */
/** CityControls' pan count when following began: a pan since lets go. */
/** While following starts in 3D: the distance the camera is closing in to, once. */
/** Who's on each open bus panel's bus, as last asked, and when. */
export const riders = new Map<number, { list: readonly Rider[]; asked: number }>();

/** Each open person panel's citizen, as last asked, and when. */
export const people = new Map<number, { detail: CitizenDetail | undefined; asked: number }>();

/** Each open building panel's lot, as last asked, and when; and what the page knows of it. */
export const buildings = new Map<
  number,
  { detail: BuildingDetail | undefined; asked: number; site: BuildingSite }
>();

/** Everyone out and about in an output (walking, driving, waiting), for clicks; parked cars aren't people. */
export function peopleOf(output: OutputMessage): { id: number; x: number; y: number }[] {
  const out: { id: number; x: number; y: number }[] = [];
  for (let i = 0; i < output.agentCount; i++) {
    const kind = output.agentKind[i];
    if (kind !== AgentKind.parkedCar) {
      out.push({ id: output.agentId[i] ?? -1, x: output.agentX[i] ?? 0, y: output.agentY[i] ?? 0 });
    }
  }
  return out;
}

export function panelContext(output: OutputMessage): PanelContext {
  return {
    stops: output.transit.stops,
    lines: linesOf(output),
    depots: output.transit.depots,
    period: output.transit.period,
    waiting: output.stopWaiting,
    gaveUp: output.stopGaveUp,
    fleet: fleetOf(output),
    tick: output.tick,
    depotName: depotLabel,
  };
}

/** What a panel shows now; undefined once its thing is gone. */
export function panelModel(panel: Panel, ctx: PanelContext): PanelModel | undefined {
  const { kind, id } = panel.ref;
  switch (kind) {
    case 'bus':
      return busPanel(
        ctx,
        id,
        panel.tab,
        sameRef(state.following, panel.ref),
        riders.get(id)?.list ?? [],
      );
    case 'person':
      return personPanel(
        ctx,
        id,
        people.get(id)?.detail,
        panel.tab,
        sameRef(state.following, panel.ref),
        (lot) => lotName(state.currentCity, lot),
      );
    case 'building': {
      const site = buildingSite(id);
      return state.currentCity === undefined || site === undefined
        ? undefined
        : buildingPanel(ctx, state.currentCity, site, buildings.get(id)?.detail, panel.tab);
    }
    case 'line': {
      const l = ctx.lines.find((x) => x.id === id);
      return l === undefined ? undefined : linePanel(ctx, l, panel.tab, panel.menu);
    }
    case 'depot': {
      const d = ctx.depots.find((x) => x.id === id);
      return d === undefined ? undefined : depotPanel(ctx, d, panel.tab);
    }
  }
}

export function showPanels(): void {
  const output = state.lastOutput;
  if (output === undefined) {
    return;
  }
  const ctx = panelContext(output);
  desk.render((panel) => panelModel(panel, ctx));
  for (const panel of desk.all) {
    const id = panel.ref.id;
    const asked = people.get(id);
    if (panel.ref.kind === 'person' && performance.now() - (asked?.asked ?? 0) > RIDERS_POLL) {
      people.set(id, { detail: asked?.detail, asked: performance.now() });
      call('citizen', { citizen: id }).then((detail) => {
        const now = people.get(id);
        if (now !== undefined) {
          people.set(id, { ...now, detail: detail ?? undefined });
          showPanels();
        }
      }, reportError);
    }
    const lotKnown = buildings.get(id);
    if (
      panel.ref.kind === 'building' &&
      lotKnown !== undefined &&
      performance.now() - lotKnown.asked > RIDERS_POLL
    ) {
      lotKnown.asked = performance.now();
      call('building', { lot: id }).then((detail) => {
        const now = buildings.get(id);
        if (now !== undefined) {
          now.detail = detail ?? undefined;
          showPanels();
        }
      }, reportError);
    }
    const bus = panel.ref.id;
    const known = riders.get(bus);
    if (
      panel.ref.kind !== 'bus' ||
      panel.tab !== 'riders' ||
      performance.now() - (known?.asked ?? 0) <= RIDERS_POLL
    ) {
      continue;
    }
    riders.set(bus, { list: known?.list ?? [], asked: performance.now() });
    call('riders', { bus }).then((list) => {
      const now = riders.get(bus);
      if (now !== undefined) {
        riders.set(bus, { ...now, list });
        showPanels();
      }
    }, reportError);
  }
}

/** The map highlights what the front panel shows (keeping a stop picked on its line). */
export function frontChanged(panel: Panel | undefined): void {
  const ref = panel?.ref;
  if (sameRef(refOf(tools.selection), ref)) {
    return;
  }
  if (ref === undefined) {
    tools.selection = {};
  } else if (ref.kind === 'bus') {
    const fleet = state.lastOutput === undefined ? undefined : fleetOf(state.lastOutput);
    const line = fleet?.line[fleetIndex(fleet, ref.id)] ?? -1;
    tools.selection = { bus: ref.id, line: line < 0 ? undefined : line };
  } else {
    tools.selection = { [ref.kind]: ref.id };
  }
  showToolState();
}

export function panelClosed(ref: PanelRef): void {
  if (ref.kind === 'bus') {
    riders.delete(ref.id);
  }
  if (ref.kind === 'building') {
    buildings.delete(ref.id);
  }
  if (ref.kind === 'person') {
    people.delete(ref.id);
    if (state.placeLit?.person === ref.id) {
      state.placeLit = undefined;
    }
  }
  if (sameRef(state.following, ref)) {
    stopFollowing();
  }
}

/** Opens what the tools just picked (a click, or a line or depot the sim just made), if it's new. */
export function openPicked(before: Selected, at: Point | undefined): void {
  const ref = refOf(tools.selection);
  if (ref !== undefined && !inSelection(before, ref)) {
    desk.open(ref, 'map', at ?? screenOf(ref));
  }
}

/** Where a thing is on screen, for a panel opened without a click. */
export function screenOf(ref: PanelRef): Point | undefined {
  const at = centreOf(ref);
  if (at === undefined) {
    return undefined;
  }
  return state.mode === 'city'
    ? state.city3d?.toScreen(at.x, at.y, at.z)
    : state.view?.worldToScreen(at.x, at.y);
}

/** A panel button: a command for the sim, or something on the page. */
export function panelAct(
  panel: Panel,
  act: string,
  arg: number | undefined,
  from: HTMLElement,
): void {
  const output = state.lastOutput;
  if (output === undefined) {
    return;
  }
  const n = arg ?? -1;
  const { kind, id } = panel.ref;
  const line = kind === 'line' ? linesOf(output).find((l) => l.id === id) : undefined;
  const beside = { beside: rectOf(panel.root.getBoundingClientRect()) };
  const commands: Command[] = [];
  switch (act) {
    case 'close':
      desk.close(panel);
      break;
    case 'openLine':
      desk.open({ kind: 'line', id: n }, 'panel', beside);
      break;
    case 'openDepot':
      desk.open({ kind: 'depot', id: n }, 'panel', beside);
      break;
    case 'openBus':
      desk.open({ kind: 'bus', id: n }, 'panel', beside);
      break;
    case 'openPerson':
      desk.open({ kind: 'person', id: n }, 'panel', beside);
      break;
    case 'showStop': {
      // From a line's panel the line stays picked; from elsewhere, the first line calling there.
      const on = output.transit.lines.find((l) => l.stops.includes(n))?.id;
      tools.selection = { line: kind === 'line' ? id : on, stop: n };
      const stop = output.transit.stops.find((s) => s.id === n);
      if (stop !== undefined) {
        centreOn(stop);
      }
      break;
    }
    case 'showLot': {
      // A second click on the lit place puts it out.
      if (state.placeLit?.person === id && state.placeLit.lot === n) {
        state.placeLit = undefined;
        break;
      }
      state.placeLit = { person: id, lot: n };
      const at = lotCentre(n);
      if (at !== undefined) {
        if (sameRef(state.following, panel.ref)) {
          stopFollowing();
        }
        centreOn(at);
      }
      break;
    }
    case 'centre': {
      const at = centreOf(panel.ref);
      if (at !== undefined) {
        centreOn(at);
      }
      break;
    }
    case 'follow':
      if (sameRef(state.following, panel.ref)) {
        stopFollowing();
      } else {
        state.following = panel.ref;
        state.followPans = state.city3d?.controls.pans ?? 0;
        state.followZoom = FOLLOW_CLOSE;
      }
      break;
    case 'addStop':
      if (line !== undefined) {
        tools.addStops(line.id);
      }
      break;
    case 'depotMenu':
      panel.menu = !panel.menu;
      break;
    case 'setDepot':
      panel.menu = false;
      if (line !== undefined) {
        commands.push({ type: 'setLineDepot', line: line.id, depot: n });
      }
      break;
    case 'pickDepot':
      panel.menu = false;
      if (line !== undefined) {
        tools.pickDepot(line.id);
      }
      break;
    case 'removeLine':
      commands.push({ type: 'removeLine', line: n });
      break;
    case 'removeVisit': {
      const stops = line === undefined ? undefined : withoutVisit(line, n);
      if (line !== undefined && stops !== undefined) {
        commands.push({ type: 'editLine', line: line.id, stops });
      }
      break;
    }
    case 'headway':
      if (line !== undefined) {
        commands.push(stepBaseHeadway(line, n));
      }
      break;
    case 'ownPeriods':
      if (line !== undefined && (n === 1) !== (line.periods !== null)) {
        commands.push(toggleOwnPeriods(line, currentProfile()));
      }
      break;
    case 'periodDown':
    case 'periodUp':
      if (line !== undefined) {
        commands.push(stepPeriodHeadway(line, n, act === 'periodUp' ? 1 : -1));
      }
      break;
    case 'fare':
      if (line !== undefined) {
        commands.push({ type: 'setLineFare', line: line.id, fare: line.fare + n * 0.5 });
      }
      break;
    case 'buyBus':
      commands.push({ type: 'buyBuses', depot: n, count: 1 });
      break;
    case 'sellSpare':
      commands.push({ type: 'sellBuses', depot: n, count: 1 });
      break;
    case 'removeDepot':
      commands.push({ type: 'removeDepot', depot: n });
      break;
    case 'sendHome':
      commands.push({ type: 'sendBusToDepot', bus: n });
      break;
    case 'sellBus':
      commands.push({ type: 'sellBus', bus: n });
      break;
  }
  sendOrAsk(commands, rectOf(from.getBoundingClientRect()));
  showToolState();
}

export function stopFollowing(): void {
  state.following = undefined;
}

/** Where a bus is now, city space: as drawn in 3D, else its last output position. */
export function busPosition(id: number): { x: number; y: number; z: number } | undefined {
  if (state.mode === 'city') {
    const at = state.city3d?.busAt(id);
    if (at !== undefined) {
      return { x: at[0], y: at[1], z: at[2] };
    }
  }
  const o = state.lastOutput;
  if (o === undefined) {
    return undefined;
  }
  for (let i = 0; i < o.busCount; i++) {
    if (o.busId[i] === id) {
      return { x: o.busX[i] ?? 0, y: o.busY[i] ?? 0, z: o.busZ[i] ?? 0 };
    }
  }
  return undefined;
}

/** The middle of what a panel shows: a bus (or the depot it's parked in), a line's stops, or a depot. */
export function centreOf(ref: PanelRef): { x: number; y: number; z: number } | undefined {
  const output = state.lastOutput;
  if (output === undefined) {
    return undefined;
  }
  const { kind, id } = ref;
  if (kind === 'person') {
    return personPosition(id);
  }
  if (kind === 'building') {
    return lotCentre(id);
  }
  if (kind === 'bus') {
    const at = busPosition(id);
    if (at !== undefined) {
      return at;
    }
    const fleet = fleetOf(output);
    const home = fleet.depot[fleetIndex(fleet, id)];
    return output.transit.depots.find((d) => d.id === home);
  }
  if (kind === 'line') {
    const line = output.transit.lines.find((l) => l.id === id);
    const stops = output.transit.stops.filter((s) => line?.stops.includes(s.id) === true);
    if (stops.length === 0) {
      return undefined;
    }
    const mean = (pick: (s: (typeof stops)[number]) => number) =>
      stops.reduce((t, s) => t + pick(s), 0) / stops.length;
    return { x: mean((s) => s.x), y: mean((s) => s.y), z: mean((s) => s.z) };
  }
  return output.transit.depots.find((d) => d.id === id);
}

export function centreOn(at: { x: number; y: number; z: number }): void {
  if (state.mode === 'city') {
    state.city3d?.moveTo(at.x, at.y, at.z, 0);
  } else {
    state.focus = { x: at.x, y: at.y, span: state.focus?.span ?? FOLLOW_SPAN };
    state.view?.setFocus(state.focus);
    state.dirty = true;
  }
}

/**
 * Where a person is now, city space: on their bus, as their agent in the
 * last output, or at the lot they're at.
 */
export function personPosition(id: number): { x: number; y: number; z: number } | undefined {
  const detail = people.get(id)?.detail;
  if (detail?.phase === Phase.ride) {
    return busPosition(detail.bus);
  }
  if (state.mode === 'city' && detail?.phase !== Phase.at) {
    const at = state.city3d?.agentAt(id);
    if (at !== undefined) {
      return { x: at[0], y: at[1], z: at[2] };
    }
  }
  const o = state.lastOutput;
  if (o !== undefined && detail?.phase !== Phase.at) {
    for (let i = 0; i < o.agentCount; i++) {
      if (o.agentId[i] === id && o.agentKind[i] !== AgentKind.parkedCar) {
        return { x: o.agentX[i] ?? 0, y: o.agentY[i] ?? 0, z: o.agentZ[i] ?? 0 };
      }
    }
  }
  return detail === undefined ? undefined : lotCentre(detail.lot);
}

/** What the page knows of a lot for its panel, worked out once while its panel is open. */
export function buildingSite(lot: number): BuildingSite | undefined {
  const city = state.currentCity;
  if (city === undefined || lot < 0 || lot >= city.lots.block.length) {
    return undefined;
  }
  let known = buildings.get(lot);
  if (known === undefined) {
    const { x, y } = lotShape(city, lot);
    const site = { lot, shape: fitLot(city, lot)?.archetype, x, y };
    known = { detail: undefined, asked: 0, site };
    buildings.set(lot, known);
  }
  return known.site;
}

/** The middle of a lot, on the ground. */
export function lotCentre(lot: number): { x: number; y: number; z: number } | undefined {
  const at = state.currentCity === undefined ? undefined : buildingMiddle(state.currentCity, lot);
  return at === undefined ? undefined : { x: at[0], y: at[1], z: at[2] };
}

/** Each frame: the markers for the front panel: the person (or the bus they're on, or the building they're in), where they're going, and a place lit from it. */
export function showPersonMarks(): void {
  if (state.mode !== 'city' || state.city3d === undefined) {
    return;
  }
  const id = tools.selection.person;
  const detail = id === undefined ? undefined : people.get(id)?.detail;
  if (id === undefined) {
    // A building in the front panel gets the marker.
    state.city3d.setPersonMarks({ here: tools.selection.building });
    return;
  }
  const at = personPosition(id);
  state.city3d.setPersonMarks({
    citizen: id,
    at: at === undefined ? undefined : [at.x, at.y, at.z],
    vehicle: detail?.phase === Phase.ride ? detail.bus : undefined,
    here: detail?.phase === Phase.at ? detail.lot : undefined,
    dest: detail !== undefined && detail.dest !== detail.lot ? detail.dest : undefined,
    place: state.placeLit?.person === id ? state.placeLit.lot : undefined,
  });
}

/** Each frame while following: keeps the bus or person in the middle, until a pan, Esc or they're gone. */
export function follow(dt: number): void {
  if (state.following === undefined) {
    return;
  }
  if (
    desk.find(state.following) === undefined ||
    (state.city3d?.controls.pans ?? 0) !== state.followPans
  ) {
    stopFollowing();
    showToolState();
    return;
  }
  const at =
    state.following.kind === 'person'
      ? personPosition(state.following.id)
      : busPosition(state.following.id);
  if (at === undefined) {
    return;
  }
  if (state.mode === 'city') {
    // Closes in once, then leaves the zoom to the wheel.
    const off = state.city3d?.moveTo(at.x, at.y, at.z, dt, FOLLOW_EASE, state.followZoom) ?? 0;
    if (off < 1) {
      state.followZoom = undefined;
    }
  } else {
    state.focus = { x: at.x, y: at.y, span: state.focus?.span ?? FOLLOW_SPAN };
    state.view?.setFocus(state.focus);
    state.dirty = true;
  }
}

export function showProfile(): void {
  const profile = state.lastOutput?.transit.profile;
  if (!state.profileOpen || profile === undefined) {
    return;
  }
  for (const row of profilePanel.querySelectorAll<HTMLElement>('[data-period]')) {
    const value = row.querySelector('.value');
    const factor = profile[Number(row.dataset['period'])] ?? 1;
    if (value !== null) {
      value.textContent = factor === 0 ? 'off' : `×${String(factor)}`;
    }
  }
}

export function setTool(tool: ToolName): void {
  if (!TOOL_NAMES.includes(tool)) {
    throw new Error(`Unknown tool "${tool}" (known: ${TOOL_NAMES.join(', ')})`);
  }
  if (tool === 'track') {
    // Track is in the Tram menu, so what's built next is for trams.
    tools.setVehicle('tram');
  }
  tools.setTool(tool);
  showToolState();
  refreshTrackGhost();
}

/** Metres that count as "on" a stop or line under the cursor. */
export function pickRadius(): number {
  return state.mode === 'map' && state.view !== undefined
    ? Math.max(state.view.metresPerPixel * 10, 12)
    : 20;
}

export function useTool(px: number, py: number, shift: boolean): void {
  const hit = pick(px, py);
  if (hit !== undefined) {
    clickTool({ ...hit, lot: tools.tool === 'select' ? lotUnder(px, py, hit) : undefined }, shift, {
      x: px,
      y: py,
    });
  }
}

/** The building under a click: in 3D the one the ray meets first, on the map the lot the point's in. */
export function lotUnder(px: number, py: number, hit: CursorHit): number | undefined {
  if (state.mode === 'city') {
    return state.city3d?.pickLot(px, py);
  }
  return state.currentCity === undefined ? undefined : lotAt(state.currentCity, hit.x, hit.y);
}

/** A tool click at `hit`, `at` on screen: what it opens goes beside it, and a removal asks first. */
export function clickTool(hit: ToolHit, shift: boolean, at: Point): void {
  const before = tools.selection;
  const commands = tools.click(hit, shift, pickRadius());
  if (commands.some((c) => c.type === 'placeDepot') && depotWillPlace(hit)) {
    // The depot goes where it was clicked: the tool is done, back to looking.
    tools.setTool('select');
    state.view?.setDepotGhost(undefined);
    state.city3d?.setDepotGhost(undefined);
  }
  openPicked(before, at);
  sendOrAsk(commands, { ...at, w: 0, h: 0 });
  showToolState();
  refreshTrackGhost();
}

/** Whether a Depot tool click at `hit` places one: there's room there and the money for it. */
function depotWillPlace(hit: ToolHit): boolean {
  const city = state.currentCity;
  if (city === undefined) {
    return false;
  }
  const spot = depotSpot(city, hit.x, hit.y, tools.depotLots(), tools.vehicle);
  return !('reason' in spot) && (state.lastOutput?.economy.money ?? 0) >= spot.cost;
}

/** Sends `commands`, first asking (by `anchor`, on screen) when they take something away. */
export function sendOrAsk(commands: readonly Command[], anchor: Rect): void {
  const ask =
    state.lastOutput === undefined
      ? undefined
      : confirmFor(panelContext(state.lastOutput), commands);
  if (ask === undefined) {
    sendCommands(commands);
    return;
  }
  confirmBox.ask(ask, anchor, () => {
    sendCommands(commands);
    showToolState();
  });
}
