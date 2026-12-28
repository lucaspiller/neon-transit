import type { City } from '@neon-transit/core';
import type { SimSnapshot } from './simulation.ts';

/**
 * A save is versioned JSON with typed arrays inlined as base64, so the same
 * file loads in the browser and in Node. It holds the generated city, so a
 * save survives changes to the generator.
 */
export const SAVE_FORMAT = 'neon-transit-save';
export const SAVE_VERSION = 3;

export interface Save {
  readonly city: City;
  readonly sim: SimSnapshot;
}

const TYPED_ARRAYS = {
  Float64Array,
  Float32Array,
  Int32Array,
  Int16Array,
  Uint32Array,
  Uint8Array,
} as const;
type TypedArrayName = keyof typeof TYPED_ARRAYS;

interface EncodedArray {
  readonly $array: TypedArrayName;
  readonly base64: string;
}

export function encodeSave(save: Save): string {
  return JSON.stringify(
    { format: SAVE_FORMAT, version: SAVE_VERSION, city: save.city, sim: save.sim },
    (_key, value: unknown) => {
      for (const name of Object.keys(TYPED_ARRAYS) as TypedArrayName[]) {
        if (value instanceof TYPED_ARRAYS[name]) {
          const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
          const encoded: EncodedArray = { $array: name, base64: bytes.toBase64() };
          return encoded;
        }
      }
      return value;
    },
  );
}

export function decodeSave(text: string): Save {
  const parsed: unknown = JSON.parse(text, (_key, value: unknown) =>
    isEncodedArray(value) ? decodeArray(value) : value,
  );
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Not a save file');
  }
  const record = parsed as Record<string, unknown>;
  if (record['format'] !== SAVE_FORMAT) {
    throw new Error('Not a Neon Transit save file');
  }
  if (record['version'] !== SAVE_VERSION) {
    throw new Error(
      `Save version ${String(record['version'])} isn't supported (expected ${String(SAVE_VERSION)})`,
    );
  }
  // shortcut: shape is trusted past the version check; add validation when
  // saves come from outside this repo.
  return { city: record['city'] as City, sim: record['sim'] as SimSnapshot };
}

function isEncodedArray(value: unknown): value is EncodedArray {
  return (
    typeof value === 'object' &&
    value !== null &&
    '$array' in value &&
    typeof value.$array === 'string' &&
    value.$array in TYPED_ARRAYS &&
    'base64' in value &&
    typeof value.base64 === 'string'
  );
}

function decodeArray(encoded: EncodedArray): ArrayBufferView {
  const bytes = Uint8Array.fromBase64(encoded.base64);
  const Type = TYPED_ARRAYS[encoded.$array];
  return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
}
