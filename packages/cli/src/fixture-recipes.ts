import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCity } from '@neon-transit/citygen';
import type { City } from '@neon-transit/core';
import { formatClock, hashCity, TICKS_PER_HOUR } from '@neon-transit/core';
import type { Command, Save, StampedCommand } from '@neon-transit/sim';
import { encodeSave, Simulation, tuning } from '@neon-transit/sim';
import { UserError } from './common.ts';

/**
 * Fixtures are recipes (a seed, a population, commands placed by map
 * position, hours to run), so they survive generator changes: `yarn fixtures` rebuilds the
 * saves from them. Shared with `yarn golden`, which rebuilds them in-process.
 */
export const FIXTURES_DIR = fileURLToPath(new URL('../../../saves/fixtures/', import.meta.url));
const RECIPE_SUFFIX = '.recipe.json';
const MAX_HOURS = 24 * 365;
const MAX_POPULATION = 100_000;

export interface Recipe {
  readonly seed: number;
  /** Citizens; defaults to the game's population. */
  readonly population?: number;
  readonly hours: number;
  readonly commands: readonly StampedCommand[];
}

export interface BuiltFixture {
  readonly save: Save;
  /** The encoded save, as written to disk and served to the page. */
  readonly text: string;
  readonly clock: string;
  readonly simHash: string;
  readonly cityHash: string;
  readonly ms: number;
}

/** Recipe names in saves/fixtures, sorted. */
export async function listRecipes(): Promise<string[]> {
  const files = await readdir(FIXTURES_DIR).catch(() => {
    throw new UserError(`Can't list ${FIXTURES_DIR}`);
  });
  return files
    .filter((file) => file.endsWith(RECIPE_SUFFIX))
    .map((file) => file.slice(0, -RECIPE_SUFFIX.length))
    .sort();
}

export function recipePath(name: string): string {
  return join(FIXTURES_DIR, `${name}${RECIPE_SUFFIX}`);
}

export function fixturePath(name: string): string {
  return join(FIXTURES_DIR, `${name}.json`);
}

export async function readRecipe(name: string): Promise<Recipe> {
  const path = recipePath(name);
  const text = await readFile(path, 'utf8').catch(() => {
    throw new UserError(`No recipe ${path}`);
  });
  return parseRecipe(text, `${name}${RECIPE_SUFFIX}`);
}

/** Checks a recipe's shape; errors name the file and the field. */
export function parseRecipe(text: string, file: string): Recipe {
  const fail = (message: string): never => {
    throw new UserError(`${file}: ${message}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return fail(`not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!isRecord(parsed)) {
    return fail('expected an object with seed, hours and commands');
  }
  const { seed, hours, commands, population = tuning.DEFAULT_POPULATION } = parsed;
  if (
    typeof population !== 'number' ||
    !Number.isInteger(population) ||
    population < 0 ||
    population > MAX_POPULATION
  ) {
    fail(`population must be a whole number from 0 to ${String(MAX_POPULATION)}`);
  }
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    fail('seed must be a whole number from 0 to 4294967295');
  }
  if (typeof hours !== 'number' || !(hours >= 0 && hours <= MAX_HOURS)) {
    fail(`hours must be a number from 0 to ${String(MAX_HOURS)}`);
  }
  if (!Array.isArray(commands)) {
    return fail('commands must be an array (empty for none)');
  }
  const endTick = recipeEndTick(hours as number);
  const stamped = commands.map((entry: unknown, i): StampedCommand => {
    const where = `commands[${String(i)}]`;
    if (!isRecord(entry)) {
      return fail(`${where} must be { "tick": N, "command": {...} }`);
    }
    const { tick } = entry;
    if (typeof tick !== 'number' || !Number.isInteger(tick) || tick < 0) {
      fail(`${where}.tick must be a whole number from 0`);
    }
    if ((tick as number) > endTick) {
      fail(`${where}.tick ${String(tick)} is after the recipe ends at tick ${String(endTick)}`);
    }
    return {
      tick: tick as number,
      command: parseCommand(entry['command'], `${where}.command`, fail),
    };
  });
  return {
    seed: seed as number,
    population: population as number,
    hours: hours as number,
    commands: stamped,
  };
}

type Field =
  | 'position'
  | 'side'
  | 'boolean'
  | 'id'
  | 'ids'
  | 'count'
  | 'money'
  | 'seconds'
  | 'periods'
  | 'factors'
  | 'mode'
  | 'pick';

