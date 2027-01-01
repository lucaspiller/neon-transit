import { describe, expect, test } from 'vitest';
import { DataUtils, Vector4 } from 'three/webgpu';
import { lampSources, signReflections } from './reflect-sources.ts';
import type { ReflectSource } from './wet.ts';
import {
  binSources,
  CELL_SIZE,
  CELL_SLOTS,
  halfPair,
  MOVING_CARS,
  MovingHighlights,
  reachFade,
  SECTORS,
  sectorsOf,
  VIEW_SLOTS,
  WetRoads,
} from './wet.ts';

const source = (x: number, y: number, strength: number, reach = 20): ReflectSource => ({
  x,
  y,
  z: 5,
  normal: [0, -1, 0],
  halfWidth: 1,
  halfHeight: 0.5,
  color: [strength, strength, strength],
  reach,
});

/** The sources (by index) a cell lists in one slice of the compass, or in any. */
function cellList(
  cells: ReturnType<typeof binSources>,
  i: number,
  j: number,
  sector?: number,
): number[] {
  const at = (j * cells.side + i) * CELL_SLOTS;
  const from = sector === undefined ? at : at + sector * VIEW_SLOTS;
  const to = sector === undefined ? at + CELL_SLOTS : from + VIEW_SLOTS;
  const listed = [...cells.slots.slice(from, to)].filter((k) => k > 0).map((k) => k - 1);
  return [...new Set(listed)].sort((a, b) => a - b);
}

describe('reach fade', () => {
  test('full within half the reach, gone at it, falling between', () => {
    expect(reachFade(0, 20)).toBe(1);
    expect(reachFade(10, 20)).toBe(1);
    expect(reachFade(20, 20)).toBe(0);
    expect(reachFade(30, 20)).toBe(0);
    expect(reachFade(14, 20)).toBeGreaterThan(reachFade(17, 20));
  });
});

describe('binning static sources', () => {
  test('a source lands in the cells within its reach and no others', () => {
    const cells = binSources([source(40, 40, 100, 10)], 160);
    expect(cells.side).toBe(10);
    expect(cellList(cells, 2, 2)).toEqual([0]);
    expect(cellList(cells, 1, 2)).toEqual([0]);
    expect(cellList(cells, 5, 2)).toEqual([]);
    expect(cellList(cells, 2, 5)).toEqual([]);
  });

  test('binning more sources on from the first ones makes the same lists as binning all', () => {
    const all = Array.from({ length: 40 }, (_, k) =>
      source((k * 37) % 150, (k * 61) % 150, 1 + ((k * 7) % 5), 10 + (k % 4) * 8),
    );
    const whole = binSources(all, 160);
    const first = binSources(all.slice(0, 25), 160);
    const after = binSources(all, 160, first);
    expect(after.slots).toEqual(whole.slots);
    expect(first.count).toBe(25);
  });

  test('a crowded cell keeps its strongest sources', () => {
    const many = Array.from({ length: VIEW_SLOTS + 4 }, (_, k) => source(24, 24, k + 1));
    const kept = cellList(binSources(many, 64), 1, 1);
    expect(kept).toHaveLength(VIEW_SLOTS);
    expect(Math.min(...kept)).toBe(4);
  });

  test('a crowd on one side does not crowd out the other sides', () => {
    // Twice the slots' worth of bright sources to the east of cell (1, 1), one dim one to the west.
    const east = Array.from({ length: CELL_SLOTS * 2 }, (_, k) => source(40, 24, 100 + k));
    const west = source(8, 24, 1);
    const cells = binSources([...east, west], 64);
    // Looking west (slice 4 of 8, from π) a pixel tries the dim one; looking east, only the crowd.
    expect(cellList(cells, 1, 1, SECTORS / 2)).toEqual([east.length]);
    expect(cellList(cells, 1, 1, 0)).toHaveLength(VIEW_SLOTS);
    expect(cellList(cells, 1, 1, 0)).not.toContain(east.length);
  });

  test('a source is listed in the slices it lies in, and in all when near', () => {
    // From cell (0, 0), a lamp 100 m due north: slices round π/2, not those facing south.
    const north = sectorsOf({ ...source(8, 108, 1), normal: [0, 0, -1] }, 0, 0, 92);
    expect(north).toContain(SECTORS / 4);
    expect(north).not.toContain((SECTORS * 3) / 4);
    expect(sectorsOf(source(8, 9, 1), 0, 0, 1)).toHaveLength(SECTORS);
  });

  test('a face is left out of the cells wholly behind it', () => {
    // Faces -y from (40, 40): the cells north of it see nothing of it.
    const cells = binSources([source(40, 40, 100, 30)], 160);
    expect(cellList(cells, 2, 1)).toEqual([0]);
    expect(cellList(cells, 2, 4)).toEqual([]);
  });

  test('dark sources are left out', () => {
    expect(cellList(binSources([source(8, 8, 0)], 32), 0, 0)).toEqual([]);
  });

  test('sources off the map clamp into the edge cells', () => {
    const cells = binSources([source(-5, 8, 100, 12)], 32);
    expect(cellList(cells, 0, 0)).toEqual([0]);
    expect(cells.slots.length).toBe(cells.side * cells.side * CELL_SLOTS);
  });

  test('cells are CELL_SIZE wide', () => {
    expect(binSources([], CELL_SIZE * 3 + 1).side).toBe(4);
  });
});

