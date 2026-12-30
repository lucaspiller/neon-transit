import { hashCity } from '@neon-transit/core';
import { expect, test } from 'vitest';
import { decodeCity, encodeCity } from './city-codec.ts';
import { checkedSeeds, PINNED } from './pinned-cities.ts';
import { testCity } from './test-cities.ts';

test('a shared test city is the one the generator gives, pinned', () => {
  expect(hashCity(testCity(42))).toBe(PINNED[42]);
});

test('a city survives encoding exactly, typed arrays and all', () => {
  const city = testCity(42);
  expect(decodeCity(encodeCity(city))).toStrictEqual(city);
});

test('every pinned seed is checked by the pin tests, once', () => {
  expect(checkedSeeds()).toEqual(
    Object.keys(PINNED)
      .map(Number)
      .sort((a, b) => a - b),
  );
});
