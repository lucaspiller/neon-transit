// yarn shot city <save> | --seed N | --map NAME --poses poses.json [--compare <worktree>] [--out <dir>]
// Many cameras from one page load: each pose in poses.json is drawn by day or
// at night, switched in the page, written as its own PNG and as one labelled
// sheet. --compare serves another checkout too, shoots the same poses there at
// the same time, and puts before (the other checkout) above and after (this one)
// below, a column a pose. poseLooking() writes a street-level pose for a script.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import type { City } from '@neon-transit/core';
import { heightAt, SEA_LEVEL } from '@neon-transit/core';
import type { Browser, Page } from 'playwright';
import { displayPath, oneLine } from './args.ts';
import type { CitySource } from './city.ts';
import { openCityPage } from './city.ts';
import type { Tile } from './compose.ts';
import { compose } from './compose.ts';
import { startHarness } from './harness.ts';
import type { Environment, PoseTiming } from './measure.ts';
import { environment, environmentLines, measurePose, timingLine } from './measure.ts';
import type { MotionResult, PosePath } from './motion.ts';
import { defaultPath, motionLines, runMotion } from './motion.ts';

type Vec3 = readonly [number, number, number];

/** One camera: city metres, z up. */
export interface Pose {
  readonly name: string;
  readonly eye: Vec3;
  readonly target: Vec3;
  /**
   * "HH:MM", the hour of day (same as `hour`): daylight and sun follow it, and
   * it counts as night before 07:00 and from 19:00.
   */
  readonly time?: string;
  /** At night rather than by day; wins over `time`. Else the run's --night. */
  readonly night?: boolean;
  /** 0 night to 1 day, dusk and dawn between; wins over `night` and `time`. */
  readonly daylight?: number;
  /**
   * Hour of day, 0 to 24: sets daylight and the sun together (cityPage.setHour).
   * Wins over `time`; `night` and `daylight` win over it.
   */
  readonly hour?: number;
  /** Opt-in weather; absent means clear. Wetness is independent of weather. */
  readonly weather?: 'clear' | 'overcast' | 'mist' | 'rain';
  readonly wet?: number;
  /** A camera move for `--motion`: keyframes of eye and target (see motion.ts). */
  readonly path?: PosePath;
}

function vec3(value: unknown, where: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value.some((n) => typeof n !== 'number' || !Number.isFinite(n))
  ) {
    throw new Error(`${where} must be [x, y, z] in metres`);
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

/** Checks a poses.json: a list of {name, eye, target, time?, night?}. */
export function parsePoses(text: string): Pose[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`Bad poses file: ${oneLine(error)}`, { cause: error });
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Bad poses file: expected a non-empty list of poses');
  }
  const names = new Set<string>();
  return data.map((item: unknown, i) => {
    const where = `pose ${String(i)}`;
    if (typeof item !== 'object' || item === null) {
      throw new Error(`${where} must be an object`);
    }
    const { name, eye, target, time, night, daylight, hour, path, weather, wet } = item as Record<
      string,
      unknown
    >;
    if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) {
      throw new Error(`${where}: name must be letters, digits, . _ or -`);
    }
    if (names.has(name)) {
      throw new Error(`${where}: name "${name}" is used twice`);
    }
    names.add(name);
    if (time !== undefined && (typeof time !== 'string' || hourOf(time) === undefined)) {
      throw new Error(`${where}: time must be "HH:MM"`);
    }
    if (night !== undefined && typeof night !== 'boolean') {
      throw new Error(`${where}: night must be true or false`);
    }
    if (daylight !== undefined && (typeof daylight !== 'number' || daylight < 0 || daylight > 1)) {
      throw new Error(`${where}: daylight must be 0 to 1`);
    }
    if (hour !== undefined && (typeof hour !== 'number' || !(hour >= 0 && hour <= 24))) {
      throw new Error(`${where}: hour must be 0 to 24`);
    }
    if (
      weather !== undefined &&
      weather !== 'clear' &&
      weather !== 'overcast' &&
      weather !== 'mist' &&
      weather !== 'rain'
    ) {
      throw new Error(`${where}: weather must be clear, overcast, mist or rain`);
    }
    if (
      wet !== undefined &&
      (typeof wet !== 'number' || !Number.isFinite(wet) || wet < 0 || wet > 1)
    ) {
      throw new Error(`${where}: wet must be 0 to 1`);
    }
    return {
      name,
      eye: vec3(eye, `${where}: eye`),
      target: vec3(target, `${where}: target`),
      ...(time === undefined ? {} : { time }),
      ...(night === undefined ? {} : { night }),
      ...(daylight === undefined ? {} : { daylight }),
      ...(hour === undefined ? {} : { hour }),
      ...(weather === undefined ? {} : { weather }),
      ...(wet === undefined ? {} : { wet }),
      ...(path === undefined ? {} : { path: parsePath(path, where) }),
    };
  });
}