/** Each command's fields past its type, and what they must be. */
const COMMAND_FIELDS: Readonly<Record<Command['type'], Readonly<Record<string, Field>>>> = {
  closeStreet: { x: 'position', y: 'position', closed: 'boolean' },
  placeStop: { x: 'position', y: 'position', side: 'side' },
  removeStop: { stop: 'id' },
  createLine: { stops: 'ids', mode: 'mode' },
  editLine: { line: 'id', stops: 'ids' },
  removeLine: { line: 'id' },
  setLineHeadway: { line: 'id', headway: 'seconds', periods: 'periods' },
  setLineFare: { line: 'id', fare: 'money' },
  setLineDepot: { line: 'id', depot: 'id' },
  placeDepot: { x: 'position', y: 'position', mode: 'mode' },
  removeDepot: { depot: 'id' },
  buyBuses: { depot: 'id', count: 'count' },
  sellBuses: { depot: 'id', count: 'count' },
  setServiceProfile: { factors: 'factors' },
  sendBusToDepot: { bus: 'id' },
  sellBus: { bus: 'id' },
  layTrack: { road: 'id', lane: 'id' },
  linkTrack: { from: 'pick', to: 'pick' },
  removeTrack: { road: 'id', lane: 'id' },
};

const FIELD_RULES: Readonly<Record<Field, [check: (v: unknown) => boolean, rule: string]>> = {
  position: [(v) => typeof v === 'number' && Number.isFinite(v), 'a map position in metres'],
  side: [(v) => v === 1 || v === -1, '1 (right of the street) or -1 (left)'],
  boolean: [(v) => typeof v === 'boolean', 'true or false'],
  id: [(v) => Number.isInteger(v) && (v as number) >= 0, 'a whole number from 0'],
  ids: [
    (v) => Array.isArray(v) && v.every((id) => Number.isInteger(id) && (id as number) >= 0),
    'an array of whole numbers from 0',
  ],
  count: [(v) => Number.isInteger(v) && (v as number) >= 0, 'a whole number from 0'],
  money: [(v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, 'a number from 0'],
  seconds: [(v) => typeof v === 'number' && Number.isFinite(v) && v > 0, 'seconds, above 0'],
  periods: [
    (v) => v === undefined || v === null || fourNumbers(v),
    'left out, null, or 4 headways in seconds (0 for no service)',
  ],
  factors: [fourNumbers, '4 headway factors from 0 (peak, day, evening, night)'],
  mode: [(v) => v === undefined || v === 'bus' || v === 'tram', 'left out, "bus" or "tram"'],
  pick: [
    (v) =>
      isRecord(v) &&
      Number.isInteger(v['road']) &&
      (v['road'] as number) >= 0 &&
      Number.isInteger(v['lane']) &&
      (v['lane'] as number) >= 0 &&
      typeof v['t'] === 'number' &&
      v['t'] >= 0 &&
      v['t'] <= 1,
    '{ "road": edge, "lane": Road Lab lane, "t": 0 to 1 along the road }',
  ],
};

function fourNumbers(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    v.length === 4 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
  );
}

function isCommandType(type: unknown): type is Command['type'] {
  return typeof type === 'string' && Object.hasOwn(COMMAND_FIELDS, type);
}

function parseCommand(value: unknown, where: string, fail: (message: string) => never): Command {
  if (!isRecord(value)) {
    return fail(`${where} must be an object with a type`);
  }
  const { type } = value;
  if (!isCommandType(type)) {
    return fail(
      `${where}.type "${String(type)}" isn't a command (known: ${Object.keys(COMMAND_FIELDS).join(', ')})`,
    );
  }
  const command: Record<string, unknown> = { type };
  for (const [name, field] of Object.entries(COMMAND_FIELDS[type])) {
    const [check, rule] = FIELD_RULES[field];
    if (!check(value[name])) {
      fail(`${where}.${name} must be ${rule}`);
    }
    if (value[name] !== undefined) {
      command[name] = value[name];
    }
  }
  // Checked field by field against COMMAND_FIELDS above.
  return command as unknown as Command;
}

export function recipeEndTick(hours: number): number {
  return Math.round(hours * TICKS_PER_HOUR);
}

/** Generates the city (or takes one already generated for the seed), applies the commands, runs. */
export function buildFixture(recipe: Recipe, generated?: City): BuiltFixture {
  const began = performance.now();
  const city = generated ?? generateCity(recipe.seed);
  const sim = new Simulation(city, undefined, { population: recipe.population });
  for (const command of recipe.commands) {
    sim.enqueue(command);
  }
  sim.runUntil(recipeEndTick(recipe.hours));
  // The sim's city: placing a depot adds its road, and the snapshot refers to it.
  const save: Save = { city: sim.city, sim: sim.snapshot() };
  return {
    save,
    text: encodeSave(save),
    clock: formatClock(sim.tick),
    simHash: sim.hash(),
    cityHash: hashCity(city),
    ms: performance.now() - began,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
