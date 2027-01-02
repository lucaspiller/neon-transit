import './loading-screen.ts';
import './style.css';
import { formatClock } from '@neon-transit/core';
import { ground } from './city/view.ts';
import type { FromWorker } from './protocol.ts';
import type { VehicleMode } from '@neon-transit/sim';
import { SERVICE_PERIOD_NAMES } from '@neon-transit/sim';
import { lotAt } from './building-panel.ts';
import { installTooltips } from './tooltip.ts';
import { runAside } from './aside.ts';
import { warmEdit } from '@neon-transit/render-3d';
import type { Periods } from './service.ts';
import { stepProfile } from './service.ts';
import type { ToolName } from './tools.ts';
import { TOOL_KEYS } from './tools.ts';
export { state } from './game-state.ts';

import type { Mode, NeonTransitApi } from './game-state.ts';
import { CLICK_SLOP, periodText, profilePanel, serviceButton, state, tools } from './game-state.ts';
import {
  canvas,
  canvas3d,
  clockText,
  cursorTag,
  debugButton,
  debugPanel,
  errorBox,
  loadButton,
  loadFile,
  modeButtons,
  overlayButtons,
  peopleText,
  saveButton,
  speedButtons,
  tipFor,
  toggleDebug,
  menuButtons,
  toolButtons,
} from './game-dom.ts';
import { call, waiting, worker } from './game-worker.ts';
import {
  clickTool,
  desk,
  peopleOf,
  setTool,
  showProfile,
  stopFollowing,
  useTool,
} from './game-desk.ts';
import {
  frame,
  markTag,
  nextFrame,
  sendCommands,
  showAgents,
  showToolState,
  showTransit,
} from './game-show.ts';
import { clickAt, hover, pick, refreshTrackGhost, snap, stepAt, trackAt } from './game-cursor.ts';
import {
  load,
  replaceCity,
  resize,
  setMode,
  setOverlay,
  setSpeed,
  showError,
} from './game-city.ts';
import { isOverlay, start } from './game-url.ts';

declare global {
  interface Window {
    neonTransit: NeonTransitApi;
  }
}

cursorTag.id = 'cursor-tag';
cursorTag.hidden = true;
document.body.append(cursorTag);
debugPanel.shown = new URLSearchParams(window.location.search).get('debug') === '1';
debugButton.classList.toggle('active', debugPanel.shown);

debugButton.addEventListener('click', toggleDebug);
// --- Worker calls ---

// --- State and drawing ---

window.neonTransit = {
  get tick() {
    return state.tick;
  },
  get clock() {
    return formatClock(state.tick);
  },
  get moving() {
    return state.moving;
  },
  get backend() {
    return state.view?.backend ?? 'none';
  },
  get city() {
    return state.citySummary;
  },
  get mode() {
    return state.mode;
  },
  setMode,
  look: async (eye, target) => {
    if (state.city3d === undefined || state.mode !== 'city') {
      throw new Error('look() needs the city view: setMode("city") first');
    }
    state.city3d.look(eye, target);
    state.city3d.frame(performance.now(), 0);
    await nextFrame();
    state.city3d.frame(performance.now(), 0);
    await nextFrame();
  },
  pick,
  get transit() {
    const o = state.lastOutput;
    return {
      money: o?.economy.money ?? 0,
      stops: o?.transit.stops.length ?? 0,
      lines: (o?.transit.lines ?? []).map((l) => ({
        id: l.id,
        stops: [...l.stops],
        buses: l.buses,
        needs: l.needs,
        depot: l.depot,
        fare: l.fare,
        headway: l.headway,
        targetHeadway: l.targetHeadway,
        condition: l.condition,
      })),
      depots: (o?.transit.depots ?? []).map((d) => ({
        id: d.id,
        lot: d.lot,
        lots: [...d.lots],
        spaces: d.spaces,
        x: d.x,
        y: d.y,
        buses: d.buses,
        inDepot: d.inDepot,
        spares: d.spares,
        lines: [...d.lines],
      })),
      profile: [...(o?.transit.profile ?? [])],
      period: SERVICE_PERIOD_NAMES[o?.transit.period ?? 1] ?? 'day',
      boardings: o?.economy.stats.boardings ?? 0,
      riding: o?.counts.riding ?? 0,
      waiting: o?.counts.waiting ?? 0,
    };
  },
  get tool() {
    return tools.tool;
  },
  setTool,
  click(px, py, shift = false) {
    useTool(px, py, shift);
  },
  screenOf(x, y) {
    const at = canvasPoint(x, y);
    const rect = (state.mode === 'city' ? canvas3d : canvas).getBoundingClientRect();
    return { x: rect.left + at.x, y: rect.top + at.y };
  },
  clickWorld(x, y, shift = false) {
    // Where it is on screen, so a panel opens beside it and a confirm points at it.
    const at = canvasPoint(x, y);
    const lot =
      tools.tool === 'select' && state.currentCity !== undefined
        ? lotAt(state.currentCity, x, y)
        : undefined;
    const track = trackAt(x, y);
    clickTool({ x, y, street: snap(x, y), track, trackStep: stepAt(track), lot }, shift, at);
  },
  key(key) {
    sendCommands(tools.key(key));
    showToolState();
  },
  command(...commands) {
    sendCommands(commands);
  },
  async advance(ticks) {
    await call('advanceTo', { tick: state.tick + ticks });
    await window.neonTransit.settle();
  },
  async settle() {
    // Replies come in order, so once this one is back every output before it has arrived.
    await call('hash', {});
    if (state.mode === 'map') {
      state.view?.render();
      state.dirty = false;
    }
    await nextFrame();
  },
  setView(next) {
    state.focus = next;
    state.view?.setFocus(next);
    state.dirty = true;
  },
  get agents() {
    return state.city3d?.agents?.stats ?? null;
  },
  get detailSettled() {
    return state.city3d?.built?.settled ?? false;
  },
  get buses() {
    const o = state.lastOutput;
    return Array.from({ length: o?.busCount ?? 0 }, (_, i) => ({
      x: o?.busX[i] ?? 0,
      y: o?.busY[i] ?? 0,
      z: o?.busZ[i] ?? 0,
      line: o?.busLine[i] ?? -1,
      depot: o?.busDepot[i] ?? -1,
      mode: o?.busMode[i] ?? 0,
      condition: o?.busCondition[i] ?? 1,
    }));
  },
  get people() {
    return state.lastOutput === undefined ? [] : peopleOf(state.lastOutput);
  },
  hash: async () => call('hash', {}),
  sceneMemory: () => state.city3d?.sceneMemory() ?? [],
};

