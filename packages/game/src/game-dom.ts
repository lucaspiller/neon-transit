import './style.css';
import { DebugPanel } from './city/debug-panel.ts';

export function element<T extends Element>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Expected ${type.name} at ${selector}`);
  }
  return found;
}

export const canvas = element('#map', HTMLCanvasElement);

export const canvas3d = element('#city', HTMLCanvasElement);

export const cursorText = element('#cursor', HTMLDivElement);

/** With junction numbers on (debug panel), the street and junction under the mouse, next to it. */
export const cursorTag = document.createElement('div');

export const hud = element('#hud', HTMLDivElement);

export const clockText = element('#clock', HTMLDivElement);

export const peopleText = element('#people', HTMLDivElement);

export const overlayButtons = [...document.querySelectorAll<HTMLButtonElement>('#overlays button')];

export const errorBox = element('#error', HTMLDivElement);

export const saveButton = element('#save', HTMLButtonElement);

export const debugButton = element('#debug', HTMLButtonElement);

export const debugPanel = new DebugPanel(element('#debug-panel', HTMLDivElement));

export function toggleDebug(): void {
  debugPanel.shown = !debugPanel.shown;
  debugButton.classList.toggle('active', debugPanel.shown);
}

export const loadButton = element('#load', HTMLButtonElement);

export const loadFile = element('#load-file', HTMLInputElement);

export const speedButtons = [...document.querySelectorAll<HTMLButtonElement>('#speeds button')];

export const modeButtons = [...document.querySelectorAll<HTMLButtonElement>('#modes button')];

export const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('#tools button')];

export const trackModeRow = element('#track-modes', HTMLDivElement);

export const trackModeButtons = [...trackModeRow.querySelectorAll<HTMLButtonElement>('button')];

export const vehicleRow = element('#vehicles', HTMLDivElement);

export const vehicleButtons = [...vehicleRow.querySelectorAll<HTMLButtonElement>('button')];

export const moneyText = element('#money', HTMLDivElement);

export const hintText = element('#hint', HTMLDivElement);

export const noticeBox = element('#notices', HTMLDivElement);
