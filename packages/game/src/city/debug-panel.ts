import { VEHICLE_DETAILS } from '@neon-transit/assets';
import type { CityView } from './view.ts';
import { ANTIALIAS, ANTIALIAS_LABELS } from './antialias.ts';
import { bloomScale, setBloomScale } from './day-grade.ts';
import type { Toggle } from './perf-switches.ts';
import { PERF_CHOICES, PERF_TOGGLES } from './perf-switches.ts';

/** How often the numbers change, milliseconds: often enough to follow, slow enough to read. */
const REFRESH_MS = 250;

const TOGGLES: readonly Toggle[] = [
  {
    label: 'See-through buildings',
    get: (view) => view.seeThrough,
    set: (view, on) => {
      view.setSeeThrough(on);
    },
  },
  {
    // The Asset Bureau's finishes (clearcoat, chrome, mirrored glass) on ultra, high and standard
    // cars, and on metal and glass of building tiles at full detail; off, the plain city look.
    label: 'Showroom materials',
    get: (view) => view.showroom,
    set: (view, on) => {
      view.setShowroom(on);
    },
  },
  {
    label: 'Bloom',
    get: (view) => view.bloom,
    set: (view, on) => {
      view.setBloom(on);
    },
  },
  {
    // Bloom from a quarter-size image instead of a half: cheaper, and a little softer.
    label: 'Quarter-res bloom',
    get: () => bloomScale() < 0.5,
    set: (_view, on) => {
      setBloomScale(on ? 0.25 : 0.5);
    },
  },
  {
    // Lamps, signs and car lights mirrored in the wet road at night; off, the roads stay matt.
    label: 'Road reflections',
    get: (view) => view.reflections,
    set: (view, on) => {
      view.setReflections(on);
    },
  },
  {
    label: 'Fog',
    get: (view) => view.fog,
    set: (view, on) => {
      view.setFog(on);
    },
  },
  {
    // J for junctions (sim nodes), S for streets (yarn probe --edges takes these).
    label: 'Junction numbers',
    get: (view) => view.junctionNumbers,
    set: (view, on) => {
      view.setJunctionNumbers(on);
    },
  },
  {
    // Everything drawn at a detail level, coloured by it: green nearest, then cyan, yellow, magenta.
    label: 'LOD colours',
    get: (view) => view.detailTint,
    set: (view, on) => {
      view.setDetailTint(on);
    },
  },
  ...PERF_TOGGLES,
];

/** Render scales offered: the screen's full resolution, then smaller and scaled up. */
const SCALES = [1, 0.75, 0.5];

/** Debug: red ultra, green high, cyan standard, yellow low, magenta lowest (as DETAIL_TINT in agents.ts). */
const DETAIL_COLORS = ['#ff331a', '#1aff1a', '#1accff', '#ffe61a', '#ff1ae6'];

/**
 * The 3D city's debug panel: switches for how it's drawn, and what each
 * frame costs (frame time, draw calls, triangles, cars per detail level).
 */
export class DebugPanel {
  private readonly root: HTMLElement;
  private readonly boxes: HTMLInputElement[] = [];
  private readonly stats: HTMLElement;
  private readonly scaleButtons: HTMLButtonElement[] = [];
  private readonly antialiasButtons: HTMLButtonElement[] = [];
  private readonly choiceButtons: HTMLButtonElement[][] = [];
  /** 0 night to 1 day, dusk and dawn between: for judging the transition, not tied to the clock. */
  private readonly daylight: HTMLInputElement;
  private readonly daylightValue: HTMLElement;
  /** The day-night cycle sets the daylight; unchecked, the slider does. */
  private readonly autoDaylight: HTMLInputElement;
  private view: CityView | undefined;
  /** Draw at most 60 frames a second (the game loop reads this); on unless switched off here. */
  limitFps = true;
  private shownAt = 0;
  private frames = 0;
  private frameMs = 0;
  private lastFrame = 0;

  /** The page's own switch (city.html's traffic pause), shown under the view's. */
  private readonly extra: { label: string; get(): boolean; set(on: boolean): void } | undefined;
  private readonly extraBox: HTMLInputElement | undefined;