/** Where a map point (metres) is on the canvas showing, CSS pixels. */
function canvasPoint(x: number, y: number): { x: number; y: number } {
  return state.mode === 'city' && state.city3d !== undefined && state.currentCity !== undefined
    ? state.city3d.toScreen(x, y, ground(state.currentCity, x, y))
    : (state.view?.worldToScreen(x, y) ?? {
        x: window.innerWidth / 2,
        y: window.innerHeight / 2,
      });
}

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'output':
      if (tools.tool === 'track' && message.transit.version !== state.lastOutput?.transit.version) {
        state.lastOutput = message;
        refreshTrackGhost();
      }
      state.lastOutput = message;
      state.tick = message.tick;
      state.moving = {
        walking: message.counts.walking,
        driving: message.counts.driving,
        stuck: message.counts.stuck,
      };
      state.view?.setSim(message);
      if (state.city3dFor === state.currentCity) {
        state.city3d?.setSim(message);
      }
      showAgents(message);
      state.selectedBefore = tools.selection;
      tools.setBuses(
        Array.from({ length: message.busCount }, (_, i) => ({
          id: message.busId[i] ?? -1,
          x: message.busX[i] ?? 0,
          y: message.busY[i] ?? 0,
          line: message.busLine[i] ?? -1,
        })),
        new Set(message.fleetId),
      );
      tools.setPeople(peopleOf(message));
      showTransit(message);
      clockText.textContent = formatClock(state.tick);
      periodText.textContent = SERVICE_PERIOD_NAMES[message.transit.period] ?? '--';
      peopleText.textContent = (
        state.moving.walking +
        state.moving.driving +
        state.moving.stuck
      ).toLocaleString('en');
      tipFor(
        peopleText,
        `On the move: ${String(state.moving.walking)} walking · ${String(state.moving.driving)} driving · ${String(state.moving.stuck)} stuck`,
      );
      state.dirty = true;
      return;
    case 'city':
      {
        const city = message.city === 'coming' ? state.comingCity : message.city;
        if (city === undefined) {
          throw new Error('A coming city landed that never came');
        }
        state.comingCity = undefined;
        replaceCity(city);
      }
      return;
    case 'coming':
      state.comingCity = message.city;
      runAside(warmEdit(message.city, message.shed));
      return;
    case 'result':
      waiting.get(message.id)?.resolve(message.value);
      waiting.delete(message.id);
      return;
    case 'failed':
      waiting.get(message.id)?.reject(new Error(message.message));
      waiting.delete(message.id);
      return;
  }
};

worker.onerror = (event) => {
  showError(`Simulation worker failed: ${event.message}`);
};

// --- The line, depot and bus panel ---

installTooltips();
/** A place lit from a person panel's row (home, work, where they're going), by lot. */

markTag.id = 'mark';
markTag.hidden = true;
document.body.append(markTag);

// --- Start-up from the URL ---

// --- Input ---

canvas.addEventListener('click', (event) => {
  clickAt(canvas, event);
});
canvas.addEventListener('pointermove', (event) => {
  hover(canvas, event);
});

