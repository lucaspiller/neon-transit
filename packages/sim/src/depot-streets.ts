import type { City, StreetKind } from '@neon-transit/core';
import { ROAD_TYPE, STREET_WIDTH, roadType, streetWidth } from '@neon-transit/core';
import { roomBeside } from '@neon-transit/roadlab/spacing.ts';

/** Side of a cell of the streets' grid, metres. */
const CELL = 100;

export interface StreetRooms {
  /** Per street: how near the depot's road's line may come to its line. */
  readonly rooms: Float64Array;
  /** Each street (once) whose line, widened by its room, may reach the box; in no set order. */
  readonly near: (left: number, bottom: number, right: number, top: number) => Int32Array;
}

const shared = new WeakMap<City['edges'], StreetRooms>();

/** The streets' rooms from a `kind` road and a grid of them, for depotJunction's checks; once per city. */
export function streetRooms(city: City, kind: StreetKind): StreetRooms {
  const { edges, nodes } = city;
  const known = shared.get(edges);
  if (known !== undefined) {
    return known;
  }
  const m = edges.from.length;
  const rooms = new Float64Array(m);
  const depot = roomBeside(ROAD_TYPE[kind]);
  const half = STREET_WIDTH[kind] / 2;
  const cols = Math.max(1, Math.ceil(city.size / CELL));
  const clamp = (v: number): number => Math.min(cols - 1, Math.max(0, Math.floor(v / CELL)));
  const cells: number[][] = Array.from({ length: cols * cols }, () => []);
  for (let e = 0; e < m; e++) {
    const its = edges.kind[e] ?? 0;
    const flags = edges.flags[e] ?? 0;
    const gap = Math.max(depot, roomBeside(roadType(its, flags)));
    const room = half + streetWidth(its, flags) / 2 + gap;
    rooms[e] = room;
    const a = edges.from[e] ?? 0;
    const b = edges.to[e] ?? 0;
    const [ax, ay, bx, by] = [nodes.x[a] ?? 0, nodes.y[a] ?? 0, nodes.x[b] ?? 0, nodes.y[b] ?? 0];
    for (let cy = clamp(Math.min(ay, by) - room); cy <= clamp(Math.max(ay, by) + room); cy++) {
      for (let cx = clamp(Math.min(ax, bx) - room); cx <= clamp(Math.max(ax, bx) + room); cx++) {
        cells[cy * cols + cx]?.push(e);
      }
    }
  }
  const lists = cells.map((list) => Int32Array.from(list));
  const seen = new Int32Array(m);
  let stamp = 0;
  const near = (left: number, bottom: number, right: number, top: number): Int32Array => {
    stamp++;
    const found: number[] = [];
    for (let cy = clamp(bottom); cy <= clamp(top); cy++) {
      for (let cx = clamp(left); cx <= clamp(right); cx++) {
        for (const e of lists[cy * cols + cx] ?? []) {
          if (seen[e] !== stamp) {
            seen[e] = stamp;
            found.push(e);
          }
        }
      }
    }
    return Int32Array.from(found);
  };
  const result = { rooms, near };
  shared.set(edges, result);
  return result;
}
