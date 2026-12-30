import type { City } from '@neon-transit/core';

const TYPED_ARRAYS = {
  Float64Array,
  Float32Array,
  Int32Array,
  Int16Array,
  Uint8Array,
} as const;
type TypedArrayName = keyof typeof TYPED_ARRAYS;

interface EncodedArray {
  readonly $array: TypedArrayName;
  readonly base64: string;
}

const isEncoded = (value: unknown): value is EncodedArray =>
  typeof value === 'object' && value !== null && '$array' in value && 'base64' in value;

/** A city as JSON, typed arrays inlined as base64: to hand a generated city between processes. */
export function encodeCity(city: City): string {
  return JSON.stringify(city, (_key, value: unknown) => {
    for (const name of Object.keys(TYPED_ARRAYS) as TypedArrayName[]) {
      if (value instanceof TYPED_ARRAYS[name]) {
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        const encoded: EncodedArray = { $array: name, base64: bytes.toBase64() };
        return encoded;
      }
    }
    if (ArrayBuffer.isView(value)) {
      throw new Error(`encodeCity: no codec for ${value.constructor.name}`);
    }
    return value;
  });
}

export function decodeCity(text: string): City {
  return JSON.parse(text, (_key, value: unknown) => {
    if (!isEncoded(value)) {
      return value;
    }
    const bytes = Uint8Array.fromBase64(value.base64);
    return new TYPED_ARRAYS[value.$array](bytes.buffer);
  }) as City;
}
