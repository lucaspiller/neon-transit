import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { layers } from '@neon-transit/roadlab/draw.ts';
import { elevation } from '@neon-transit/roadlab/elevation.ts';
import type { ShedRect } from '@neon-transit/sim';
import { drawnGround } from './terrain.ts';

/** Metres past its shed a depot's yard may reach, and how far apart the ground is asked for. */
const YARD_REACH = 30;
const STEP = 8;

/**
 * Works out ahead, a piece per step, what drawing a city an edit is about to make needs first:
 * its road layout, its height fields, and the drawn ground under and round the depot's shed
 * `shed`. Each is kept where the drawing looks it up, so the edit, once it lands, finds them.
 */
export function* warmEdit(city: City, shed: ShedRect): Generator<void, void, void> {
  const { network, layout } = cityRoads(city);
  const layered = layout.layers.size > 0;
  for (const level of layers(layout)) {
    yield;
    elevation(network, layout, layered ? level : -1);
  }
  yield;
  const ground = drawnGround(city);
  const r = Math.max(shed.width, shed.depth) / 2 + YARD_REACH;
  for (let y = shed.y - r; y <= shed.y + r; y += STEP) {
    yield;
    for (let x = shed.x - r; x <= shed.x + r; x += STEP) {
      ground(x, y);
    }
  }
}
