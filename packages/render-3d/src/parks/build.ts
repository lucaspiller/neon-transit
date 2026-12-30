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
import { drape, resample, strip } from './ground.ts';
import type { ParkPlan } from './plan.ts';
import { parkTree } from './trees.ts';

/**
 * A park's geometry at one level of detail, in city space (z up, metres),
 * for a building tile's batch to take as it is. Every level has the same
 * trees in the same places and the same lights; nearer levels add sides,
 * then furniture, then people:
 *
 * - `lowest`: the ground, main paths, and a three-sided crown per tree.
 * - `low`: finer ground, every path, crowns with more sides, kiosks and lamps as far lamps.
 * - `medium`: trunks, benches, fountains, people.
 * - `full`: all of it as modelled, bike racks, path kerbs.
 */
export function buildPark(plan: ParkPlan, detail: Detail): AssetBuild {
  return atDetail(detail, () => build(plan));
}

/** Ground cells, metres, per level: a vertex every few metres so the lawn follows the hills. */
const GROUND_STEP = [4, 6, 10, 20] as const;
/** Lawn over the terrain, metres per level: further off, the terrain's coarser and the lawn floats more. */
const GROUND_LIFT = [0.06, 0.08, 0.16, 0.35] as const;
/** Path points apart, metres per level. */
const PATH_STEP = [2.5, 3, 6, 12] as const;

const LAWN = [0x1c3118, 0x213719, 0x1a2e1c, 0x22341a] as const;
const FOREST_FLOOR = 0x1e2516;
const SLAB: Paint = { color: scale(srgb(0x24252a), 0.7) };
const EDGE: Paint = { color: scale(srgb(0x3c3d42), 0.7) };
const PATH: Paint = { color: scale(srgb(0x34302b), 0.75) };
const ROUND: Paint = { color: scale(srgb(0x2c2b2c), 0.75) };

function build(plan: ParkPlan): AssetBuild {
  const level = detailNow();
  const parts = new Parts();
  const height = plan.heightAt;
  const step = GROUND_STEP[level] ?? 20;
  const lift = GROUND_LIFT[level] ?? 0.35;
  const random = new Random(plan.seed);

  // The ground: paved for a square, grass (or leaf litter in a wood) otherwise.
  const ground = new MeshData();
  if (plan.style === 'square') {
    drape(ground, plan.ring, step, height, lift + 0.04, SLAB);
    parts.add('paving', ground);
    if (level <= 1) {
      // A lighter kerb just inside the outline.
      const kerb = new MeshData();
      const inner = polygon.inset(plan.ring, 0.2);
      strip(kerb, [...inner, inner[0] ?? [0, 0]], 0.35, height, lift + 0.08, EDGE);
      parts.add('stone', kerb);
    }
  } else {
    const tone = plan.style === 'wooded' ? FOREST_FLOOR : random.pick(LAWN);
    drape(ground, plan.ring, step, height, lift, { color: scale(srgb(tone), 0.9) });
    parts.add('stone', ground);
  }

  // Paths and rounds, just above the lawn.
  const paving = new MeshData();
  const pathLift = lift + 0.05;
  for (const path of plan.paths) {
    if (level >= 3 && !path.main) {
      continue;
    }
    strip(paving, resample(path.line, PATH_STEP[level] ?? 12), path.width, height, pathLift, PATH);
  }
  for (const round of plan.rounds) {
    const n = level === 0 ? 24 : level === 1 ? 16 : 10;
    const disc: Vec2[] = polygon.circle(round.r, n).map(([x, y]) => [x + round.x, y + round.y]);
    drape(paving, disc, Math.min(step, 4), height, pathLift + 0.02, ROUND);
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
        figure(new Random(p.seed), p.umbrella),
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
