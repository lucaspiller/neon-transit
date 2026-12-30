import { describe, expect, test } from 'vitest';
import type { City } from '@neon-transit/core';
import { cityRoads } from '@neon-transit/core';
import { decodeSave, RoadNetwork, stopBuildOut } from '@neon-transit/sim';
import { types } from '@neon-transit/roadlab/network.ts';
import demo from '../../../saves/demo.json' with { type: 'json' };
import type { BuildOut } from './build-outs.ts';
import { buildOutMeshes, SINK } from './build-outs.ts';
import { generateCity } from '@neon-transit/citygen';
import type { RoadPiece } from './roads.ts';
import { buildRoads } from './roads.ts';

/** Metres between the stops tried along each kerb: every 7 with BUILD_OUT_SEEDS set, quicker without. */
const SEEDS = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
  ?.env['BUILD_OUT_SEEDS'];
const EVERY = SEEDS === undefined ? 23 : 7;

/**
 * Every build-out the sim would give a stop on any kerb of a street with
 * parking, a stop every EVERY metres, for a bus and for a tram.
 */
function everyBuildOut(city: City): BuildOut[] {
  const network = new RoadNetwork(city);
  const { network: roads } = cityRoads(city);
  const outs: BuildOut[] = [];
  roads.roads.forEach((road, edge) => {
    if (types[road.type].parking <= 0) {
      return;
    }
    const length = network.lanes.roadLength[edge] ?? 0;
    for (const side of [1, -1] as const) {
      for (let s = 0; s < length; s += EVERY) {
        for (const tram of [false, true]) {
          const out = stopBuildOut(network, { id: 0, edge, t: s / length, side }, tram);
          if (out !== null) {
            outs.push({ edge, side, ...out });
          }
        }
      }
    }
  });
  return outs;
}

/** Road coats' tops (triangles facing up), found by the point. */
class Tops {
  private readonly cells = new Map<string, { coat: string; t: Float32Array; i: number }[]>();

  constructor(pieces: readonly RoadPiece[]) {
    for (const piece of pieces) {
      const mesh = piece.levels[0];
      if (mesh === undefined) {
        continue;
      }
      const p = mesh.positions;
      for (let i = 0; i + 8 < p.length; i += 9) {
        const ux = (p[i + 3] ?? 0) - (p[i] ?? 0);
        const uy = (p[i + 4] ?? 0) - (p[i + 1] ?? 0);
        const wx = (p[i + 6] ?? 0) - (p[i] ?? 0);
        const wy = (p[i + 7] ?? 0) - (p[i + 1] ?? 0);
        if (Math.abs(ux * wy - uy * wx) < 1e-6) {
          continue; // A wall, seen from above.
        }
        const xs = [p[i] ?? 0, p[i + 3] ?? 0, p[i + 6] ?? 0];
        const ys = [p[i + 1] ?? 0, p[i + 4] ?? 0, p[i + 7] ?? 0];
        for (let cx = Math.floor(Math.min(...xs)); cx <= Math.floor(Math.max(...xs)); cx++) {
          for (let cy = Math.floor(Math.min(...ys)); cy <= Math.floor(Math.max(...ys)); cy++) {
            const key = `${String(cx)},${String(cy)}`;
            let list = this.cells.get(key);
            if (list === undefined) {
              list = [];
              this.cells.set(key, list);
            }
            list.push({ coat: piece.coat, t: p, i });
          }
        }
      }
    }
  }

  /** Every top over or under (x, y): its coat and height there. */
  at(x: number, y: number): { coat: string; z: number }[] {
    const found: { coat: string; z: number }[] = [];
    for (const { coat, t, i } of this.cells.get(
      `${String(Math.floor(x))},${String(Math.floor(y))}`,
    ) ?? []) {
      const [ax, ay, az] = [t[i] ?? 0, t[i + 1] ?? 0, t[i + 2] ?? 0];
      const [bx, by, bz] = [t[i + 3] ?? 0, t[i + 4] ?? 0, t[i + 5] ?? 0];
      const [cx, cy, cz] = [t[i + 6] ?? 0, t[i + 7] ?? 0, t[i + 8] ?? 0];
      const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
      const v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
      const w = 1 - u - v;
      const e = 1e-6;
      if (u >= -e && v >= -e && w >= -e) {
        found.push({ coat, z: u * az + v * bz + w * cz });
      }
    }
    return found;
  }
}

