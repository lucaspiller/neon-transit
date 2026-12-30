import { hashCity } from '@neon-transit/core';
import { expect, test } from 'vitest';
import { decodeCity, encodeCity } from './city-codec.ts';
import { PINNED } from './pinned-cities.ts';
import { testCity } from './test-cities.ts';

test('a shared test city is the one the generator gives, pinned', () => {
  expect(hashCity(testCity(42))).toBe(PINNED[42]);
});

test('a city survives encoding exactly, typed arrays and all', () => {
  const city = testCity(42);
  expect(decodeCity(encodeCity(city))).toStrictEqual(city);
});
