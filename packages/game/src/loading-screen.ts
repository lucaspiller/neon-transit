import './loading-screen.css';

/**
 * The load-in screen: a neon night skyline with a train of light on an elevated
 * track, the logo, a line of flavour text and a progress bar. It sits over the
 * page from the first paint until start-up is done (data-ready), then fades; if
 * start-up fails (data-error) it goes at once so the error box can be read.
 *
 * Everything that moves is a CSS transform or opacity animation, so it keeps
 * going while the main thread is busy building the 3D scene. Skipped with
 * ?hud=0 (screenshots and tests).
 */

export type LoadStage = 'generate' | 'advance' | 'scene';

interface StageInfo {
  /** Where the bar starts, and the most it creeps to before the stage ends (0..1). */
  from: number;
  to: number;
  /** How long the creep takes, in seconds: a guess at the stage's length. */
  seconds: number;
  lines: readonly string[];
}

const STAGES: Record<LoadStage, StageInfo> = {
  generate: {
    from: 0.04,
    to: 0.5,
    seconds: 7,
    lines: [
      'Surveying streets…',
      'Zoning districts…',
      'Drawing the blocks…',
      'Waking the commuters…',
      'Handing out house keys…',
    ],
  },
  advance: {
    from: 0.52,
    to: 0.64,
    seconds: 2,
    lines: ['Setting the clocks…', 'Laying track…'],
  },
  scene: {
    from: 0.66,
    to: 0.96,
    seconds: 6,
    lines: [
      'Raising towers…',
      'Lighting the signs…',
      'Warming up the neon…',
      'Polishing the rain…',
    ],
  },
};

const SVG = 'http://www.w3.org/2000/svg';
const LINE_MS = 1700;
const FADE_MS = 700;