// In 3D, left click is the tools'; a left press that moves is ignored, so a
// slip of the hand doesn't close a street.
canvas3d.addEventListener('pointerdown', (event) => {
  state.press = event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined;
});
canvas3d.addEventListener('pointerup', (event) => {
  if (
    event.button === 0 &&
    state.press !== undefined &&
    Math.hypot(event.clientX - state.press.x, event.clientY - state.press.y) <= CLICK_SLOP
  ) {
    clickAt(canvas3d, event);
  }
  state.press = undefined;
});
canvas3d.addEventListener('pointermove', (event) => {
  hover(canvas3d, event);
});

for (const button of modeButtons) {
  button.addEventListener('click', () => {
    setMode(button.dataset['mode'] as Mode).catch(reportError);
  });
}

window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.target instanceof HTMLInputElement) {
    return;
  }
  if (event.code === 'KeyV' && !event.repeat) {
    setMode(state.mode === 'map' ? 'city' : 'map').catch(reportError);
    return;
  }
  if (event.key === '`') {
    toggleDebug();
    return;
  }
  const tool = TOOL_KEYS[event.key];
  if (tool !== undefined) {
    setTool(tool);
    return;
  }
  // Esc: a tool's own step back first, then the build menu, then following, then the panel opened last.
  // Backspace: the line tool's last stop, else every panel.
  const toolBusy =
    tools.tool !== 'select' ||
    tools.inserting !== undefined ||
    tools.pickingFor !== undefined ||
    tools.trackStart !== undefined;
  if (event.key === 'Escape' && !toolBusy && state.buildMenu !== undefined) {
    state.buildMenu = undefined;
    showToolState();
    return;
  }
  if (event.key === 'Escape' && !toolBusy && state.following !== undefined) {
    stopFollowing();
    showToolState();
    return;
  }
  const newest = desk.newest;
  if (event.key === 'Escape' && !toolBusy && newest !== undefined) {
    desk.close(newest);
    showToolState();
    return;
  }
  if (event.key === 'Backspace' && !toolBusy && newest !== undefined) {
    event.preventDefault();
    desk.closeAll();
    showToolState();
    return;
  }
  const commands = tools.key(event.key);
  if (event.key === 'Backspace' || event.key === 'Enter') {
    event.preventDefault();
  }
  sendCommands(commands);
  showToolState();
  refreshTrackGhost();
});

for (const button of menuButtons) {
  button.addEventListener('click', () => {
    const menu = button.dataset['menu'] as VehicleMode;
    // The other menu, or this one again to put it away; either way, nothing in hand.
    state.buildMenu = state.buildMenu === menu ? undefined : menu;
    tools.setVehicle(menu);
    setTool('select');
  });
}
for (const button of toolButtons) {
  button.addEventListener('click', () => {
    const menu = button.closest<HTMLElement>('.build-menu')?.dataset['menu'] as VehicleMode;
    tools.setVehicle(menu);
    setTool(button.dataset['tool'] as ToolName);
  });
}

export function currentProfile(): Periods {
  return state.lastOutput?.transit.profile ?? [1, 1, 1, 1];
}

serviceButton.addEventListener('click', () => {
  state.profileOpen = !state.profileOpen;
  profilePanel.hidden = !state.profileOpen;
  serviceButton.classList.toggle('active', state.profileOpen);
  showProfile();
});
for (const row of profilePanel.querySelectorAll<HTMLElement>('[data-period]')) {
  const period = Number(row.dataset['period']);
  for (const [cls, steps] of [
    ['.down', -1],
    ['.up', 1],
  ] as const) {
    row.querySelector(cls)?.addEventListener('click', () => {
      sendCommands([stepProfile(currentProfile(), period, steps)]);
    });
  }
}

for (const button of overlayButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset['overlay'] ?? '';
    if (isOverlay(value)) {
      setOverlay(state.overlay === value ? undefined : value);
    }
  });
}

for (const button of speedButtons) {
  button.addEventListener('click', () => {
    setSpeed(Number(button.dataset['speed']));
  });
}

saveButton.addEventListener('click', () => {
  void call('save', {}).then((text) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = `neon-transit-tick-${String(state.tick)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }, reportError);
});

loadButton.addEventListener('click', () => {
  loadFile.click();
});

loadFile.addEventListener('change', () => {
  const file = loadFile.files?.[0];
  loadFile.value = '';
  if (file === undefined) {
    return;
  }
  void file
    .text()
    .then(load)
    .then(() => {
      errorBox.hidden = true;
      delete document.documentElement.dataset['error'];
      setSpeed(state.speed);
    }, reportError);
});

export function reportError(error: unknown): void {
  showError(error instanceof Error ? error.message : String(error));
}

window.addEventListener('resize', resize);
requestAnimationFrame(frame);
start().catch(reportError);
