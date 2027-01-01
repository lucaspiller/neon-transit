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

// setMode lights the button on a switch; the view the page opens in (city unless ?mode=map) is lit here.
const startMode = new URLSearchParams(window.location.search).get('mode') ?? 'city';
for (const button of modeButtons) {
  button.classList.toggle('active', button.dataset['mode'] === startMode);
}

/** The dock's top level: Bus and Tram, each opening its build menu. */
export const menuButtons = [...document.querySelectorAll<HTMLButtonElement>('#tools button')];

/** The build menus over the dock, one per vehicle (data-menu). */
export const buildMenus = [...document.querySelectorAll<HTMLDivElement>('.build-menu')];

/** The tools in the build menus: data-tool, and data-track-mode for the track ones. */
export const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('.build-menu button')];

export const moneyText = element('#money', HTMLDivElement);

export const hintText = element('#hint', HTMLDivElement);

export const noticeBox = element('#notices', HTMLDivElement);

/** Sets a tooltip (tooltip.ts) on the stat chip around a value, so the number can stay short. */
export function tipFor(value: HTMLElement, text: string): void {
  const chip = value.closest('.stat');
  if (chip instanceof HTMLElement) {
    chip.dataset['tip'] = text;
  }
}

/** The top-right menu: Service, Save, Load, Debug, Map/City and the dev pages. */
const menuButton = element('#menu-button', HTMLButtonElement);
const menu = element('#menu', HTMLDivElement);

let menuShown = false;

function showMenu(shown: boolean): void {
  menuShown = shown;
  menu.hidden = !shown;
  menuButton.classList.toggle('active', shown);
  menuButton.setAttribute('aria-expanded', String(shown));
}

menuButton.addEventListener('click', () => {
  showMenu(!menuShown);
});
// A choice in the menu is made: it gets out of the way. Anything else clicked closes it too.
menu.addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('button, a') !== null) {
    showMenu(false);
  }
});
document.addEventListener('pointerdown', (event) => {
  if (
    menuShown &&
    event.target instanceof Node &&
    !menu.contains(event.target) &&
    !menuButton.contains(event.target)
  ) {
    showMenu(false);
  }
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menuShown) {
    showMenu(false);
  }
});

/**
 * The page is a game, not a form: no browser focus, Tab order, text
 * selection or context menu outside the fields you type in. A clicked button
 * would otherwise keep focus, and then Space clicks it again and Tab walks
 * the HUD instead of the keys reaching the game.
 */
function typesText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}
document.addEventListener('focusin', (event) => {
  if (!typesText(event.target) && event.target instanceof HTMLElement) {
    event.target.blur();
  }
});
window.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Tab' && !typesText(event.target)) {
      event.preventDefault();
    }
  },
  { capture: true },
);
document.addEventListener('contextmenu', (event) => {
  if (!typesText(event.target)) {
    event.preventDefault();
  }
});

/** The hint and cursor lines show "--" until they have something to say; the page hides them then. */
for (const line of [cursorText, hintText]) {
  const fit = (): void => {
    line.dataset['empty'] = String(line.textContent === '--');
  };
  new MutationObserver(fit).observe(line, { childList: true, characterData: true, subtree: true });
  fit();
}