function parsePath(value: unknown, where: string): PosePath {
  const { keys, steps, segments } = (value ?? {}) as Record<string, unknown>;
  if (!Array.isArray(keys) || keys.length < 2) {
    throw new Error(`${where}: path.keys must be a list of at least two {eye, target}`);
  }
  if (steps !== undefined && (!Number.isInteger(steps) || (steps as number) < 1)) {
    throw new Error(`${where}: path.steps must be a whole number above 0`);
  }
  return {
    keys: keys.map((k: unknown, i) => {
      const { eye, target } = (k ?? {}) as Record<string, unknown>;
      return {
        eye: vec3(eye, `${where}: path.keys[${String(i)}].eye`),
        target: vec3(target, `${where}: path.keys[${String(i)}].target`),
      };
    }),
    ...(steps === undefined ? {} : { steps: steps as number }),
    ...(Array.isArray(segments) ? { segments: segments.map(String) } : {}),
  };
}

function hourOf(time: string): number | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  const hours = Number(match?.[1]);
  const minutes = Number(match?.[2]);
  return match === null || hours > 23 || minutes > 59 ? undefined : hours + minutes / 60;
}

/** Whether a pose is drawn at night. */
export function isNight(pose: Pose, fallback: boolean): boolean {
  if (pose.night !== undefined) {
    return pose.night;
  }
  const hour = poseHour(pose);
  return hour === undefined ? fallback : hour < 7 || hour >= 19;
}

/** The pose's hour of day, from `hour` or `time`. */
export function poseHour(pose: Pose): number | undefined {
  return pose.hour ?? (pose.time === undefined ? undefined : hourOf(pose.time));
}

/**
 * A street-level pose framing `point` (city metres): the eye `distance`
 * metres back along `heading` (degrees east of north, the way the camera
 * faces) and `height` above the ground there, looking at `aimHeight` above
 * the ground at the point.
 */
export function poseLooking(
  city: Pick<City, 'size' | 'terrain'>,
  point: readonly [number, number],
  options: { distance?: number; height?: number; heading?: number; aimHeight?: number } = {},
): { eye: Vec3; target: Vec3 } {
  const { distance = 60, height = 1.7, heading = 0, aimHeight = 3 } = options;
  const ground = (x: number, y: number): number => Math.max(heightAt(city, x, y), SEA_LEVEL);
  const [x, y] = point;
  const h = (heading * Math.PI) / 180;
  const ex = x - Math.sin(h) * distance;
  const ey = y - Math.cos(h) * distance;
  return {
    eye: [ex, ey, ground(ex, ey) + height],
    target: [x, y, ground(x, y) + aimHeight],
  };
}

export interface PosesRun {
  readonly source: CitySource;
  /** The city's name for titles: seed-42, map-grid, a save's name. */
  readonly name: string;
  readonly posesPath: string;
  /** Another checkout's root, shot as "before". */
  readonly compare?: string;
  readonly out: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** Only the poses with these names. */
  readonly only?: readonly string[];
  /** Frames to time per pose (cityPage.measureSync), after `warmup` unrecorded ones. */
  readonly measure?: number;
  readonly warmup?: number;
  /** Settings of the debug panel to time on and off in one page (cityPage.measureAB), per pose. */
  readonly ab?: readonly string[];
  /** Blocks of 30 frames, a pair each, per setting. */
  readonly abPairs?: number;
  /** Steps a camera path for each pose, this many frames per segment (poses with a `path` use it; others a pan and a zoom). */
  readonly motion?: number;
  /** Settings to record beside the numbers (flags of the run). */
  readonly settings?: Readonly<Record<string, unknown>>;
}

interface Shot {
  readonly pose: Pose;
  readonly night: boolean;
  readonly png?: Buffer;
  readonly error?: string;
  readonly timing?: PoseTiming;
  readonly motion?: MotionResult;
}

