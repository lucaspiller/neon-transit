// yarn shot city <save> | --seed N | --map NAME --poses poses.json [--compare <worktree>] [--out <dir>]
// Many cameras from one page load: each pose in poses.json is drawn by day or
// at night, switched in the page, written as its own PNG and as one labelled
// sheet. --compare serves another checkout too, shoots the same poses there at
// the same time, and puts before (the other checkout) and after (this one)
// side by side. poseLooking() writes a street-level pose for a script.
import { readFile, writeFile } from 'node:fs/promises';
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

type Vec3 = readonly [number, number, number];

/** One camera: city metres, z up. */
export interface Pose {
  readonly name: string;
  readonly eye: Vec3;
  readonly target: Vec3;
  /**
   * "HH:MM". city.html has no clock, only day and night, so this only picks
   * one of them: night before 07:00 and from 19:00.
   */
  readonly time?: string;
  /** At night rather than by day; wins over `time`. Else the run's --night. */
  readonly night?: boolean;
  /** 0 night to 1 day, dusk and dawn between; wins over `night` and `time`. */
  readonly daylight?: number;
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
    const { name, eye, target, time, night, daylight } = item as Record<string, unknown>;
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
    return {
      name,
      eye: vec3(eye, `${where}: eye`),
      target: vec3(target, `${where}: target`),
      ...(time === undefined ? {} : { time }),
      ...(night === undefined ? {} : { night }),
      ...(daylight === undefined ? {} : { daylight }),
    };
  });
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
  const hour = pose.time === undefined ? undefined : hourOf(pose.time);
  return hour === undefined ? fallback : hour < 7 || hour >= 19;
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
}

interface Shot {
  readonly pose: Pose;
  readonly night: boolean;
  readonly png?: Buffer;
  readonly error?: string;
}

/** Shoots every pose on one open city page, switching day and night in the page. */
async function shootAll(
  browser: Browser,
  base: string,
  run: PosesRun,
  poses: readonly Pose[],
  errors: string[],
): Promise<{ shots: Shot[]; loadMs: number }> {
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
    const shots: Shot[] = [];
    for (const pose of poses) {
      const night = isNight(pose, run.source.night === true);
      try {
        shots.push({ pose, night, png: await shoot(page, pose, night) });
      } catch (error) {
        shots.push({ pose, night, error: oneLine(error) });
        errors.push(oneLine(error));
      }
    }
    return { shots, loadMs };
  } finally {
    await page.close();
  }
}

async function shoot(page: Page, pose: Pose, night: boolean): Promise<Buffer> {
  await page.evaluate(
    pose.daylight === undefined
      ? `cityPage.setDay(${String(!night)})`
      : `cityPage.setDaylight(${String(pose.daylight)})`,
  );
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
      : shot.pose.time === undefined
        ? look
        : `${shot.pose.time} ${look}`,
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

/** Runs --poses (and --compare): returns the summary's lines and whether anything failed. */
export async function runPoses(run: PosesRun): Promise<{ lines: string[]; failed: boolean }> {
  const poses = parsePoses(await readFile(run.posesPath, 'utf8'));
  const errors: string[] = [];
  const harnesses = await Promise.all([
    startHarness({ webgpu: true }),
    ...(run.compare === undefined ? [] : [startHarness({ webgpu: true, root: run.compare })]),
  ]);
  const files: string[] = [];
  const loads: string[] = [];
  try {
    const [after, before] = await Promise.all(
      harnesses.map(async (h) => shootAll(h.browser, h.base, run, poses, errors)),
    );
    if (after === undefined) {
      throw new Error('No pictures');
    }
    loads.push(`load     ${String(after.loadMs)} ms`);
    if (before !== undefined) {
      loads.push(`load     ${String(before.loadMs)} ms (before)`);
    }
    const tiles: Tile[] = [];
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
        tiles.push(tile(s, side));
      }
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
      cols: 2,
    });
    files.unshift(sheet);
  } finally {
    await Promise.all(harnesses.map(async (h) => h.close()));
  }
  return {
    lines: [
      `poses    ${String(poses.length)} from ${displayPath(run.posesPath)}`,
      ...loads,
      ...files.map((f) => `png      ${displayPath(f)}`),
      `errors   ${String(errors.length)}`,
      ...errors.slice(0, 3).map((e) => `  ${e.split('\n')[0] ?? ''}`),
    ],
    failed: errors.length > 0,
  };
}