interface Report {
  outs: number;
  points: number;
  /** Corners of a build-out over none of its street's asphalt or kerb: off the road, in a junction. */
  offAsphalt: string[];
  /** Corners where the kerb stone's foot would show above the asphalt. */
  floating: string[];
  /** Corners where another coat (a crossing's dropped kerb, a track bed, another road) is within a metre. */
  clashes: string[];
  /** Most the build-out's pavement is off the street's own where they meet, metres. */
  joint: number;
  /** Most the build-out's pavement is off the asphalt's height plus the kerb's, metres. */
  sag: number;
}

/** Coats a build-out may stand on or meet: its street's own. */
const OWN = ['asphalt', 'kerbs', 'pavement', 'markings'];
/** Road Lab's pavement over its asphalt. */
const OVER_ASPHALT = 0.09;

/**
 * Checks every build-out against the city's own road meshes, under every
 * corner of its pavement and kerb stone.
 */
function check(city: City): Report {
  const outs = everyBuildOut(city);
  const tops = new Tops(buildRoads(city));
  const report: Report = {
    outs: outs.length,
    points: 0,
    offAsphalt: [],
    floating: [],
    clashes: [],
    joint: 0,
    sag: 0,
  };
  for (const out of outs) {
    const { pavement, kerbs } = buildOutMeshes(city, [out]);
    const where = `edge ${String(out.edge)} side ${String(out.side)} ${out.from.toFixed(1)}–${out.to.toFixed(1)}`;
    // The pavement's top, then the stone, each corner by the pavement's height there.
    const corners: [number, number, number][] = [];
    for (const p of [pavement.positions, kerbs.positions]) {
      for (let i = 0; i + 2 < p.length; i += 3) {
        corners.push([p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0]);
      }
    }
    const pavementCorners = pavement.positions.length / 3;
    corners.forEach(([x, y, z], k) => {
      report.points++;
      const under = tops.at(x, y).filter((t) => Math.abs(t.z - z) < 1);
      const here = `${where} at ${x.toFixed(2)},${y.toFixed(2)}`;
      for (const t of under) {
        if (!OWN.includes(t.coat)) {
          report.clashes.push(`${here}: ${t.coat}`);
        }
      }
      if (k >= pavementCorners) {
        return;
      }
      for (const t of under) {
        if (t.coat === 'pavement' && Math.abs(t.z - z) < 0.1) {
          report.joint = Math.max(report.joint, Math.abs(t.z - z));
        }
      }
      const asphalt = under.filter((t) => t.coat === 'asphalt');
      if (asphalt.length === 0) {
        // On the old kerb's line: the street's own stones and pavement, level with it.
        if (
          !under.some(
            (t) => (t.coat === 'kerbs' || t.coat === 'pavement') && Math.abs(t.z - z) < 0.05,
          )
        ) {
          report.offAsphalt.push(here);
        }
        return;
      }
      const sag = Math.min(...asphalt.map((t) => z - OVER_ASPHALT - t.z));
      report.sag = Math.max(report.sag, Math.abs(sag));
      if (sag > SINK - 0.005) {
        report.floating.push(`${here}: ${sag.toFixed(3)} over the asphalt`);
      }
    });
  }
  return report;
}

/** Each kind of problem's first few build-outs, by where they are. */
const firstOf = (list: readonly string[]): string[] =>
  [...new Set(list.map((l) => l.split(' at ')[0] ?? ''))].slice(0, 10);

