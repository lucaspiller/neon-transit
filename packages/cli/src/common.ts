import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Save } from '@neon-transit/sim';
import { decodeSave, encodeSave } from '@neon-transit/sim';

/** A mistake by the person running the command: printed as one line, no stack. */
export class UserError extends Error {}

/**
 * Yarn runs root scripts from the repo root; INIT_CWD is where the person
 * actually typed the command, so relative paths mean what they expect.
 */
export function resolveUserPath(path: string, env = process.env): string {
  return resolve(env['INIT_CWD'] ?? process.cwd(), path);
}

/** Runs a parseArgs call, turning its errors into a UserError with the usage line. */
export function withUsage<T>(usage: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new UserError(`${errorMessage(error)}\nusage: ${usage}`);
  }
}

/** A whole number in [min, max] from an option value, or a UserError. */
export function parseInteger(name: string, text: string, min: number, max: number): number {
  const value = Number(text);
  if (text.trim() === '' || !Number.isInteger(value) || value < min || value > max) {
    throw new UserError(`--${name} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return value;
}

export async function readSave(path: string): Promise<Save> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    throw new UserError(`Can't read ${path}: ${fsReason(error)}`);
  }
  try {
    return decodeSave(text);
  } catch (error) {
    throw new UserError(`Bad save ${path}: ${errorMessage(error)}`);
  }
}

/** Writes the save and returns its size in bytes. */
export async function writeSave(path: string, save: Save): Promise<number> {
  const text = encodeSave(save);
  try {
    await writeFile(path, text);
  } catch (error) {
    throw new UserError(`Can't write ${path}: ${fsReason(error)}`);
  }
  return Buffer.byteLength(text);
}

/** Two aligned columns: label, value. Fixed format so output is cheap to read. */
export function formatTable(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(0, ...rows.map(([label]) => label.length));
  return rows.map(([label, value]) => `${label.padEnd(width)}  ${value}`).join('\n');
}

/** Runs a command's main; user errors print one line and exit 1. */
export function runMain(main: (args: string[]) => Promise<void>): void {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof UserError) {
      console.error(`error: ${error.message}`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Node fs errors repeat the path; the code ("ENOENT") says enough next to ours. */
function fsReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ENOENT') {
    return 'no such file or directory';
  }
  return typeof code === 'string' ? code : errorMessage(error);
}
