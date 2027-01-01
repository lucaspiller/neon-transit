// yarn shot play <save> | --map NAME | --seed N <script> [--detail full] [--size WxH] [--out <dir>] [--night | --day]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  formatGameDuration,
  nextTickAtTimeOfDay,
  parseTimeOfDay,
  TICKS_PER_HOUR,
} from '@neon-transit/core';
import { displayPath, parseSeed, parseSize, REPO_ROOT, resolveFromCaller } from './args.ts';
import { withGamePage } from './harness.ts';
import type { ProfileResult } from './profile.ts';
import { profileSummary, startProfile } from './profile.ts';
import { measureMemory } from './memory.ts';

export const PLAY_USAGE =
  'usage: yarn shot play <save> | --map NAME | --seed N <script> [--detail full] [--size WxH] [--out <dir>] [--night | --day]';

/**
 * One line of a play script. Scripts play the game page as a person would,
 * through its tools, so they exercise the same path a click does:
 *
 *   # comment               a # then a space; #id stays a selector
 *   tool line                 select | stop | line | depot | track
 *   click 1980 662 [shift]    a click with the tool at a map point, metres
 *   click bus 0               a click on the first bus out on its line, wherever it is by now
 *   tap 800 600 [shift]       a real mouse click at a screen point, CSS pixels
 *   point 1980 662            moves the real mouse over a map point, metres (a tool's ghost)
 *   key Enter                 Enter, Escape, Backspace, or 1-3, 5, 6 for the tools
 *   press #depot-buy [3]      clicks a page button, optionally several times
 *   press #panel-line-0 [data-act=openBus]   a selector may have spaces
 *   hover #line-remove        rests the mouse on it until its tooltip shows
 *   drag .card>header 300 -200     drags it by its middle, CSS pixels
 *   wait 2h | 30m | 90s       runs the sim on by game time
 *   until 17:30               runs on to the next time of day
 *   sleep 500                 waits that many real milliseconds, sim and page left as they are
 *   throttle 4                runs the page's CPU that many times slower (1: full speed)
 *   view 1500,1500,2000       map centre and span in metres; `view all` for the city
 *   mode map | city
 *   look 1590,1370,20 1630,1396,8   (city mode) camera eye and target, city metres, z up
 *   lookbus 0 30,-35,80 [line]  (city mode) camera that far from the first bus out on its line (of
 *                             that line, if given) (dx,dy,dz, metres, z up from the bus), looking at it; redo it per shot to follow
 *   shot [name]               a screenshot, and a line of the state; in the city, once the
 *                             finer levels of detail the camera wants are in (up to 30 s), so
 *                             no sleep is needed before it
 *
 * The 3D city draws only each layer's coarsest level (?detail=coarse), which loads at once and is
 * enough to check tools, panels and layout; --detail full draws it as a player sees it, for the look.
 *   profile start [trace]     starts a CPU profile of the page's main thread (not its workers);
 *                             with trace, a Chrome trace too (all threads, native work as well)
 *   profile stop [name]       ends it: <out>/<script>-<name>.cpuprofile (and .trace.json), for
 *                             DevTools' Performance panel; the slowest functions and tasks go
 *                             in the output
 *   memory [name]             after a garbage collection, each thread's JS heap and buffers,
 *                             and each Chrome process's resident memory
 */
export type PlayStep =
  | { readonly kind: 'tool'; readonly tool: string }
  | { readonly kind: 'click'; readonly x: number; readonly y: number; readonly shift: boolean }
  | { readonly kind: 'clickBus'; readonly bus: number }
  | { readonly kind: 'tap'; readonly x: number; readonly y: number; readonly shift: boolean }
  | { readonly kind: 'point'; readonly x: number; readonly y: number }
  | { readonly kind: 'key'; readonly key: string }
  | { readonly kind: 'press'; readonly selector: string; readonly times: number }
  | { readonly kind: 'hover'; readonly selector: string }
  | {
      readonly kind: 'drag';
      readonly selector: string;
      readonly dx: number;
      readonly dy: number;
    }
  | { readonly kind: 'wait'; readonly ticks: number }
  | { readonly kind: 'until'; readonly time: string }
  | { readonly kind: 'sleep'; readonly ms: number }
  | { readonly kind: 'throttle'; readonly rate: number }
  | {
      readonly kind: 'view';
      readonly focus: { x: number; y: number; span: number } | undefined;
    }
  | { readonly kind: 'mode'; readonly mode: 'map' | 'city' }
  | {
      readonly kind: 'look';
      readonly eye: readonly [number, number, number];
      readonly target: readonly [number, number, number];
    }
  | {
      readonly kind: 'lookBus';
      readonly bus: number;
      readonly offset: readonly [number, number, number];
      /** Only the vehicles of this line. */
      readonly line: number | undefined;
    }
  | { readonly kind: 'shot'; readonly name: string | undefined }
  | { readonly kind: 'profile'; readonly start: true; readonly trace: boolean }
  | { readonly kind: 'profile'; readonly start: false; readonly name: string | undefined }
  | { readonly kind: 'memory'; readonly name: string | undefined };

