import type { City } from '@neon-transit/core';
import type { SimSnapshot } from './simulation.ts';
import { emptyTransit } from './transit.ts';
import { START_MONEY } from './tuning.ts';

/**
 * A save is versioned JSON with typed arrays inlined as base64, so the same
 * file loads in the browser and in Node. It holds the generated city, so a
 * save survives changes to the generator.
 */
export const SAVE_FORMAT = 'neon-transit-save';
export const SAVE_VERSION = 6;
/** Version 3 is G2's: no stops, lines or money yet. It loads as a city with no bus network. */
const OLDEST_VERSION = 3;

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
  const version = record['version'];
  if (typeof version !== 'number' || version < OLDEST_VERSION || version > SAVE_VERSION) {
    throw new Error(
      `Save version ${String(version)} isn't supported (expected ${String(OLDEST_VERSION)} to ${String(SAVE_VERSION)})`,
    );
  }
  // shortcut: shape is trusted past the version check; add validation when
  // saves come from outside this repo.
  const sim = record['sim'] as SimSnapshot;
  const upgraded = fromVersion5(
    version === 3 ? fromVersion3(sim) : version === 4 ? fromVersion4(sim) : sim,
    version,
  );
  return { city: record['city'] as City, sim: upgraded };
}

/** Adds what G3 added: the bus fields on citizens (nobody's on a bus) and an empty network. */
function fromVersion3(sim: SimSnapshot): SimSnapshot {
  const count = sim.citizens.count;
  const none = (): Int32Array<ArrayBuffer> => {
    const array = new Int32Array(count);
    array.fill(-1);
    return array;
  };
  return {
    ...sim,
    citizens: { ...sim.citizens, stop: none(), line: none(), alight: none(), bus: none() },
    transit: emptyTransit(START_MONEY),
  };
}

/**
 * Version 4 stops served both kerbs and lines could go there and back. Stops
 * take the right kerb; lines lose `loop` and are planned again as round
 * trips when the network loads (their buses start again spread along them).
 */
function fromVersion4(sim: SimSnapshot): SimSnapshot {
  const transit = sim.transit;
  return {
    ...sim,
    transit: {
      ...transit,
      stops: transit.stops.map((s) => ({ ...s, side: 1 as const })),
      lines: transit.lines.map((l) => {
        const { loop: _loop, ...rest } = l as typeof l & { loop?: boolean };
        return rest;
      }),
    },
  };
}

/**
 * Version 6 drives on Road Lab's lanes and keeps the edge a car came off, to
 * draw it through the junction: older saves have none (-1, from the kerb).
 */
function fromVersion5(sim: SimSnapshot, version: number): SimSnapshot {
  if (version >= 6) {
    return sim;
  }
  const from = new Int32Array(sim.citizens.count);
  from.fill(-1);
  return { ...sim, citizens: { ...sim.citizens, from } };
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
