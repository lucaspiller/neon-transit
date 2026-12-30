/**
 * The movement viewer: short clips of vehicles pulling in and out (cars at
 * the kerb and in driveways, buses and trams at their depots and stops) and
 * of people on foot (doors, pavements, crossings, stops, getting on and off),
 * each played in the real game, close up, on a loop. The clips come from
 * `yarn motion-clips`, which writes saves/motion.json, saves/motion-foot.json and
 * saves/motion-clips.json; the dev server runs it when they are missing or
 * were made with other sim code.
 */

interface Clip {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  /** What to look for, and anything still to confirm. */
  readonly note?: string;
  /** Tick the clip starts at, and how long it runs, seconds at 1x. */
  readonly tick: number;
  readonly seconds: number;
  readonly x: number;
  readonly y: number;
  readonly span: number;
  readonly subject: string;
  /** The save it plays in, when not the clips file's own. */
  readonly save?: string;
}

interface Clips {
  readonly save: string;
  /** Fingerprint of the sim code the clips were found with (see /sim-fingerprint). */
  readonly sim?: string;
  readonly clips: readonly Clip[];
}

const SPEEDS = [0.25, 0.5, 1, 2];

function element<T extends HTMLElement>(selector: string, type: new () => T): T {
  const found = document.querySelector(selector);
  if (!(found instanceof type)) {
    throw new Error(`Missing ${selector}`);
  }
  return found;
}

const list = element('#list', HTMLElement);
const frame = element('#game', HTMLIFrameElement);
const title = element('#title', HTMLSpanElement);
const note = element('#note', HTMLDivElement);
const status = element('#status', HTMLDivElement);
const speedsBox = element('#speeds', HTMLSpanElement);
const restartButton = element('#restart', HTMLButtonElement);
const loopButton = element('#loop', HTMLButtonElement);
const nextButton = element('#next', HTMLButtonElement);
const bar = element('#progress div', HTMLDivElement);
const warning = element('#stale', HTMLDivElement);

const params = new URLSearchParams(window.location.search);
let speed = Number(params.get('speed') ?? '1');
if (!SPEEDS.includes(speed)) {
  speed = 1;
}
let loop = true;
let playAll = false;
let data: Clips | undefined;
let current: Clip | undefined;
/** When the current clip started playing (performance.now()), once the game is ready. */
let startedAt: number | undefined;
const buttons = new Map<string, HTMLButtonElement>();

function play(clip: Clip): void {
  if (data === undefined) {
    return;
  }
  current = clip;
  startedAt = undefined;
  title.textContent = `${clip.title} · ${clip.subject}`;
  note.textContent = clip.note ?? '';
  note.hidden = clip.note === undefined;
  status.textContent = 'loading…';
  status.hidden = false;
  for (const [id, button] of buttons) {
    button.classList.toggle('active', id === clip.id);
  }
  const query = new URLSearchParams({
    save: clip.save ?? data.save,
    tick: String(clip.tick),
    mode: 'city',
    hud: '0',
    view: `${String(clip.x)},${String(clip.y)},${String(clip.span)}`,
    speed: String(speed),
    // "car 12" → mark=car:12: the game points at what the clip follows.
    mark: clip.subject.replace(' ', ':'),
  });
  frame.src = `/?${query.toString()}`;
  const url = new URL(window.location.href);
  url.searchParams.set('clip', clip.id);
  url.searchParams.set('speed', String(speed));
  window.history.replaceState(null, '', url);
}

function next(): void {
  if (data === undefined || current === undefined) {
    return;
  }
  const at = data.clips.indexOf(current);
  const clip = data.clips[(at + 1) % data.clips.length];
  if (clip !== undefined) {
    play(clip);
  }
}

function tick(now: number): void {
  requestAnimationFrame(tick);
  if (current === undefined) {
    return;
  }
  if (startedAt === undefined) {
    if (frame.contentDocument?.documentElement.dataset['ready'] === 'true') {
      startedAt = now;
      status.hidden = true;
    }
    return;
  }
  const length = (current.seconds / speed) * 1000;
  const done = (now - startedAt) / length;
  bar.style.width = `${String(Math.min(done, 1) * 100)}%`;
  if (done >= 1) {
    if (playAll) {
      next();
    } else if (loop) {
      play(current);
    }
  }
}

function showSpeeds(): void {
  speedsBox.replaceChildren(
    ...SPEEDS.map((s) => {
      const button = document.createElement('button');
      button.textContent = `${String(s)}×`;
      button.classList.toggle('active', s === speed);
      button.addEventListener('click', () => {
        speed = s;
        showSpeeds();
        if (current !== undefined) {
          play(current);
        }
      });
      return button;
    }),
  );
}

async function start(): Promise<void> {
  // The dev server makes the clips first when they are missing or out of date.
  status.textContent = 'loading clips… (making them takes about 20 s)';
  const response = await fetch('/saves/motion-clips.json');
  if (!response.ok) {
    status.textContent = 'No clips yet: run yarn motion-clips';
    return;
  }
  data = (await response.json()) as Clips;
  const now = await fetch('/sim-fingerprint').then(async (r) => (r.ok ? r.text() : undefined));
  if (now !== undefined && now !== data.sim) {
    warning.hidden = false;
  }
  let kind = '';
  for (const clip of data.clips) {
    if (clip.kind !== kind) {
      kind = clip.kind;
      const heading = document.createElement('h2');
      heading.textContent = clip.title;
      list.append(heading);
    }
    const button = document.createElement('button');
    const n = clip.id.slice(clip.kind.length + 1);
    const small = document.createElement('small');
    small.textContent = clip.subject;
    button.append(`#${n} `, small);
    button.addEventListener('click', () => {
      playAll = false;
      nextButton.classList.remove('active');
      play(clip);
    });
    buttons.set(clip.id, button);
    list.append(button);
  }
  showSpeeds();
  const wanted = data.clips.find((c) => c.id === params.get('clip')) ?? data.clips[0];
  if (wanted !== undefined) {
    play(wanted);
  }
  requestAnimationFrame(tick);
}

restartButton.addEventListener('click', () => {
  if (current !== undefined) {
    play(current);
  }
});
loopButton.addEventListener('click', () => {
  loop = !loop;
  loopButton.classList.toggle('active', loop);
});
nextButton.addEventListener('click', () => {
  playAll = !playAll;
  nextButton.classList.toggle('active', playAll);
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'r') {
    restartButton.click();
  } else if (event.key === 'n') {
    next();
  }
});

start().catch((error: unknown) => {
  status.textContent = String(error);
});