const TOOLS = ['select', 'stop', 'line', 'depot', 'track'];
const DURATION = /^(\d+(?:\.\d+)?)(h|m|s)$/;
const GAME_SECONDS = { h: 3600, m: 60, s: 1 } as const;

/** Parses a play script; errors name the line. */
export function parsePlayScript(text: string, file: string): PlayStep[] {
  const steps: PlayStep[] = [];
  text.split('\n').forEach((raw, i) => {
    // A comment is # and a space (or the line's end); #depot-buy is a selector.
    const line = raw.replace(/(^|\s)#(\s.*)?$/, '').trim();
    if (line === '') {
      return;
    }
    const fail = (message: string): never => {
      throw new Error(`${file}:${String(i + 1)}: ${message}`);
    };
    const [word = '', ...args] = line.split(/\s+/);
    const number = (text: string | undefined, what: string): number => {
      const value = Number(text);
      return text === undefined || !Number.isFinite(value)
        ? fail(`${what} must be a number`)
        : value;
    };
    const shift = (text: string | undefined): boolean =>
      text === undefined
        ? false
        : text === 'shift'
          ? true
          : fail(`expected "shift", not "${text}"`);
    switch (word) {
      case 'tool': {
        const tool = args[0] ?? '';
        if (!TOOLS.includes(tool)) {
          fail(`tool must be one of ${TOOLS.join(', ')}`);
        }
        steps.push({ kind: 'tool', tool });
        return;
      }
      case 'click':
      case 'tap':
        if (word === 'click' && args[0] === 'bus') {
          steps.push({ kind: 'clickBus', bus: number(args[1] ?? '0', 'bus') });
          return;
        }
        steps.push({
          kind: word,
          x: number(args[0], 'x'),
          y: number(args[1], 'y'),
          shift: shift(args[2]),
        });
        return;
      case 'point':
        steps.push({ kind: 'point', x: number(args[0], 'x'), y: number(args[1], 'y') });
        return;
      case 'key':
        steps.push({ kind: 'key', key: args[0] ?? fail('key needs a key name') });
        return;
      case 'press': {
        // A selector can have spaces in it; a number at the end is how many times.
        const last = args.at(-1);
        const counted = args.length > 1 && last !== undefined && /^\d+$/.test(last);
        const selector = (counted ? args.slice(0, -1) : args).join(' ');
        if (selector === '') {
          fail('press needs a selector');
        }
        steps.push({ kind: 'press', selector, times: counted ? Number(last) : 1 });
        return;
      }
      case 'hover':
        steps.push({ kind: 'hover', selector: args.join(' ') || fail('hover needs a selector') });
        return;
      case 'drag':
        steps.push({
          kind: 'drag',
          selector: args[0] ?? fail('drag needs a selector'),
          dx: number(args[1], 'dx'),
          dy: number(args[2], 'dy'),
        });
        return;
      case 'wait': {
        const match = DURATION.exec(args[0] ?? '');
        if (match === null) {
          return fail('wait needs a game duration like 2h, 30m or 90s');
        }
        const seconds = Number(match[1]) * GAME_SECONDS[match[2] as 'h' | 'm' | 's'];
        steps.push({ kind: 'wait', ticks: Math.round((seconds / 3600) * TICKS_PER_HOUR) });
        return;
      }
      case 'sleep':
      case 'throttle': {
        const n = Number(args[0]);
        if (!(n >= (word === 'sleep' ? 0 : 1))) {
          return fail(
            `${word} needs a number${word === 'sleep' ? ' of milliseconds' : ', 1 or more'}`,
          );
        }
        steps.push(word === 'sleep' ? { kind: 'sleep', ms: n } : { kind: 'throttle', rate: n });
        return;
      }
      case 'until':
        if (parseTimeOfDay(args[0] ?? '') === undefined) {
          fail('until needs a time of day, HH:MM');
        }
        steps.push({ kind: 'until', time: args[0] ?? '' });
        return;
      case 'view': {
        if (args[0] === 'all') {
          steps.push({ kind: 'view', focus: undefined });
          return;
        }
        const [x, y, span] = (args[0] ?? '').split(',').map(Number);
        if (x === undefined || y === undefined || span === undefined || !(span > 0)) {
          return fail('view needs x,y,span in metres, or all');
        }
        steps.push({ kind: 'view', focus: { x, y, span } });
        return;
      }
      case 'look': {
        const point = (arg: string | undefined): [number, number, number] | undefined => {
          const [x, y, z] = (arg ?? '').split(',').map(Number);
          return x === undefined ||
            y === undefined ||
            z === undefined ||
            [x, y, z].some(Number.isNaN)
            ? undefined
            : [x, y, z];
        };
        const eye = point(args[0]);
        const target = point(args[1]);
        if (eye === undefined || target === undefined) {
          return fail('look needs an eye and a target, each x,y,z in metres');
        }
        steps.push({ kind: 'look', eye, target });
        return;
      }
      case 'lookbus': {
        const [dx, dy, dz] = (args[1] ?? '').split(',').map(Number);
        const bus = Number(args[0]);
        if (!(bus >= 0) || dx === undefined || dy === undefined || dz === undefined) {
          return fail('lookbus needs a bus number and dx,dy,dz in metres');
        }
        steps.push({
          kind: 'lookBus',
          bus,
          offset: [dx, dy, dz],
          line: args[2] === undefined ? undefined : Number(args[2]),
        });
        return;
      }
      case 'mode':
        if (args[0] !== 'map' && args[0] !== 'city') {
          fail('mode must be map or city');
        }
        steps.push({ kind: 'mode', mode: args[0] as 'map' | 'city' });
        return;
      case 'shot':
        steps.push({ kind: 'shot', name: args[0] });
        return;
      case 'memory':
        steps.push({ kind: 'memory', name: args[0] });
        return;
      case 'profile':
        if (args[0] === 'start') {
          if (args[1] !== undefined && args[1] !== 'trace') {
            fail(`expected "trace", not "${args[1]}"`);
          }
          steps.push({ kind: 'profile', start: true, trace: args[1] === 'trace' });
        } else if (args[0] === 'stop') {
          steps.push({ kind: 'profile', start: false, name: args[1] });
        } else {
          fail('profile must be start or stop');
        }
        return;
      default:
        fail(
          `"${word}" isn't a step (known: tool, click, tap, key, press, hover, drag, wait, until, sleep, throttle, view, mode, look, shot, profile, memory)`,
        );
    }
  });
  return steps;
}

interface TransitState {
  money: number;
  stops: number;
  lines: {
    id: number;
    stops: number[];
    buses: number;
    needs: number;
    depot: number;
    fare: number;
    headway: number;
  }[];
  depots: { id: number; buses: number; spares: number; lines: number[] }[];
  boardings: number;
  riding: number;
  waiting: number;
}

export async function play(args: string[]): Promise<void> {
  const started = performance.now();
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      size: { type: 'string', default: '1600x1000' },
      out: { type: 'string' },
      night: { type: 'boolean', default: false },
      day: { type: 'boolean', default: false },
      map: { type: 'string' },
      seed: { type: 'string' },
      detail: { type: 'string', default: 'coarse' },
    },
  });
  if (values.detail !== 'coarse' && values.detail !== 'full') {
    throw new Error(`Bad --detail "${values.detail}" (expected coarse or full)`);
  }
  const detail = values.detail === 'coarse' ? { detail: 'coarse' } : {};
  // A test map (TEST_MAPS, e.g. town) or a fresh generated city instead of a save: no file to go stale.
  const generated = values.map !== undefined || values.seed !== undefined;
  const [saveArg, scriptArg, ...extra] = generated ? [undefined, ...positionals] : positionals;
  if (
    scriptArg === undefined ||
    extra.length > 0 ||
    (values.map !== undefined && values.seed !== undefined) ||
    (!generated && saveArg === undefined)
  ) {
    throw new Error(PLAY_USAGE);
  }
  const savePath = saveArg === undefined ? undefined : resolveFromCaller(saveArg);
  const scriptPath = resolveFromCaller(scriptArg);
  const [saveText, scriptText] = await Promise.all([
    savePath === undefined
      ? undefined
      : readFile(savePath, 'utf8').catch(() => {
          throw new Error(`Can't read save ${displayPath(savePath)}`);
        }),
    readFile(scriptPath, 'utf8').catch(() => {
      throw new Error(`Can't read script ${displayPath(scriptPath)}`);
    }),
  ]);
  // By default the game's clock drives the sun (and the daylight), so a shot at 16:00 has the
  // afternoon sun and its shadows; a run that starts at 04:00 is dark until `until` moves it on.
  // --day holds full daylight whatever the clock says, --night holds the night.
  const hold = values.night ? { night: '1' } : values.day ? { night: '0' } : {};
  const params = { hud: '1', ...hold, ...detail };
  const source =
    saveText !== undefined
      ? { saveText, params }
      : values.map !== undefined
        ? { seed: 1, params: { ...params, map: values.map } }
        : { seed: parseSeed(values.seed ?? ''), params };
  const scriptName = basename(scriptPath, extname(scriptPath));
  const steps = parsePlayScript(scriptText, displayPath(scriptPath));
  const outDir =
    values.out === undefined ? resolve(REPO_ROOT, 'shots', 'play') : resolveFromCaller(values.out);
  await mkdir(outDir, { recursive: true });
  const { width, height } = parseSize(values.size);

  const result = await withGamePage(
    { ...source, width, height },
    async (game) => {
      const { page } = game;
      const lines: string[] = [];
      let shots = 0;
      let profiles = 0;
      let stopProfile: ((trace?: string) => Promise<ProfileResult>) | undefined;
      const state = async (): Promise<{ clock: string; tick: number; transit: TransitState }> =>
        page.evaluate(
          '({ clock: neonTransit.clock, tick: neonTransit.tick, transit: neonTransit.transit })',
        );
      const settle = async (): Promise<void> => {
        await page.evaluate('neonTransit.settle()');
      };
      for (const step of steps) {
        switch (step.kind) {
          case 'tool':
            await page.evaluate(`neonTransit.setTool(${JSON.stringify(step.tool)})`);
            break;
          case 'click':
            await page.evaluate(
              `neonTransit.clickWorld(${String(step.x)}, ${String(step.y)}, ${String(step.shift)})`,
            );
            break;
          case 'clickBus': {
            const buses: { x: number; y: number; mode: number }[] =
              await page.evaluate('neonTransit.buses');
            const bus = buses.filter((b) => b.mode === 2)[step.bus];
            if (bus === undefined) {
              throw new Error(`click bus ${String(step.bus)}: no such bus out on a line`);
            }
            await page.evaluate(
              `neonTransit.clickWorld(${String(bus.x)}, ${String(bus.y)}, false)`,
            );
            break;
          }
          case 'tap':
            if (step.shift) {
              await page.keyboard.down('Shift');
            }
            await page.mouse.click(step.x, step.y);
            if (step.shift) {
              await page.keyboard.up('Shift');
            }
            break;
          case 'point': {
            const to: { x: number; y: number } = await page.evaluate(
              `neonTransit.screenOf(${String(step.x)}, ${String(step.y)})`,
            );
            await page.mouse.move(to.x, to.y);
            break;
          }
          case 'key':
            await page.keyboard.press(step.key);
            break;
          case 'press':
            for (let n = 0; n < step.times; n++) {
              await page.click(step.selector);
              await settle();
            }
            break;
          case 'hover':
            await page.hover(step.selector);
            // Past the tooltip's delay.
            await page.waitForTimeout(500);
            break;
          case 'drag': {
            const box = await page.locator(step.selector).first().boundingBox();
            if (box === null) {
              throw new Error(`drag: nothing shows for ${step.selector}`);
            }
            const x = box.x + box.width / 2;
            const y = box.y + box.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            await page.mouse.move(x + step.dx, y + step.dy, { steps: 8 });
            await page.mouse.up();
            break;
          }
          case 'wait':
            await page.evaluate(`neonTransit.advance(${String(step.ticks)})`);
            break;
          case 'sleep':
            await page.waitForTimeout(step.ms);
            break;
          case 'throttle': {
            const session = await page.context().newCDPSession(page);
            await session.send('Emulation.setCPUThrottlingRate', { rate: step.rate });
            break;
          }
          case 'until': {
            const { tick } = await state();
            const time = parseTimeOfDay(step.time) ?? 0;
            await page.evaluate(
              `neonTransit.advance(${String(nextTickAtTimeOfDay(tick, time) - tick)})`,
            );
            break;
          }
          case 'view':
            await page.evaluate(`neonTransit.setView(${JSON.stringify(step.focus)})`);
            break;
          case 'look':
            await page.evaluate(
              `neonTransit.look(${JSON.stringify(step.eye)}, ${JSON.stringify(step.target)})`,
            );
            break;
          case 'lookBus': {
            const buses: { x: number; y: number; z: number; mode: number; line: number }[] =
              await page.evaluate('neonTransit.buses');
            const bus = buses.filter(
              (b) => b.mode === 2 && (step.line === undefined || b.line === step.line),
            )[step.bus];
            if (bus === undefined) {
              throw new Error(`lookbus ${String(step.bus)}: no such bus out on a line`);
            }
            const [dx, dy, dz] = step.offset;
            await page.evaluate(
              `neonTransit.look([${String(bus.x + dx)}, ${String(bus.y + dy)}, ${String(bus.z + dz)}], [${String(bus.x)}, ${String(bus.y)}, ${String(bus.z + 1)}])`,
            );
            break;
          }
          case 'mode':
            await page.evaluate(`neonTransit.setMode(${JSON.stringify(step.mode)})`);
            break;
          case 'profile': {
            if (step.start) {
              stopProfile ??= await startProfile(page, step.trace);
              break;
            }
            if (stopProfile === undefined) {
              throw new Error('profile stop without profile start');
            }
            profiles++;
            const base = join(
              outDir,
              `${scriptName}-${step.name ?? String(profiles).padStart(2, '0')}`,
            );
            const { profile, trace } = await stopProfile(`${base}.trace.json`);
            stopProfile = undefined;
            await writeFile(`${base}.cpuprofile`, JSON.stringify(profile));
            lines.push(`profile  ${displayPath(`${base}.cpuprofile`)}`, ...profileSummary(profile));
            if (trace !== undefined) {
              lines.push(`trace    ${displayPath(`${base}.trace.json`)}`, ...trace);
            }
            break;
          }
          case 'memory':
            await settle();
            lines.push(`memory   ${step.name ?? ''}`, ...(await measureMemory(page)));
            break;
          case 'shot': {
            shots++;
            const path = join(
              outDir,
              `${scriptName}-${step.name ?? String(shots).padStart(2, '0')}.png`,
            );
            await settle();
            // The finer levels the camera wants, built on workers (none at --detail coarse): till the
            // terrain is in, the coarse ground lies over a depot's cut yard and road.
            await page
              .waitForFunction(
                'neonTransit.mode !== "city" || neonTransit.detailSettled',
                undefined,
                {
                  timeout: 30_000,
                  polling: 'raf',
                },
              )
              .catch(() => lines.push('detail   still building after 30 s; shot taken anyway'));
            await page.screenshot({ path });
            const s = await state();
            lines.push(
              `shot     ${displayPath(path)}  ${s.clock} · money ${s.transit.money.toFixed(0)} · ${String(s.transit.stops)} stops · ${String(s.transit.lines.length)} lines · ${String(s.transit.waiting)} waiting · ${String(s.transit.riding)} riding · ${String(s.transit.boardings)} boarded`,
            );
            break;
          }
        }
        await settle();
      }
      const end = await state();
      return { lines, end, errors: game.errors, hash: await game.hash() };
    },
    // The 3D city on the headless shell's software GL takes over a second a frame.
    { webgpu: steps.some((step) => step.kind === 'mode' && step.mode === 'city') },
  );

  const out = [
    savePath !== undefined
      ? `save     ${displayPath(savePath)}`
      : values.map !== undefined
        ? `map      ${values.map}`
        : `seed     ${values.seed ?? ''}`,
    `script   ${displayPath(scriptPath)} (${String(steps.length)} steps)`,
    ...result.lines,
    `clock    ${result.end.clock}`,
    `money    ${result.end.transit.money.toFixed(0)}`,
    ...result.end.transit.lines.map(
      (l) =>
        `line ${String(l.id + 1)}   ${String(l.stops.length)} stops, ${String(l.buses)} of ${String(l.needs)} buses, depot ${String(l.depot + 1)}, fare ${String(l.fare)}, every ${formatGameDuration(l.headway)}`,
    ),
    ...result.end.transit.depots.map(
      (d) =>
        `depot ${String(d.id + 1)}  ${String(d.buses)} buses, ${String(d.spares)} spare, lines ${d.lines.map((l) => String(l + 1)).join(' ') || 'none'}`,
    ),
    `hash     ${result.hash}`,
    `errors   ${String(result.errors.length)}`,
    ...result.errors.slice(0, 3).map((error) => `  ${error.split('\n')[0] ?? ''}`),
    `wall     ${String(Math.round(performance.now() - started))} ms`,
  ];
  process.stdout.write(`${out.join('\n')}\n`);
}