describe('reflected sources', () => {
  test('a sign keeps its face, splits into strips, and reaches further the higher it is', () => {
    const sign = {
      x: 10,
      y: 20,
      z: 12,
      nx: 0,
      ny: -1,
      nz: 0,
      width: 6,
      height: 0.5,
      color: [200, 20, 120] as [number, number, number],
      radiance: [2, 0.2, 1.2] as [number, number, number],
      range: 10,
    };
    const strips = signReflections([sign]);
    const [low] = strips;
    const [high] = signReflections([{ ...sign, z: 30 }]);
    // A 6 m face reflects as 4 narrow strips along it, sharing its light.
    expect(strips.map((r) => r.x)).toEqual([7.75, 9.25, 10.75, 12.25]);
    expect(low).toMatchObject({
      y: 20,
      z: 12,
      normal: [0, -1, 0],
      halfWidth: 0.3,
      halfHeight: 0.25,
    });
    expect(strips.reduce((sum, r) => sum + r.color[0], 0)).toBeCloseTo(200);
    expect(high?.reach ?? 0).toBeGreaterThan(low?.reach ?? 0);
    // On a hill the height that counts is above the ground under it.
    const [hill] = signReflections([{ ...sign, z: 30 }], () => 18);
    expect(hill?.reach).toBe(low?.reach);
  });

  test('a double lamp has two heads, either side of its post, shining down', () => {
    const heads = lampSources([
      { x: 0, y: 0, z: 0, rotation: 0, style: 'double', sodium: true, deck: false },
    ]);
    expect(heads).toHaveLength(2);
    expect(heads.map((h) => h.normal)).toEqual([
      [0, 0, -1],
      [0, 0, -1],
    ]);
    expect(Math.abs((heads[0]?.y ?? 0) - (heads[1]?.y ?? 0))).toBeCloseTo(4.4);
  });
});