/** A small seeded generator: the skyline is the same on every load. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, String(value));
  }
  parent?.append(node);
  return node;
}

const LOGO = `
<svg class="ld-mark" viewBox="0 0 44 28" aria-hidden="true">
  <path d="M10 0h9L9 28H0zM25 0h9L24 28h-9zM38 0h6L34 28h-6z" fill="currentColor"/>
</svg>`;

/** The skyline: three layers of towers, lit windows, signs, and a track with a train. */
function skyline(): SVGSVGElement {
  const rand = rng(2077);
  const width = 1600;
  const height = 460;
  const svg = el('svg', {
    class: 'ld-skyline',
    viewBox: `0 0 ${String(width)} ${String(height)}`,
    preserveAspectRatio: 'xMidYMax slice',
    'aria-hidden': 'true',
  });
  const defs = el('defs', {}, svg);
  const fog = el('linearGradient', { id: 'ld-fog', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
  el('stop', { offset: 0, 'stop-color': '#ff2bd6', 'stop-opacity': 0 }, fog);
  el('stop', { offset: 1, 'stop-color': '#ff2bd6', 'stop-opacity': 0.22 }, fog);
  const beam = el('linearGradient', { id: 'ld-train', x1: 0, y1: 0, x2: 1, y2: 0 }, defs);
  el('stop', { offset: 0, 'stop-color': '#19e6ff', 'stop-opacity': 0 }, beam);
  el('stop', { offset: 0.55, 'stop-color': '#19e6ff', 'stop-opacity': 0.55 }, beam);
  el('stop', { offset: 1, 'stop-color': '#e9ffff', 'stop-opacity': 1 }, beam);

  el('rect', { x: 0, y: 250, width, height: 210, fill: 'url(#ld-fog)' }, svg);

  // Far layer: silhouettes only, with a few red aircraft lights.
  const far = el('g', { class: 'ld-far' }, svg);
  for (let x = -20; x < width;) {
    const w = 30 + rand() * 50;
    const h = 120 + rand() * 170;
    el('rect', { x, y: height - h, width: w, height: h }, far);
    if (rand() < 0.18) {
      el(
        'circle',
        {
          class: 'ld-beacon',
          cx: x + w / 2,
          cy: height - h - 3,
          r: 1.6,
          style: `animation-delay:${(rand() * 3).toFixed(2)}s`,
        },
        far,
      );
    }
    x += w + rand() * 6;
  }

  const windows = (
    layer: Element,
    x: number,
    top: number,
    w: number,
    cell: number,
    chance: number,
    flicker: number,
  ): void => {
    const still = { warm: '', cyan: '', pink: '' };
    for (let wy = top + 8; wy + cell < height - 2; wy += cell * 1.7) {
      for (let wx = x + 6; wx + cell < x + w - 4; wx += cell * 1.8) {
        if (rand() > chance) {
          continue;
        }
        const pick = rand();
        const kind =
          pick < 0.68 ? ('warm' as const) : pick < 0.88 ? ('cyan' as const) : ('pink' as const);
        if (rand() < flicker) {
          el(
            'rect',
            {
              class: `ld-win ld-${kind}`,
              x: wx,
              y: wy,
              width: cell,
              height: cell * 1.1,
              style: `animation-duration:${(2 + rand() * 5).toFixed(2)}s;animation-delay:${(-rand() * 6).toFixed(2)}s`,
            },
            layer,
          );
        } else {
          still[kind] +=
            `M${wx.toFixed(1)} ${wy.toFixed(1)}h${String(cell)}v${(cell * 1.1).toFixed(1)}h-${String(cell)}z`;
        }
      }
    }
    for (const [kind, d] of Object.entries(still)) {
      if (d !== '') {
        el('path', { class: `ld-lit ld-${kind}`, d }, layer);
      }
    }
  };

  const mid = el('g', { class: 'ld-mid' }, svg);
  for (let x = -30; x < width;) {
    const w = 46 + rand() * 70;
    const h = 90 + rand() * 190;
    const top = height - h;
    el('rect', { x, y: top, width: w, height: h }, mid);
    el('rect', { class: 'ld-edge', x, y: top, width: w, height: 1.5 }, mid);
    windows(mid, x, top, w, 3.2, 0.34, 0.1);
    x += w + rand() * 10;
  }

  // Neon signs: vertical bars on the mid towers that pulse.
  const signs = el('g', { class: 'ld-signs' }, svg);
  for (let i = 0; i < 9; i++) {
    const colour = ['#ff2bd6', '#19e6ff', '#ff4a6a'][i % 3] ?? '#19e6ff';
    el(
      'rect',
      {
        x: 90 + i * 175 + rand() * 60,
        y: 200 + rand() * 90,
        width: 5,
        height: 28 + rand() * 40,
        fill: colour,
        style: `animation-delay:${(-rand() * 4).toFixed(2)}s;animation-duration:${(2.5 + rand() * 3).toFixed(2)}s`,
      },
      signs,
    );
  }

  // Near layer: dark foreground towers.
  const near = el('g', { class: 'ld-near' }, svg);
  for (let x = -40; x < width;) {
    const w = 70 + rand() * 110;
    const h = 40 + rand() * 120;
    const top = height - h;
    el('rect', { x, y: top, width: w, height: h }, near);
    el('rect', { class: 'ld-edge ld-edge-near', x, y: top, width: w, height: 1.5 }, near);
    windows(near, x, top, w, 4, 0.26, 0.12);
    x += w + rand() * 24;
  }
  // The elevated track and its train.
  const trackY = 322;
  const track = el('g', { class: 'ld-track' }, svg);
  for (let x = 20; x < width; x += 110) {
    el('rect', { class: 'ld-pier', x, y: trackY + 8, width: 9, height: height - trackY }, track);
  }
  el('rect', { class: 'ld-deck', x: 0, y: trackY, width, height: 8 }, track);
  el('rect', { class: 'ld-rail', x: 0, y: trackY - 1.5, width, height: 1.5 }, track);
  const train = el('g', { class: 'ld-trainrun' }, svg);
  el(
    'rect',
    {
      x: -330,
      y: trackY - 17,
      width: 330,
      height: 15,
      fill: 'url(#ld-train)',
      opacity: 0.35,
      rx: 4,
    },
    train,
  );
  for (let car = 0; car < 4; car++) {
    const x = -300 + car * 76;
    el('rect', { class: 'ld-car', x, y: trackY - 15, width: 72, height: 13, rx: 4 }, train);
    for (let w = 0; w < 7; w++) {
      el(
        'rect',
        { class: 'ld-carwin', x: x + 6 + w * 9.5, y: trackY - 12, width: 6, height: 4 },
        train,
      );
    }
    el('rect', { class: 'ld-stripe', x: x + 3, y: trackY - 5, width: 66, height: 1.6 }, train);
  }
  el('rect', { class: 'ld-headlight', x: -10, y: trackY - 10, width: 16, height: 4, rx: 2 }, train);
  el('ellipse', { class: 'ld-glow', cx: 40, cy: trackY - 8, rx: 80, ry: 18 }, train);

  return svg;
}

function part(root: HTMLElement, selector: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(selector);
  if (found === null) {
    throw new Error(`loading screen: ${selector} missing`);
  }
  return found;
}

class Loader {
  private readonly root: HTMLElement;
  private readonly fill: HTMLElement;
  private readonly status: HTMLElement;
  private stage: LoadStage | undefined;
  private lineIndex = 0;
  private timer: number | undefined;
  private finished = false;

  constructor(root: HTMLElement) {
    this.root = root;
    root.classList.add('ld-root');
    root.innerHTML = `
      <div class="ld-sky"></div>
      <div class="ld-content">
        <div class="ld-logo">${LOGO}<span class="ld-word">NEON<span> TRANSIT</span></span></div>
        <div class="ld-status" role="status"></div>
        <div class="ld-bar" role="progressbar" aria-label="Loading the city"><div class="ld-fill"></div></div>
      </div>
      <div class="ld-vignette"></div>`;
    root.querySelector('.ld-sky')?.append(skyline());
    this.fill = part(root, '.ld-fill');
    this.status = part(root, '.ld-status');
    this.enter('generate');
  }

  enter(next: LoadStage): void {
    if (this.finished || this.stage === next) {
      return;
    }
    this.stage = next;
    const info = STAGES[next];
    this.lineIndex = 0;
    this.say(info.lines[0] ?? '');
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => {
      this.lineIndex = (this.lineIndex + 1) % info.lines.length;
      this.say(info.lines[this.lineIndex] ?? '');
    }, LINE_MS);
    // The bar eases towards the stage's ceiling; the next stage carries on from there.
    this.fill.style.transition = `transform ${String(info.seconds)}s cubic-bezier(0.1, 0.6, 0.3, 1)`;
    this.fill.style.transform = `scaleX(${String(info.to)})`;
    if (this.fill.getBoundingClientRect().width === 0) {
      this.fill.style.transform = `scaleX(${String(info.from)})`;
    }
  }

  /** Replaces the stage's lines with `text` and puts the bar `fraction` (0..1) of the way through the stage. */
  progress(text: string, fraction: number): void {
    if (this.finished || this.stage === undefined) {
      return;
    }
    const info = STAGES[this.stage];
    window.clearInterval(this.timer);
    if (this.status.textContent !== text) {
      this.status.textContent = text;
    }
    this.fill.style.transition = 'transform 0.2s linear';
    this.fill.style.transform = `scaleX(${String(info.from + (info.to - info.from) * Math.min(1, Math.max(0, fraction)))})`;
  }

  private say(text: string): void {
    this.status.textContent = text;
    this.status.classList.remove('ld-swap');
    this.status.getBoundingClientRect(); // restarts the animation
    this.status.classList.add('ld-swap');
  }

  /** Start-up is done: fill the bar, then fade. */
  finish(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    window.clearInterval(this.timer);
    this.say('Ready');
    this.fill.style.transition = 'transform 0.25s ease-out';
    this.fill.style.transform = 'scaleX(1)';
    window.setTimeout(() => {
      this.root.classList.add('ld-done');
      window.setTimeout(() => {
        this.remove();
      }, FADE_MS + 100);
    }, 280);
  }

  /** Start-up failed: get out of the way of the error box. */
  fail(): void {
    this.finished = true;
    window.clearInterval(this.timer);
    this.remove();
  }

  private remove(): void {
    this.root.remove();
  }
}

let loader: Loader | undefined;

function init(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.getElementById('loading');
  if (root === null) {
    return;
  }
  if (new URLSearchParams(window.location.search).get('hud') === '0') {
    root.remove();
    return;
  }
  loader = new Loader(root);
  const html = document.documentElement;
  // The page contract is data-ready / data-error; watching it keeps the game's
  // own code free of the loader.
  const watch = new MutationObserver(() => {
    if (html.dataset['error'] !== undefined) {
      loader?.fail();
    } else if (html.dataset['ready'] === 'true') {
      loader?.finish();
    }
    if (
      loader === undefined ||
      html.dataset['error'] !== undefined ||
      html.dataset['ready'] === 'true'
    ) {
      watch.disconnect();
    }
  });
  watch.observe(html, { attributes: true, attributeFilter: ['data-error', 'data-ready'] });
}

init();

/** Start-up reached `stage`: the line and the bar follow. A no-op without the loader. */
export function loadStage(stage: LoadStage): void {
  loader?.enter(stage);
}

/** A long stage knows how far along it is: `text` on the line and the bar `fraction` of the way. A no-op without the loader. */
export function loadProgress(text: string, fraction: number): void {
  loader?.progress(text, fraction);
}