/** Shoots every pose on one open city page, switching day and night in the page. */
async function shootAll(
  browser: Browser,
  base: string,
  run: PosesRun,
  poses: readonly Pose[],
  errors: string[],
  launchArgs: readonly string[],
): Promise<{ shots: Shot[]; loadMs: number; env: Environment }> {
  const page = await browser.newPage({
    viewport: { width: run.width, height: run.height },
    deviceScaleFactor: run.scale,
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const loading = performance.now();
    await openCityPage(page, base, run.source, 'overview');
    const loadMs = Math.round(performance.now() - loading);
    const env = await environment(
      browser,
      page,
      launchArgs,
      {
        ...run.settings,
        source: run.name,
        measureFrames: run.measure,
        warmup: run.warmup,
        motionSteps: run.motion,
      },
      { width: run.width, height: run.height, deviceScaleFactor: run.scale },
    );
    const shots: Shot[] = [];
    for (const pose of poses) {
      const night = isNight(pose, run.source.night === true);
      try {
        const png = await shoot(page, pose, night, run.source.extra?.['wet']);
        const timing =
          run.measure === undefined || run.measure < 1
            ? undefined
            : await measurePose(page, run.measure, run.warmup ?? 10);
        for (const setting of run.ab ?? []) {
          const ab = await page.evaluate<unknown>(
            `cityPage.measureAB(${JSON.stringify(setting)}, ${String(run.abPairs ?? 10)}, 30, 8)`,
          );
          await appendFile(
            join(run.out, 'ab.jsonl'),
            `${JSON.stringify({ pose: pose.name, ab })}\n`,
          );
        }
        const path =
          pose.path ?? (run.motion === undefined ? undefined : defaultPath(pose, run.motion));
        const motion =
          path === undefined ? undefined : await runMotion(browser, page, pose.name, path, run.out);
        shots.push({
          pose,
          night,
          png,
          ...(timing === undefined ? {} : { timing }),
          ...(motion === undefined ? {} : { motion }),
        });
      } catch (error) {
        shots.push({ pose, night, error: oneLine(error) });
        errors.push(oneLine(error));
      }
    }
    env.loadAfter = Math.round((loadavg()[0] ?? 0) * 100) / 100;
    return { shots, loadMs, env };
  } finally {
    await page.close();
  }
}

async function shoot(page: Page, pose: Pose, night: boolean, defaultWet?: string): Promise<Buffer> {
  const hour = poseHour(pose);
  await page.evaluate(
    pose.daylight !== undefined
      ? `cityPage.setDaylight(${String(pose.daylight)})`
      : pose.night !== undefined || hour === undefined
        ? `cityPage.setDay(${String(!night)})`
        : `cityPage.setHour(${String(hour)})`,
  );
  await page.evaluate(
    `if (cityPage.setWeather) cityPage.setWeather(${JSON.stringify(pose.weather ?? 'clear')});`,
  );
  const wet = pose.wet ?? (defaultWet === undefined ? undefined : Number(defaultWet));
  await page.evaluate(`cityPage.setWetness(${wet === undefined ? 'undefined' : String(wet)})`);
  await page.evaluate(`cityPage.look(${JSON.stringify(pose.eye)}, ${JSON.stringify(pose.target)})`);
  return page.screenshot();
}

function caption(shot: Shot, side?: string): string {
  const look = shot.night ? 'night' : 'day';
  const at = (v: Vec3): string => v.map((n) => n.toFixed(0)).join(',');
  return [
    `<b>${shot.pose.name}</b>`,
    ...(side === undefined ? [] : [`<b>${side}</b>`]),
    shot.pose.daylight !== undefined
      ? `daylight ${shot.pose.daylight.toFixed(2)}`
      : poseHour(shot.pose) === undefined
        ? look
        : `${shot.pose.time ?? `hour ${String(shot.pose.hour)}`} ${look}`,
    `eye ${at(shot.pose.eye)} → ${at(shot.pose.target)}`,
  ].join(' · ');
}

function tile(shot: Shot, side?: string): Tile {
  return {
    caption: caption(shot, side),
    ...(shot.png === undefined ? {} : { png: shot.png }),
    ...(shot.error === undefined ? {} : { error: shot.error }),
  };
}

/** Poses across a comparison sheet, before above and after below. */
const SHEET_COLS = 5;

/** Runs --poses (and --compare): returns the summary's lines and whether anything failed. */
export async function runPoses(run: PosesRun): Promise<{ lines: string[]; failed: boolean }> {
  const all = parsePoses(await readFile(run.posesPath, 'utf8'));
  const poses =
    run.only === undefined ? all : all.filter((p) => run.only?.includes(p.name) === true);
  if (poses.length === 0) {
    throw new Error(`No pose named ${run.only?.join(', ') ?? ''} in ${displayPath(run.posesPath)}`);
  }
  const timed = (run.measure ?? 0) > 0 || run.motion !== undefined;
  const errors: string[] = [];
  const harnesses = await Promise.all([
    startHarness({ webgpu: true, unthrottled: timed }),
    ...(run.compare === undefined
      ? []
      : [startHarness({ webgpu: true, unthrottled: timed, root: run.compare })]),
  ]);
  const files: string[] = [];
  const loads: string[] = [];
  const timingLines: string[] = [];
  try {
    const shootOn = async (h: (typeof harnesses)[number]): ReturnType<typeof shootAll> =>
      shootAll(h.browser, h.base, run, poses, errors, h.launchArgs);
    // Timings are only fair when nothing else uses the GPU, so before and after take turns.
    const results: Awaited<ReturnType<typeof shootAll>>[] = [];
    if (timed) {
      for (const h of harnesses) {
        results.push(await shootOn(h));
      }
    } else {
      results.push(...(await Promise.all(harnesses.map(shootOn))));
    }
    const [after, before] = results;
    if (after === undefined) {
      throw new Error('No pictures');
    }
    loads.push(`load     ${String(after.loadMs)} ms`);
    if (before !== undefined) {
      loads.push(`load     ${String(before.loadMs)} ms (before)`);
    }
    const tiles: Tile[] = [];
    const beforeTiles: Tile[] = [];
    for (const [i, shot] of after.shots.entries()) {
      const old = before?.shots[i];
      for (const [side, s] of old === undefined
        ? [[undefined, shot] as const]
        : [['before', old] as const, ['after', shot] as const]) {
        if (s.png !== undefined) {
          const path = join(run.out, `${s.pose.name}${side === undefined ? '' : `-${side}`}.png`);
          await writeFile(path, s.png);
          files.push(path);
        }
        (side === 'before' ? beforeTiles : tiles).push(tile(s, side));
      }
    }
    // A comparison: a column a pose, the before on top and the after below (in rows of SHEET_COLS).
    const columns = before === undefined ? 2 : Math.min(SHEET_COLS, tiles.length);
    if (before !== undefined) {
      const rows: Tile[] = [];
      for (let at = 0; at < tiles.length; at += columns) {
        rows.push(...beforeTiles.slice(at, at + columns), ...tiles.slice(at, at + columns));
      }
      tiles.splice(0, tiles.length, ...rows);
    }
    const sheet = join(run.out, 'sheet.png');
    await compose(harnesses[0].browser, sheet, tiles, {
      title: [
        'Neon Transit',
        `city ${run.name}`,
        before === undefined ? 'poses' : `before ${run.compare ?? ''} · after this checkout`,
      ].join(' · '),
      width: Math.round(run.width / 2),
      height: Math.round(run.height / 2),
      cols: columns,
    });
    files.unshift(sheet);
    if (timed) {
      const side = (r: NonNullable<typeof before>): unknown[] =>
        r.shots.map((s) => ({
          name: s.pose.name,
          hour: poseHour(s.pose) ?? null,
          daylight: s.pose.daylight ?? null,
          night: s.night,
          eye: s.pose.eye,
          target: s.pose.target,
          timing: s.timing ?? null,
          motion: s.motion ?? null,
          error: s.error ?? null,
        }));
      const json = join(run.out, 'timings.json');
      await writeFile(
        json,
        `${JSON.stringify(
          {
            environment: after.env,
            ...(before === undefined ? {} : { environmentBefore: before.env }),
            poses: side(after),
            ...(before === undefined ? {} : { before: side(before) }),
          },
          null,
          1,
        )}\n`,
      );
      files.push(json);
      timingLines.push(...environmentLines(after.env));
      for (const [label, r] of [
        ['', after],
        ['(before) ', before],
      ] as const) {
        for (const s of r?.shots ?? []) {
          if (s.timing !== undefined) {
            timingLines.push(timingLine(`${label}${s.pose.name}`, s.timing));
          }
          if (s.motion !== undefined) {
            timingLines.push(...motionLines(`${label}${s.pose.name}`, s.motion));
          }
        }
      }
    }
  } finally {
    await Promise.all(harnesses.map(async (h) => h.close()));
  }
  return {
    lines: [
      `poses    ${String(poses.length)} from ${displayPath(run.posesPath)}`,
      ...loads,
      ...files.map((f) => `${f.endsWith('.json') ? 'json    ' : 'png     '} ${displayPath(f)}`),
      ...timingLines,
      `errors   ${String(errors.length)}`,
      ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    ],
    failed: errors.length > 0,
  };
}