  constructor(
    root: HTMLElement,
    extra?: { label: string; get(): boolean; set(on: boolean): void },
  ) {
    this.root = root;
    this.extra = extra;
    root.replaceChildren();
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = 'Debug';
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = '` shows and hides this';
    root.append(title);
    const auto = document.createElement('label');
    auto.className = 'row';
    this.autoDaylight = document.createElement('input');
    this.autoDaylight.type = 'checkbox';
    this.autoDaylight.checked = true;
    this.autoDaylight.addEventListener('change', () => {
      if (this.view !== undefined) {
        this.view.autoDaylight = this.autoDaylight.checked;
      }
      this.daylight.disabled = this.autoDaylight.checked;
      this.autoDaylight.blur();
    });
    const autoText = document.createElement('span');
    autoText.textContent = 'Automatic day – night';
    auto.append(this.autoDaylight, autoText);
    root.append(auto);
    const daylight = document.createElement('label');
    daylight.className = 'row';
    const daylightText = document.createElement('span');
    daylightText.textContent = 'Night – day';
    this.daylight = document.createElement('input');
    this.daylight.type = 'range';
    this.daylight.min = '0';
    this.daylight.max = '1';
    this.daylight.step = '0.01';
    // It shows the cycle's daylight while that runs, and moves it only once that's switched off.
    this.daylight.disabled = true;
    this.daylightValue = document.createElement('span');
    this.daylight.addEventListener('input', () => {
      this.view?.setDaylight(Number(this.daylight.value));
      this.daylightValue.textContent = Number(this.daylight.value).toFixed(2);
    });
    this.daylight.addEventListener('change', () => {
      this.daylight.blur();
    });
    daylight.append(daylightText, this.daylight, this.daylightValue);
    root.append(daylight);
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
      this.boxes.push(box);
      root.append(label);
    }
    if (extra !== undefined) {
      const label = document.createElement('label');
      label.className = 'row';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.addEventListener('change', () => {
        extra.set(box.checked);
        box.blur();
      });
      const text = document.createElement('span');
      text.textContent = extra.label;
      label.append(box, text);
      this.extraBox = box;
      root.append(label);
    }
    const limit = document.createElement('label');
    limit.className = 'row';
    const limitBox = document.createElement('input');
    limitBox.type = 'checkbox';
    limitBox.checked = this.limitFps;
    limitBox.addEventListener('change', () => {
      this.limitFps = limitBox.checked;
      limitBox.blur();
    });
    const limitText = document.createElement('span');
    limitText.textContent = 'Limit to 60 fps';
    limit.append(limitBox, limitText);
    root.append(limit);
    const scales = document.createElement('div');
    scales.className = 'row';
    const scaleLabel = document.createElement('span');
    scaleLabel.textContent = 'Resolution';
    scales.append(scaleLabel);
    for (const scale of SCALES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${String(scale * 100)}%`;
      button.addEventListener('click', () => {
        this.view?.setRenderScale(scale);
        button.blur();
      });
      this.scaleButtons.push(button);
      scales.append(button);
    }
    root.append(scales);
    const antialias = document.createElement('div');
    antialias.className = 'row';
    const antialiasLabel = document.createElement('span');
    antialiasLabel.textContent = 'Antialias';
    antialias.append(antialiasLabel);
    for (const mode of ANTIALIAS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = ANTIALIAS_LABELS[mode];
      button.addEventListener('click', () => {
        this.view?.setAntialias(mode);
        button.blur();
      });
      this.antialiasButtons.push(button);
      antialias.append(button);
    }
    root.append(antialias);
    for (const choice of PERF_CHOICES) {
      const row = document.createElement('div');
      row.className = 'row';
      const name = document.createElement('span');
      name.textContent = choice.label;
      row.append(name);
      const buttons = choice.options.map((text, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.addEventListener('click', () => {
          if (this.view !== undefined) {
            choice.set(this.view, i);
          }
          button.blur();
        });
        row.append(button);
        return button;
      });
      this.choiceButtons.push(buttons);
      root.append(row);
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
  update(
    view: CityView | undefined,
    now: number,
    /** The page's own rows (time per frame in its loop), read only when the panel refreshes. */
    more?: () => readonly [string, string][],
  ): void {
    this.view = view;
    if (view !== undefined) {
      view.timeGpu = this.shown;
    }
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
    this.autoDaylight.checked = view.autoDaylight;
    this.daylight.disabled = view.autoDaylight;
    if (document.activeElement !== this.daylight) {
      this.daylight.value = String(view.daylightAmount);
      this.daylightValue.textContent = view.daylightAmount.toFixed(2);
    }
    if (this.extraBox !== undefined && this.extra !== undefined) {
      this.extraBox.checked = this.extra.get();
    }
    SCALES.forEach((scale, i) => {
      this.scaleButtons[i]?.classList.toggle('active', view.renderScale === scale);
    });
    ANTIALIAS.forEach((mode, i) => {
      this.antialiasButtons[i]?.classList.toggle('active', view.antialias === mode);
    });
    PERF_CHOICES.forEach((choice, i) => {
      this.choiceButtons[i]?.forEach((button, j) => {
        button.classList.toggle('active', choice.get() === j);
      });
    });
    const ms = this.frames === 0 ? 0 : this.frameMs / this.frames;
    this.frames = 0;
    this.frameMs = 0;
    const gpu = view.takeGpuMs();
    const drawn = view.drawn;
    const agents = view.agents?.stats;
    const n = (x: number): string => Math.round(x).toLocaleString('en');
    const rows: [string, string][] = [
      ['frame', ms === 0 ? '--' : `${ms.toFixed(1)} ms · ${n(1000 / ms)} fps`],
      ['gpu', gpu === undefined ? '--' : `${gpu.toFixed(1)} ms`],
      ...(more?.() ?? []),
      ['pixels', `${String(view.drawingSize.width)} × ${String(view.drawingSize.height)}`],
      ['in scene', `${n(view.sceneTriangles())} tris`],
      ['drawn', `${n(drawn.triangles)} tris · ${n(drawn.drawCalls)} draws`],
      ['car lights', `${n(drawn.lightTriangles)} tris · ${n(drawn.lightDrawCalls)} draws`],
      ['cars', agents === undefined ? '--' : n(agents.cars)],
      ['walkers', agents === undefined ? '--' : n(agents.walkers)],
    ];
    this.stats.replaceChildren(
      ...rows.map(([label, value]) => line(label, value)),
      ...VEHICLE_DETAILS.map((detail, i) =>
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
