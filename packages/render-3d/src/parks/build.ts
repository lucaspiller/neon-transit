import type { AssetBuild, Detail, Paint, Vec2 } from '@neon-transit/assets';
import {
  atDetail,
  MeshData,
  place,
  polygon,
  Random,
  scale,
  srgb,
  streetLamp,
} from '@neon-transit/assets';
import { figure } from '../person.ts';
import { detailNow } from './detail.ts';
import { bench, bikeRack, fountain, kiosk, Parts } from './furniture.ts';
import type { Cells, Height } from './ground.ts';
import { drape, resample, strip, terrainSurface } from './ground.ts';
import { simplifyLine } from './routes.ts';
import type { ParkPlan } from './plan.ts';
import { parkTree } from './trees.ts';

/**
 * A park's geometry at one level of detail, in city space (z up, metres),
 * for a building tile's batch to take as it is. Every level has the same
 * trees in the same places and the same lights; nearer levels add sides,
 * then furniture, then people:
 *
 * - `lowest`: the ground, main paths (none in a wood), and a three-sided crown per tree.
 * - `low`: finer ground, every path, crowns with more sides, kiosks and lamps as far lamps.
 * - `medium`: trunks, benches, fountains, people.
 * - `full`: all of it as modelled, bike racks, path kerbs.
 */
export function buildPark(plan: ParkPlan, detail: Detail): AssetBuild {
  return atDetail(detail, () => build(plan));
}

/** Ground cells, metres, per level, when the site has no terrain grid to follow. */
const GROUND_STEP = [4, 6, 10, 20] as const;
/**
 * Per level of a park, the terrain levels that can be drawn under it (the
 * terrain picks its own by distance to each chunk: see TERRAIN_DETAIL_FROM):
 * the lawn is cut on the finest one's grid and kept over all of them. The
 * lowest level is cut on the coarsest grid alone, to stay in budget: so far
 * off, the terrain's mostly that level too, and the lawn floats highest.
 */
const UNDER: readonly (readonly number[])[] = [[0], [0], [1, 2], [3]];
/** Lawn over the terrain, metres per level: further off, the terrain's coarser and the lawn floats more. */
const GROUND_LIFT = [0.06, 0.08, 0.16, 0.35] as const;
/** Path points apart, metres per level. */
const PATH_STEP = [2.5, 3, 6, 12] as const;
/** How far a path's line may be straightened per level, metres: its smoothed curves cost a row of vertices per point. */
const PATH_SIMPLIFY = [0, 0.05, 0.15, 0.4] as const;

const FOREST_FLOOR = 0x1e2516;
const SLAB: Paint = { color: scale(srgb(0x4c4842), 0.8) };
const EDGE: Paint = { color: scale(srgb(0x6e6a63), 0.8) };
const PATH: Paint = { color: scale(srgb(0x655b4c), 0.8) };
const ROUND: Paint = { color: scale(srgb(0x57524a), 0.8) };

/** The grid the ground is cut on at a level, and the height it's laid at. */
function groundFor(plan: ParkPlan, level: number): { cells: Cells | number; height: Height } {
  const grid = plan.terrain;
  if (grid === undefined) {
    return { cells: GROUND_STEP[level] ?? 20, height: plan.heightAt };
  }
  const under = (UNDER[level] ?? [0]).filter((l) => l < grid.steps.length);
  const finest = under[0] ?? 0;
  return {
    cells: { x0: grid.x0, y0: grid.y0, step: grid.spacing * (grid.steps[finest] ?? 1) },
    height: terrainSurface(plan.heightAt, grid, under),
  };
}

function build(plan: ParkPlan): AssetBuild {
  const level = detailNow();
  const parts = new Parts();
  const { cells, height } = groundFor(plan, level);
  const lift = GROUND_LIFT[level] ?? 0.35;

  // The ground: paved for a square, grass (or leaf litter in a wood) otherwise.
  const ground = new MeshData();
  if (plan.style === 'square') {
    drape(ground, plan.ring, cells, height, lift + 0.04, SLAB);
    parts.add('paving', ground);
    if (level <= 1) {
      // A lighter kerb just inside the outline.
      const kerb = new MeshData();
      const inner = polygon.inset(plan.ring, 0.2);
      strip(kerb, [...inner, inner[0] ?? [0, 0]], 0.35, height, lift + 0.08, EDGE);
      parts.add('stone', kerb);
    }
  } else if (plan.style === 'wooded') {
    drape(ground, plan.ring, cells, height, lift, { color: scale(srgb(FOREST_FLOOR), 0.9) });
    parts.add('stone', ground);
  }
  // Any other park's grass is the terrain's own: the lawn mask paints it in the ground's
  // material, as the landscape's meadow (lawn-mask.ts), so it takes no geometry here.

  // Paths and rounds, just above the lawn.
  const paving = new MeshData();
  const pathLift = lift + 0.05;
  for (const path of plan.paths) {
    // From the lowest level's distance, only main paths show, and not even those under a wood's canopy.
    if (level >= 3 && (!path.main || plan.style === 'wooded')) {
      continue;
    }
    const tolerance = PATH_SIMPLIFY[level] ?? 0.6;
    // The first and last segments stay: a path's ends are squared off where it meets the
    // outline, and turning them would push a corner over it.
    const line =
      tolerance > 0 && path.line.length > 4
        ? [
            path.line[0] ?? [0, 0],
            ...simplifyLine(path.line.slice(1, -1), tolerance),
            path.line[path.line.length - 1] ?? [0, 0],
          ]
        : path.line;
    strip(paving, resample(line, PATH_STEP[level] ?? 12), path.width, height, pathLift, PATH);
  }
  for (const round of plan.rounds) {
    const n = level === 0 ? 24 : level === 1 ? 16 : 10;
    const disc: Vec2[] = polygon.circle(round.r, n).map(([x, y]) => [x + round.x, y + round.y]);
    drape(paving, disc, cells, height, pathLift + 0.02, ROUND);
  }
  if (paving.vertexCount > 0) {
    parts.add('paving', paving);
  }

  for (const t of plan.trees) {
    parts.include(parkTree(t.spec), place(t.x, t.y, t.z));
  }
  for (const round of plan.rounds) {
    if (round.fountain && level <= 2) {
      parts.include(
        fountain(Math.min(3, round.r - 2)),
        place(round.x, round.y, height(round.x, round.y) + pathLift),
      );
    }
  }
  if (level <= 2) {
    for (const k of plan.kiosks) {
      parts.include(kiosk(k.seed), place(k.x, k.y, k.z, k.turn));
    }
    for (const lamp of plan.lamps) {
      parts.include(streetLamp(lamp.seed, 'lantern', level >= 1), place(lamp.x, lamp.y, lamp.z));
    }
  }
  if (level <= 1) {
    for (const b of plan.benches) {
      parts.include(bench(), place(b.x, b.y, b.z + pathLift * 0.5, b.turn));
    }
    for (const p of plan.people) {
      parts.include(
        // People are drawn at the park's own level (full or medium here).
        figure(new Random(p.seed), p.umbrella, level),
        place(p.x, p.y, p.z + pathLift * 0.5, p.turn),
      );
    }
  }
  if (level === 0) {
    for (const r of plan.racks) {
      parts.include(bikeRack(r.seed), place(r.x, r.y, r.z, r.turn));
    }
  }
  return { parts: parts.meshes, lights: plan.lights };
}
