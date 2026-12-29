import { CAR_DETAILS } from '@neon-transit/assets';
import type { CityView } from './view.ts';

/** How often the numbers change, milliseconds: often enough to follow, slow enough to read. */
const REFRESH_MS = 250;

/** A switch on the panel: its label, and how to read and set it on the view. */
interface Toggle {
  readonly label: string;
  readonly key?: string;
  get(view: CityView): boolean;
  set(view: CityView, on: boolean): void;
}

const TOGGLES: readonly Toggle[] = [
  {
    label: 'Day',
    get: (view) => view.day,
    set: (view, on) => {
      view.setDay(on);
    },
  },
  {
    label: 'See-through buildings',
    get: (view) => view.seeThrough,
    set: (view, on) => {
      view.setSeeThrough(on);
    },
  },
  {
    label: 'Car detail colours',
    key: 'Shift+L',
    get: (view) => view.detailTint,
    set: (view, on) => {
      view.setDetailTint(on);
    },
  },
];

/** Debug: green high, cyan standard, yellow low, magenta lowest (as DETAIL_TINT in agents.ts). */
const DETAIL_COLORS = ['#1aff1a', '#1accff', '#ffe61a', '#ff1ae6'];

/**
 * The 3D city's debug panel: switches for how it's drawn, and what each
 * frame costs (frame time, draw calls, triangles, cars per detail level).
 */
export class DebugPanel {
  private readonly root: HTMLElement;
  private readonly boxes: HTMLInputElement[] = [];
  private readonly stats: HTMLElement;
  private view: CityView | undefined;
  private shownAt = 0;
  private frames = 0;
  private frameMs = 0;
  private lastFrame = 0;

  constructor(root: HTMLElement) {
    this.root = root;
    root.replaceChildren();
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = 'Debug';
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = '` shows and hides this';
    root.append(title);
    for (const toggle of TOGGLES) {
      const label = document.createElement('label');
      label.className = 'row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => {
        if (this.view !== undefined) {
          toggle.set(this.view, box.checked);
        }
        // Keys go to the game again, not the box (it ignores keys while an input has focus).
        box.blur();
      });
      const text = document.createElement('span');
      text.textContent = toggle.label;
      label.append(box, text);
      if (toggle.key !== undefined) {
        const key = document.createElement('span');
        key.className = 'hint';
        key.textContent = toggle.key;
        label.append(key);
      }
      this.boxes.push(box);
      root.append(label);
    }
    this.stats = document.createElement('div');
    this.stats.className = 'stats';
    root.append(this.stats, hint);
  }

  get shown(): boolean {
    return this.root.hidden === false;
  }

  set shown(on: boolean) {
    this.root.hidden = !on;
    this.shownAt = 0;
  }

  /** Call after each frame the view draws; refreshes the panel a few times a second. */
  update(view: CityView | undefined, now: number): void {
    this.view = view;
    // A gap over a second is time away in map mode, not a slow frame.
    if (this.lastFrame > 0 && now - this.lastFrame < 1000) {
      this.frameMs += now - this.lastFrame;
      this.frames++;
    }
    this.lastFrame = now;
    if (!this.shown || view === undefined || now - this.shownAt < REFRESH_MS) {
      return;
    }
    this.shownAt = now;
    TOGGLES.forEach((toggle, i) => {
      const box = this.boxes[i];
      if (box !== undefined) {
        box.checked = toggle.get(view);
      }
    });
    const ms = this.frames === 0 ? 0 : this.frameMs / this.frames;
    this.frames = 0;
    this.frameMs = 0;
    const drawn = view.drawn;
    const agents = view.agents?.stats;
    const n = (x: number): string => Math.round(x).toLocaleString('en');
    const rows: [string, string][] = [
      ['frame', ms === 0 ? '--' : `${ms.toFixed(1)} ms · ${n(1000 / ms)} fps`],
      ['in scene', `${n(view.sceneTriangles())} tris`],
      ['drawn', `${n(drawn.triangles)} tris · ${n(drawn.drawCalls)} draws`],
      ['car lights', `${n(drawn.lightTriangles)} tris · ${n(drawn.lightDrawCalls)} draws`],
      ['cars', agents === undefined ? '--' : n(agents.cars)],
      ['walkers', agents === undefined ? '--' : n(agents.walkers)],
    ];
    this.stats.replaceChildren(
      ...rows.map(([label, value]) => line(label, value)),
      ...CAR_DETAILS.map((detail, i) =>
        line(`  ${detail}`, n(agents?.carsByDetail[i] ?? 0), DETAIL_COLORS[i]),
      ),
    );
  }
}

function line(label: string, value: string, color?: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'row';
  const name = document.createElement('span');
  name.className = 'label';
  name.textContent = label;
  if (color !== undefined) {
    name.style.color = color;
  }
  const text = document.createElement('span');
  text.textContent = value;
  row.append(name, text);
  return row;
}