describe('moving highlights', () => {
  test('keeps the cars nearest the eye, fading the furthest kept', () => {
    const moving = new MovingHighlights();
    moving.begin([0, 0, 0]);
    for (let k = 40; k > 0; k--) {
      moving.offer(k * 10, 0, 0, 0, k === 1);
    }
    moving.end();
    expect(moving.count.value).toBe(MOVING_CARS);
    const cars = moving.cars.array as Vector4[];
    expect(cars[0]?.x).toBe(10);
    expect(cars[1]?.y).toBe(1);
    expect(cars[1]?.z).toBe(1);
    expect(cars[(MOVING_CARS - 1) * 2]?.x).toBe(MOVING_CARS * 10);
    expect(cars[(MOVING_CARS - 1) * 2 + 1]?.z ?? 1).toBeLessThan(1);
  });

  test('picks round where the camera looks once it has a focus', () => {
    const moving = new MovingHighlights();
    moving.focus = [500, 0, 0];
    moving.begin([0, 0, 0]);
    for (let k = 0; k < 100; k++) {
      moving.offer(k * 10, 0, 0, 0, false);
    }
    moving.end();
    const xs = (moving.cars.array as Vector4[])
      .slice(0, MOVING_CARS * 2)
      .filter((_, k) => k % 2 === 0)
      .map((v) => v.x);
    expect(Math.min(...xs)).toBeGreaterThan(300);
    expect(xs).toContain(500);
  });

  test('marks every car in the cells its lamps reach', () => {
    const moving = new MovingHighlights();
    moving.begin([0, 0, 0]);
    for (let k = 0; k < MOVING_CARS; k++) {
      moving.offer(((k * 37) % 300) - 150, ((k * 61) % 200) - 100, 0, 0, false);
    }
    moving.end();
    const cars = moving.cars.array as Vector4[];
    const mask = moving.grid.image.data as Uint32Array;
    const at = moving.gridAt.value;
    const cell = moving.gridCell.value;
    const side = Math.sqrt(mask.length);
    let missed = 0;
    for (let k = 0; k < MOVING_CARS; k++) {
      const c = cars[k * 2] ?? new Vector4();
      // Points round the car out to its lamps' reach, 21 m.
      for (let t = 0; t < 64; t++) {
        const a = (t / 64) * 2 * Math.PI;
        const r = 20.9 * ((t % 4) + 1) * 0.25;
        const i = Math.floor((c.x + Math.cos(a) * r - at.x) / cell);
        const j = Math.floor((c.z + Math.sin(a) * r - at.y) / cell);
        const word = i >= 0 && j >= 0 && i < side && j < side ? (mask[j * side + i] ?? 0) : 0;
        missed += (word >>> k) & 1 ? 0 : 1;
      }
    }
    expect(missed).toBe(0);
    // A cell far from every car lists none.
    expect(mask.filter((w) => w === 0).length).toBeGreaterThan(0);
  });

  test('off lists none', () => {
    const moving = new MovingHighlights();
    moving.on.value = 0;
    moving.begin([0, 0, 0]);
    moving.offer(1, 1, 0, 0, false);
    moving.end();
    expect(moving.count.value).toBe(0);
    expect((moving.grid.image.data as Uint32Array).every((w) => w === 0)).toBe(true);
  });
});

describe('half pairs', () => {
  test('pack low then high, as unpack2x16float reads them', () => {
    const word = halfPair(1, -2);
    expect(DataUtils.fromHalfFloat(word & 0xffff)).toBe(1);
    expect(DataUtils.fromHalfFloat(word >>> 16)).toBe(-2);
  });
});

describe('recolor', () => {
  interface Packed {
    image: { data: Uint32Array };
    version: number;
  }
  const packed = (wet: WetRoads): Packed => (wet as unknown as { sourceB: Packed }).sourceB;
  /** Each source's colour and half height (r, g, b, half height), unpacked from its half floats. */
  const texels = (wet: WetRoads): number[] =>
    [...packed(wet).image.data].flatMap((word, k) =>
      k % 4 < 2
        ? []
        : [DataUtils.fromHalfFloat(word & 0xffff), DataUtils.fromHalfFloat(word >>> 16)],
    );
  const version = (wet: WetRoads): number => packed(wet).version;

  const made = (): WetRoads => {
    const wet = new WetRoads();
    wet.setSources(
      [0, 1, 2, 3].map((k) => ({ ...source(k * 5, 0, 1), halfHeight: 0.1 * (k + 1) })),
      100,
    );
    return wet;
  };

  test('rewrites the colours asked for, keeping half heights and the other sources', () => {
    const wet = made();
    const before = texels(wet);
    const v = version(wet);
    wet.recolor(1, new Float32Array([9, 8, 7, 6, 5, 4]));
    const after = texels(wet);
    expect(after.slice(4, 8)).toEqual([9, 8, 7, before[7]]);
    expect(after.slice(8, 12)).toEqual([6, 5, 4, before[11]]);
    expect(after[7]).toBeCloseTo(0.2, 3);
    expect(after[11]).toBeCloseTo(0.3, 3);
    expect(after.slice(0, 4)).toEqual(before.slice(0, 4));
    expect(after.slice(12)).toEqual(before.slice(12));
    expect(version(wet)).toBe(v + 1);
  });

  test('throws, writing nothing, when the range is outside the sources or not whole triples', () => {
    const wet = made();
    const before = texels(wet);
    expect(() => {
      wet.recolor(3, new Float32Array(6));
    }).toThrow(RangeError);
    expect(() => {
      wet.recolor(-1, new Float32Array(3));
    }).toThrow(RangeError);
    expect(() => {
      wet.recolor(0, new Float32Array(4));
    }).toThrow(RangeError);
    expect(texels(wet)).toEqual(before);
  });
});