function expectClean(city: City): void {
  const report = check(city);
  expect(report.outs).toBeGreaterThan(100);
  expect({
    offAsphalt: firstOf(report.offAsphalt),
    floating: firstOf(report.floating),
    clashes: firstOf(report.clashes),
  }).toEqual({ offAsphalt: [], floating: [], clashes: [] });
  // Where it meets the street's pavement, no step to speak of: under a centimetre on the flat,
  // up to about 4 over a crest, where Road Lab's coarser triangles cut under the road's line.
  expect(report.joint).toBeLessThan(0.045);
}

/** Every island a tram stop on a boulevard could get, a stop every EVERY metres each way, with no track laid. */
function everyIsland(city: City): BuildOut[] {
  const network = new RoadNetwork(city);
  const { network: roads } = cityRoads(city);
  const outs: BuildOut[] = [];
  roads.roads.forEach((road, edge) => {
    if (road.type !== 'boulevard') {
      return;
    }
    const length = network.lanes.roadLength[edge] ?? 0;
    for (const side of [1, -1] as const) {
      for (let s = 0; s < length; s += EVERY) {
        const out = stopBuildOut(network, { id: 0, edge, t: s / length, side }, true);
        if (out !== null) {
          outs.push({ edge, side, ...out });
        }
      }
    }
  });
  return outs;
}

/**
 * Islands' slab tops (their pavement) against the road meshes: each corner
 * over the boulevard's planted middle, not under it, at most the island's
 * height over it, and no other coat (a crossing, another road) near.
 */
function checkIslands(city: City): { outs: number; problems: string[] } {
  const outs = everyIsland(city);
  const tops = new Tops(buildRoads(city));
  const problems: string[] = [];
  for (const out of outs) {
    expect(out.island).toBe(true);
    const where = `edge ${String(out.edge)} side ${String(out.side)} ${out.from.toFixed(1)}–${out.to.toFixed(1)}`;
    const p = buildOutMeshes(city, [out]).pavement.positions;
    expect(p.length).toBeGreaterThan(0);
    for (let i = 0; i + 2 < p.length; i += 3) {
      const [x, y, z] = [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0];
      const under = tops.at(x, y).filter((t) => Math.abs(t.z - z) < 1);
      const middle = under.filter((t) => t.coat === 'reservation');
      const here = `${where} at ${x.toFixed(2)},${y.toFixed(2)}`;
      if (middle.length === 0) {
        problems.push(`${here}: off the middle`);
        continue;
      }
      const over = Math.min(...middle.map((t) => z - t.z));
      if (over < -0.01 || over > 0.18) {
        problems.push(`${here}: ${over.toFixed(3)} over the middle`);
      }
      for (const t of under) {
        if (!['reservation', 'asphalt', 'markings'].includes(t.coat)) {
          problems.push(`${here}: ${t.coat}`);
        }
      }
    }
  }
  return { outs: outs.length, problems };
}

describe('build-outs', () => {
  test('islands at tram stops on a boulevard stand on its planted middle, clear of crossings', () => {
    const { outs, problems } = checkIslands(decodeSave(JSON.stringify(demo)).city);
    expect(outs).toBeGreaterThan(10);
    expect(firstOf(problems)).toEqual([]);
  }, 300_000);

  test('at every kerb a stop could take, sit on their street at its height, clear of junctions, crossings and other roads', () => {
    expectClean(decodeSave(JSON.stringify(demo)).city);
  }, 300_000);

  // BUILD_OUT_SEEDS=1-20 yarn vitest run build-outs: the same over generated cities.
  const seeds = (SEEDS ?? '').split('-').map(Number);
  const [first, last] = [seeds[0] ?? 0, seeds[1] ?? seeds[0] ?? 0];
  for (let seed = first; seeds[0] !== 0 && seed <= last; seed++) {
    test(`over generated city ${String(seed)}`, () => {
      expectClean(generateCity(seed));
    }, 600_000);
  }
});
