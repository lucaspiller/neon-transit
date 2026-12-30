import {
  NIGHT_AVENUE_APPROACHES,
  NIGHT_AVENUE_PLAZAS,
  NIGHT_AVENUE_VIADUCT,
  TEST_MAPS,
} from '@neon-transit/sim';
import { describe, expect, it } from 'vitest';
import { clearOfStreets, createElevatedLine } from './elevated.ts';
import { deckProfile, sweep } from './elevated-models.ts';
import { Centreline, trainAt } from './elevated-path.ts';
import type { Timetable } from './elevated-path.ts';

describe('the elevated centreline', () => {
  const line = new Centreline(NIGHT_AVENUE_VIADUCT);

  it('passes through every control point and is measured by distance', () => {
    for (const [x, y] of NIGHT_AVENUE_VIADUCT) {
      const p = line.at(line.nearest(x, y));
      expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(0.3);
    }
    const p = line.at(100);
    const q = line.at(101);
    expect(Math.hypot(q.x - p.x, q.y - p.y)).toBeCloseTo(1, 1);
  });

  it('is straight through the station and curved before it', () => {
    const station = line.nearest(520, 450);
    expect(Math.abs(line.curvature(station))).toBeLessThan(0.004);
    expect(Math.abs(line.curvature(line.nearest(450, 436)))).toBeGreaterThan(0.005);
  });

  it('sweeps a deck whose top faces up', () => {
    const mesh = sweep(line, 10, 20, 18, deckProfile(4.8), { color: [1, 1, 1] });
    let up = 0;
    for (let i = 0; i < mesh.vertexCount; i++) {
      if ((mesh.positions[i * 3 + 2] ?? 0) === 18 && (mesh.normals[i * 3 + 2] ?? 0) > 0.99) {
        up++;
      }
    }
    expect(up).toBeGreaterThan(0);
    for (let i = 0; i < mesh.vertexCount; i++) {
      expect(mesh.normals[i * 3 + 2] ?? 0).not.toBeLessThan(-1.01);
    }
  });
});

describe('the trains', () => {
  const tt: Timetable = {
    length: 500,
    stop: 300,
    train: 64,
    speed: 13,
    accel: 1.1,
    dwell: 24,
    headway: 150,
    direction: 1,
  };

  it('stop with their middle at the platform, then leave', () => {
    const fronts = Array.from({ length: 1500 }, (_, i) => trainAt(i / 10, tt).front);
    const standing = fronts.filter((f) => Math.abs(f - (300 + 32)) < 1e-6).length;
    expect(standing / 10).toBeGreaterThan(23);
    for (let i = 1; i < fronts.length; i++) {
      expect((fronts[i] ?? 0) - (fronts[i - 1] ?? 0)).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it('run the other way from the far end', () => {
    const back = trainAt(1, { ...tt, direction: -1 });
    expect(back.front).toBeGreaterThan(480);
    expect(back.direction).toBe(-1);
  });

  it('loop on the clock', () => {
    expect(trainAt(40, tt)).toEqual(trainAt(40 + 3 * 150, tt));
  });
});

describe('the night avenue fixture', () => {
  const city = TEST_MAPS.nightAvenue();
  const line = createElevatedLine(city, {
    path: NIGHT_AVENUE_VIADUCT,
    station: { near: [520, 450], length: 70 },
  });

  it('stands its piers clear of the streets', () => {
    expect(line.stats.piers).toBeGreaterThan(10);
    const piers = line.root.children.find((c) => c.name === 'elevated-pier-feet');
    expect(piers).toBeDefined();
  });

  it('puts the still with one train standing and one pulling out', () => {
    const [standing, leaving] = line.trains(line.stillTime);
    expect(standing?.shown).toBe(true);
    expect(leaving?.shown).toBe(true);
    // 8 cars of 13 m less the last gap; the standing train's middle at the platform's.
    const train = 8 * 13 - 1;
    expect(Math.abs((standing?.front ?? 0) - train / 2 - line.stationAt)).toBeLessThan(0.5);
    // The leaving train's tail 10 m inside the 70 m vault, its front out on the curve.
    const tail = (leaving?.front ?? 0) + train;
    expect(tail).toBeGreaterThan(line.stationAt - 35);
    expect(tail).toBeLessThan(line.stationAt - 20);
  });

  it('builds the same line twice', () => {
    const again = createElevatedLine(city, {
      path: NIGHT_AVENUE_VIADUCT,
      station: { near: [520, 450], length: 70 },
    });
    expect(again.stats).toEqual(line.stats);
    again.dispose();
  });

  it('is clear of the junction itself', () => {
    expect(clearOfStreets(city, 400, 400, 0)).toBe(false);
  });

  it('furnishes the plazas without adding draws, the same way twice', () => {
    const options = {
      path: NIGHT_AVENUE_VIADUCT,
      station: { near: [520, 450] as const, length: 70 },
      plazas: NIGHT_AVENUE_PLAZAS,
    };
    const a = createElevatedLine(city, options);
    const b = createElevatedLine(city, options);
    expect(a.stats).toEqual(b.stats);
    expect(a.stats.triangles).toBeGreaterThan(line.stats.triangles);
    expect(a.stats.draws).toBe(line.stats.draws);
    a.dispose();
    b.dispose();
  });

  it('paves the approach and keeps the ground in front of its door clear', () => {
    const plazas = createElevatedLine(city, {
      path: NIGHT_AVENUE_VIADUCT,
      station: { near: [520, 450], length: 70 },
      plazas: NIGHT_AVENUE_PLAZAS,
    });
    const both = createElevatedLine(city, {
      path: NIGHT_AVENUE_VIADUCT,
      station: { near: [520, 450], length: 70 },
      plazas: NIGHT_AVENUE_PLAZAS,
      approaches: NIGHT_AVENUE_APPROACHES,
    });
    expect(both.stats.triangles).toBeGreaterThan(plazas.stats.triangles);
    expect(both.stats.draws).toBe(plazas.stats.draws);
    plazas.dispose();
    both.dispose();
  });
});
