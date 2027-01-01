import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import { detailLevel } from '../kit/detail.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { faceNormal, MeshData } from '../kit/mesh.ts';
import { mixColor, scale, srgb } from '../palette.ts';
import { Random } from '../random.ts';
import type { TreeSetting, TreeSpecies } from './tree-forms.ts';
import { FORMS, HEIGHTS, MIX, TREE_SETTINGS } from './tree-forms.ts';

export type { TreeSetting, TreeSpecies } from './tree-forms.ts';
export { TREE_SETTINGS, TREE_SPECIES } from './tree-forms.ts';

/**
 * Procedural trees of a Northern European city: the same models in parks,
 * squares, along streets and on open ground, merged into the building tiles
 * so they ride the same detail levels.
 *
 * A tree is a `TreeSpec` (species, height, seed). Everything else (lean,
 * crown lobes, branches, colours) is drawn from the seed up front, before
 * any level is consulted, so a spec gives the same tree at every level and
 * on every thread. Each level keeps the crown's height and its place:
 *
 * - `full` (to 100 m): a tapering trunk, branches to the crown's lobes,
 *   lumpy lobes with soft normals; a spruce's tiers of star-cut skirts.
 * - `medium` (to 400 m): the trunk and the same lobes, cut to octahedra.
 * - `low` (to 1200 m): a three-sided trunk and one six-sided crown, 24 tris at most.
 * - `lowest`: a four-sided kite from the trunk's foot to the crown's top, 8 tris.
 *
 * The far levels (`low`, `lowest`) flare the crown a little wider and lift
 * its green, so trees read at district height through size and contrast.
 *
 * Trunk at the origin, z up, metres. The trunk starts 0.4 m below 0 so a
 * tree stood on a slope shows no gap. No lights: an uplight belongs to the
 * planter or park that holds the tree.
 */

export interface TreeSpec {
  readonly species: TreeSpecies;
  /** Metres from the ground to the crown's top. */
  readonly height: number;
  /** Lean, crown shape and colours. */
  readonly seed: number;
  /**
   * Share of the crown in leaf: 1 (the default) summer, down to 0 for a bare
   * winter tree of branches and twigs. Draws nothing, so a spec keeps its
   * shape whatever its foliage.
   */
  readonly foliage?: number;
}

/** A tree stood in the city: `z` is the ground at the trunk's foot. */
export interface PlantedTree extends TreeSpec {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface TreeSize {
  readonly height: number;
  /** Widest reach of the crown from the trunk, metres. */
  readonly crownRadius: number;
  /** Height of the crown's lowest leaves. */
  readonly crownBase: number;
  /** At the foot. */
  readonly trunkRadius: number;
}

/** Per setting, the tallest tree and widest crown radius `pickTree` can give, metres. */
export const TREE_LIMITS: Readonly<
  Record<TreeSetting, { readonly maxHeight: number; readonly maxCrownRadius: number }>
> = Object.fromEntries(
  TREE_SETTINGS.map((setting) => {
    const [, top] = HEIGHTS[setting];
    const reach = Math.max(...MIX[setting].map(([species]) => FORMS[species].reach[1]));
    return [setting, { maxHeight: top, maxCrownRadius: top * reach }];
  }),
) as Record<TreeSetting, { maxHeight: number; maxCrownRadius: number }>;

/**
 * A tree for a setting: species by the setting's mix, height in its range.
 * Draws exactly 3 numbers from `random`, whatever it picks. A winter share of
 * the broadleaves come bare or thinning, decided by the tree's own seed.
 */
export function pickTree(random: Random, setting: TreeSetting): TreeSpec {
  const mix = MIX[setting];
  const total = mix.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random.float() * total;
  let species: TreeSpecies = mix[0]?.[0] ?? 'linden';
  for (const [name, weight] of mix) {
    species = name;
    roll -= weight;
    if (roll < 0) {
      break;
    }
  }
  const [low, high] = HEIGHTS[setting];
  const height = low + (high - low) * random.float() ** FORMS[species].stature;
  const seed = random.int(1, 0x7fffffff);
  const foliage = winterFoliage(species, seed);
  return foliage === 1 ? { species, height, seed } : { species, height, seed, foliage };
}

/** Share of broadleaves left bare in winter, and share thinning. */
const BARE = 0.08;
const THIN = 0.18;

/** A tree's foliage from its seed alone: bare, thinning (0.4 to 0.65), or 1. Conifers keep theirs. */
function winterFoliage(species: TreeSpecies, seed: number): number {
  if (species === 'pine' || species === 'spruce') {
    return 1;
  }
  const roll = (Math.imul(seed, 2654435761) >>> 0) / 4294967296;
  if (roll < BARE) {
    return 0;
  }
  return roll < BARE + THIN ? 0.4 + ((roll - BARE) / THIN) * 0.25 : 1;
}

/** The tree's size without building it: for spacing and clearances. */
export function treeSize(spec: TreeSpec): TreeSize {
  return proportions(spec, new Random(spec.seed));
}

/** The first draws of every tree's stream: its proportions. */
function proportions(spec: TreeSpec, random: Random): TreeSize {
  const form = FORMS[spec.species];
  const h = spec.height;
  return {
    height: h,
    crownRadius: h * random.range(form.reach[0], form.reach[1]),
    crownBase: h * random.range(form.base[0], form.base[1]),
    trunkRadius: Math.max(0.08, h * form.trunk * random.range(0.85, 1.15)),
  };
}

/** Trees at their spots, merged into `builder`; inside `atDetail` they build at its level. */
export function plantTrees(builder: AssetBuilder, trees: readonly PlantedTree[]): void {
  for (const t of trees) {
    builder.include(tree(t), place(t.x, t.y, t.z));
  }
}

// ---- Plan: every random draw, before any level is looked at ------------

interface Lobe {
  /** The core mass that fills a dense crown, rather than a lobe on its surface. */
  readonly core: boolean;
  readonly centre: Vec3;
  readonly radii: Vec3;
  readonly turn: number;
  readonly seed: number;
  readonly color: Vec3;
}

interface Branch {
  readonly path: readonly Vec3[];
  readonly radius: number;
  /** For its twigs, so a bare tree draws nothing from the plan's stream. */
  readonly seed: number;
}

interface Tier {
  readonly z: number;
  readonly top: number;
  readonly radius: number;
  readonly turn: number;
  readonly color: Vec3;
}

interface Plan {
  readonly size: TreeSize;
  readonly conifer: boolean;
  readonly yaw: number;
  /** Trunk centreline from below the ground to its top, with a radius and colour at each point. */
  readonly trunk: readonly Vec3[];
  readonly trunkRadii: readonly number[];
  readonly trunkColors: readonly Vec3[];
  readonly branches: readonly Branch[];
  readonly lobes: readonly Lobe[];
  readonly tiers: readonly Tier[];
  /** The crown's mean colour, for the coarse levels. */
  readonly leaf: Vec3;
  readonly bark: Vec3;
  /** Height of the crown's widest ring, for the coarse levels. */
  readonly waist: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

function plan(spec: TreeSpec): Plan {
  const random = new Random(spec.seed);
  const size = proportions(spec, random);
  const form = FORMS[spec.species];
  const { height: h, crownRadius: R, crownBase: cb, trunkRadius: tr } = size;
  const yaw = random.range(0, Math.PI * 2);
  const tint = random.range(0.88, 1.12);
  const leaf = scale(srgb(random.pick(form.leaves)), tint);
  const bark = scale(srgb(form.bark), random.range(0.85, 1.1));
  const lean = random.range(0, h * 0.03);
  const leanAt = random.range(0, Math.PI * 2);
  const lx = Math.cos(leanAt) * lean;
  const ly = Math.sin(leanAt) * lean;
  const crownH = h - cb;
  const conifer = spec.species === 'spruce';

  // Trunk: up into the crown, bending with the lean.
  const trunkTop = conifer
    ? h * 0.92
    : spec.species === 'pine'
      ? cb + crownH * 0.45
      : cb + crownH * 0.5;
  const trunk: Vec3[] = [];
  const trunkRadii: number[] = [];
  const trunkColors: Vec3[] = [];
  const steps = spec.species === 'birch' ? 7 : 4;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const z = -0.4 + (trunkTop + 0.4) * t;
    const bend = t * t;
    trunk.push([lx * bend + random.range(-0.04, 0.04) * h * t, ly * bend, z]);
    trunkRadii.push(tr * (1 - t * (conifer ? 0.85 : 0.6)) * (i === 0 ? 1.15 : 1));
    if (spec.species === 'birch') {
      // White bark, dark bands, a dark foot.
      const dark = i === 0 || (i > 1 && random.chance(0.4));
      trunkColors.push(dark ? scale(bark, 0.28) : bark);
    } else if (spec.species === 'pine') {
      // Grey-brown below, warm orange high up.
      trunkColors.push(mixColor(scale(srgb(0x3a3028), 0.9), bark, smooth(t * 1.4 - 0.3)));
    } else {
      trunkColors.push(scale(bark, 0.8 + 0.25 * t));
    }
  }
  const top = trunk.at(-1) ?? [0, 0, trunkTop];

  const lobes: Lobe[] = [];
  const branches: Branch[] = [];
  const tiers: Tier[] = [];
  let waist: number;

  if (conifer) {
    const count = Math.max(5, Math.round(crownH / 1.6));
    for (let i = 0; i < count; i++) {
      const t0 = i / count;
      const z = cb + crownH * t0 * 0.92;
      const share = 1 - t0;
      tiers.push({
        z,
        top: Math.min(h, z + crownH * random.range(0.2, 0.26)),
        radius: R * share ** 0.85 * random.range(0.88, 1.04),
        turn: random.range(0, Math.PI),
        color: scale(leaf, 0.82 + 0.25 * t0 + random.range(-0.04, 0.04)),
      });
    }
    waist = cb + crownH * 0.08;
  } else {
    const shape = LOBES[spec.species];
    const count = random.int(shape.count[0], shape.count[1]);
    const cz = cb + crownH * shape.centre;
    const above = h - cz;
    const below = cz - cb;
    // A core mass fills the crown, so no sky shows through its middle;
    // birch and rowan stay open, their branches showing between lobes.
    const coreUp = Math.min(above, below) * 0.75;
    const core: Lobe = {
      core: true,
      centre: [lx, ly, cz],
      radii: [R * 0.7, R * 0.7, coreUp],
      turn: random.range(0, Math.PI * 2),
      seed: random.int(1, 1 << 30),
      color: scale(leaf, 0.82),
    };
    if (shape.core) {
      lobes.push(core);
    }
    // Smaller lobes round the envelope (a superellipse egg, widest at cz)
    // on a golden spiral from the top down to `shape.low`.
    for (let i = 0; i < count; i++) {
      const v = 1 - ((i + 0.5) / count) * (1 - shape.low);
      const angle = yaw + i * GOLDEN + random.range(-0.25, 0.25);
      const ring = (1 - Math.min(1, Math.abs(v)) ** shape.squash) ** (1 / shape.squash);
      const r = R * shape.size * random.range(0.85, 1.12);
      const rz = r * shape.tall * random.range(0.9, 1.1);
      const out = Math.max(0, R * ring - r * 1.1);
      const z = v > 0 ? cz + v * above - rz * 0.6 * v : cz + v * below - rz * 0.4 * v;
      const centre: Vec3 = [
        lx + Math.cos(angle) * out,
        ly + Math.sin(angle) * out,
        Math.min(z - shape.droop * r * (1 - Math.abs(v)), h - rz * 1.25),
      ];
      const up = (centre[2] - cb) / crownH;
      lobes.push({
        core: false,
        centre,
        radii: [r, r * random.range(0.85, 1), rz],
        turn: random.range(0, Math.PI * 2),
        seed: random.int(1, 1 << 30),
        color: scale(leaf, 0.78 + 0.32 * up + random.range(-0.06, 0.06)),
      });
      // A branch from the trunk most of the way to the lobe.
      const from = Math.min(top[2], cb + crownH * random.range(0.02, 0.25));
      const start: Vec3 = [lx * 0.5, ly * 0.5, from];
      const end: Vec3 = [
        start[0] + (centre[0] - start[0]) * 0.85,
        start[1] + (centre[1] - start[1]) * 0.85,
        start[2] + (centre[2] - start[2]) * 0.8,
      ];
      const mid: Vec3 = [
        (start[0] + end[0]) / 2 + random.range(-0.3, 0.3),
        (start[1] + end[1]) / 2 + random.range(-0.3, 0.3),
        (start[2] + end[2]) / 2 + (shape.droop > 0 ? -0.2 : 0.25) * r,
      ];
      branches.push({
        path: [start, mid, end],
        radius: tr * random.range(0.3, 0.45),
        seed: lobes.at(-1)?.seed ?? i,
      });
    }
    waist = cb + crownH * shape.centre;
  }

  return {
    size,
    conifer,
    yaw,
    trunk,
    trunkRadii,
    trunkColors,
    branches,
    lobes,
    tiers,
    // The coarse levels' one crown greys toward bark as the leaves thin.
    leaf: mixColor(scale(leaf, 0.95), scale(bark, 0.6), (1 - foliageOf(spec)) * 0.6),
    bark,
    waist,
  };
}

interface LobeShape {
  readonly count: readonly [number, number];
  /** Lobe radius over the crown radius. */
  readonly size: number;
  /** Lobe height over its width. */
  readonly tall: number;
  /** Height of the crown's widest point, 0 to 1 up the crown. */
  readonly centre: number;
  /** Lowest lobe on the envelope, -1 (its bottom) to 1 (its top). */
  readonly low: number;
  /** How far lobes round the sides hang, over their radius. */
  readonly droop: number;
  /** A dense crown with a core mass, rather than an open one. */
  readonly core: boolean;
  /** Envelope exponent: 2 an ellipse, higher squarer, lower pointier. */
  readonly squash: number;
}

const LOBES: Readonly<Record<Exclude<TreeSpecies, 'spruce'>, LobeShape>> = {
  birch: {
    count: [10, 12],
    size: 0.4,
    tall: 1.4,
    centre: 0.4,
    low: -0.75,
    squash: 1.7,
    droop: 0.5,
    core: false,
  },
  pine: {
    count: [6, 8],
    size: 0.42,
    tall: 0.62,
    centre: 0.55,
    low: -0.45,
    squash: 3,
    droop: 0,
    core: true,
  },
  oak: {
    count: [10, 12],
    size: 0.4,
    tall: 0.8,
    centre: 0.4,
    low: -0.6,
    squash: 2.6,
    droop: 0,
    core: true,
  },
  linden: {
    count: [10, 12],
    size: 0.4,
    tall: 1.05,
    centre: 0.36,
    low: -0.7,
    squash: 1.5,
    droop: 0,
    core: true,
  },
  maple: {
    count: [10, 12],
    size: 0.42,
    tall: 0.95,
    centre: 0.46,
    low: -0.65,
    squash: 2.2,
    droop: 0,
    core: true,
  },
  alder: {
    count: [8, 10],
    size: 0.42,
    tall: 1.05,
    centre: 0.3,
    low: -0.8,
    squash: 1.2,
    droop: 0.15,
    core: true,
  },
  rowan: {
    count: [7, 9],
    size: 0.42,
    tall: 0.9,
    centre: 0.5,
    low: -0.55,
    squash: 2,
    droop: 0,
    core: false,
  },
};

/** The spec's foliage, 0 to 1; pines and spruces keep their needles. */
function foliageOf(spec: TreeSpec): number {
  if (spec.species === 'pine' || spec.species === 'spruce') {
    return 1;
  }
  const foliage = Math.min(1, Math.max(0, spec.foliage ?? 1));
  return foliage < BARE_BELOW ? 0 : foliage;
}

/** Whether a lobe is still in leaf: the core goes first, then lobes by their seed. */
function keepsLobe(lobe: Lobe, foliage: number): boolean {
  return lobe.core ? foliage >= 0.7 : (lobe.seed % 997) / 997 < foliage;
}

/** Below this foliage a tree is bare: no crown at any level. */
const BARE_BELOW = 0.2;

/** How much smaller a thinning crown's leaves are than a full one's, 0.6 to 1. */
function leafShrink(foliage: number): number {
  return 0.6 + 0.4 * foliage;
}

/** A thinning crown's lobe: smaller, so branches show through. */
function thinLobe(lobe: Lobe, foliage: number): Lobe {
  const k = leafShrink(foliage);
  return { ...lobe, radii: [lobe.radii[0] * k, lobe.radii[1] * k, lobe.radii[2] * k] };
}

/** Two or three twigs forking out and up from a branch's end, for a bare or thin crown. */
function twigs(mesh: MeshData, branch: Branch, p: Plan): void {
  const random = new Random(branch.seed);
  const [start, , end] = branch.path;
  if (start === undefined || end === undefined) {
    return;
  }
  const heading = Math.atan2(end[1] - start[1], end[0] - start[0]);
  const count = random.int(2, 3);
  for (let k = 0; k < count; k++) {
    const turn = heading + (k - (count - 1) / 2) * 0.7 + random.range(-0.2, 0.2);
    const length = p.size.crownRadius * random.range(0.22, 0.34);
    const rise = random.range(0.35, 0.8);
    const tip: Vec3 = [
      end[0] + Math.cos(turn) * length,
      end[1] + Math.sin(turn) * length,
      Math.min(p.size.height - 0.2, end[2] + length * rise),
    ];
    const mid: Vec3 = [
      (end[0] + tip[0]) / 2 + random.range(-0.15, 0.15),
      (end[1] + tip[1]) / 2 + random.range(-0.15, 0.15),
      (end[2] + tip[2]) / 2 + length * 0.12,
    ];
    const r = branch.radius;
    stem(mesh, [end, mid, tip], [r * 0.45, r * 0.28, r * 0.1], [p.bark, p.bark, p.bark], 3, 0);
  }
}

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

// ---- Build ---------------------------------------------------------------

/** One tree at the current level (see the file's note). Trunk and branches are `stone`, leaves `roof`. */
export function tree(spec: TreeSpec): AssetBuild {
  const p = plan(spec);
  const level = detailLevel();
  const wood = new MeshData();
  const leaves = new MeshData();
  const foliage = foliageOf(spec);
  if (level >= 2) {
    // A bare tree draws no crown at any level, only its trunk, so it never fills in with distance.
    const bare = foliage < BARE_BELOW;
    if (level === 2 || bare) {
      stem(
        wood,
        [p.trunk[0] ?? [0, 0, -0.4], p.trunk.at(-1) ?? [0, 0, 1]],
        [p.size.trunkRadius, p.size.trunkRadius * 0.6],
        [p.bark, p.bark],
        3,
        p.yaw,
      );
    }
    if (!bare) {
      // A thin crown is as much smaller as the near levels' lobes are.
      const k = leafShrink(foliage);
      const far = k < 1 ? { ...p, size: { ...p.size, crownRadius: p.size.crownRadius * k } } : p;
      if (level >= 3) {
        kite(leaves, far);
      } else {
        crown(leaves, far);
      }
    }
  } else if (p.conifer) {
    trunk(wood, p, level);
    const tiers = level === 0 ? p.tiers : thin(p.tiers, 4);
    for (const tier of tiers) {
      skirt(leaves, tier, p, level === 0 ? 7 : 5);
    }
  } else {
    trunk(wood, p, level);
    if (level === 0) {
      // In leaf, every other branch shows between the lobes; thinning, all of them.
      const shown = foliage < 1 ? p.branches : p.branches.filter((_, i) => i % 2 === 0);
      for (const branch of shown) {
        stem(
          wood,
          branch.path,
          [branch.radius, branch.radius * 0.75, branch.radius * 0.4],
          [p.bark, p.bark, p.bark],
          4,
          0,
        );
      }
      if (foliage < 0.35) {
        for (const branch of p.branches) {
          twigs(wood, branch, p);
        }
      }
    }
    for (const lobe of p.lobes) {
      if (keepsLobe(lobe, foliage)) {
        blob(leaves, foliage < 1 ? thinLobe(lobe, foliage) : lobe, p, level === 0);
      }
    }
  }
  const b = new AssetBuilder();
  if (wood.vertexCount > 0) {
    if (level < 3) {
      footShade(wood);
    }
    b.add('stone', wood);
  }
  if (leaves.vertexCount > 0) {
    if (spec.species !== 'pine' && spec.species !== 'spruce') {
      lateLeaves(leaves.colors);
    }
    b.add('roof', leaves);
  }
  return b.build();
}

/** A trunk's contact band is this many times shorter than a wall's (see occlusion-look.ts). */
const TRUNK_TIGHT = 3;

/**
 * The trunk's foot meets the ground: the same baked height a wall has (see bakeOcclusion),
 * stretched so the darkening reaches under a metre up. Nothing is said of the crown: the
 * sun's own shadow already covers the ground beneath it.
 */
function footShade(wood: MeshData): void {
  for (let v = 0; v < wood.vertexCount; v++) {
    const up = Math.max(0, wood.positions[v * 3 + 2] ?? 0) * TRUNK_TIGHT + 1;
    // The head band gets the same height, for a second, softer share of the same darkening:
    // bark is dark, and one band alone is lost on it.
    wood.occ.push(up, up);
  }
}

/** Broadleaves' brightness over the species' own greens, and how far they go toward grey. */
const LATE_LEAF = 1.1;
const LATE_GREY = 0.4;

/**
 * A late-autumn crown: lighter and greyer-olive than the summer green, so
 * under sodium light it reads as a muted mass rather than a lit green one.
 * Edits linear RGB triples in place.
 */
function lateLeaves(colors: number[]): void {
  for (let i = 0; i + 2 < colors.length; i += 3) {
    const r = colors[i] ?? 0;
    const g = colors[i + 1] ?? 0;
    const b = colors[i + 2] ?? 0;
    const y = luma([r, g, b]);
    colors[i] = (r + (y - r) * LATE_GREY) * LATE_LEAF;
    colors[i + 1] = (g + (y - g) * LATE_GREY) * LATE_LEAF;
    colors[i + 2] = (b + (y - b) * LATE_GREY) * LATE_LEAF;
  }
}

/** The trunk: as planned near, from 3 of its points with 4 sides at medium. */
function trunk(wood: MeshData, p: Plan, level: number): void {
  if (level === 0) {
    stem(wood, p.trunk, p.trunkRadii, p.trunkColors, 6, p.yaw);
    return;
  }
  const keep = [0, Math.floor(p.trunk.length / 2), p.trunk.length - 1];
  const pick = <T>(list: readonly T[]): T[] =>
    keep.map((i) => list[i]).filter((x) => x !== undefined);
  stem(wood, pick(p.trunk), pick(p.trunkRadii), pick(p.trunkColors), 4, p.yaw);
}

/** `n` of the tiers, spread evenly, each grown to cover the ones it stands for. */
function thin(tiers: readonly Tier[], n: number): Tier[] {
  const out: Tier[] = [];
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * tiers.length) / n);
    const to = Math.floor(((i + 1) * tiers.length) / n) - 1;
    const a = tiers[from];
    const b = tiers[to];
    if (a !== undefined && b !== undefined) {
      out.push({ ...a, top: Math.max(a.top, b.top) });
    }
  }
  return out;
}

function paint(color: Vec3): Paint {
  return { color };
}

/** A tapering tube along `path`, closed at neither end (the ground and the crown hide them). */
function stem(
  mesh: MeshData,
  path: readonly Vec3[],
  radii: readonly number[],
  colors: readonly Vec3[],
  sides: number,
  turn: number,
): void {
  const rings: { p: Vec3; n: Vec3[] }[] = [];
  for (let i = 0; i < path.length; i++) {
    const c = path[i] ?? [0, 0, 0];
    const a = path[Math.max(0, i - 1)] ?? c;
    const b = path[Math.min(path.length - 1, i + 1)] ?? c;
    const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const ref: Vec3 = Math.abs(t[2]) > 0.9 ? [Math.cos(turn), Math.sin(turn), 0] : [0, 0, 1];
    const u = unit(cross(ref, t));
    const v = cross(t, u);
    const dirs: Vec3[] = [];
    for (let s = 0; s < sides; s++) {
      const angle = (s / sides) * Math.PI * 2;
      const cs = Math.cos(angle);
      const sn = Math.sin(angle);
      dirs.push([u[0] * cs + v[0] * sn, u[1] * cs + v[1] * sn, u[2] * cs + v[2] * sn]);
    }
    rings.push({ p: c, n: dirs });
  }
  const at = (i: number, s: number): Vec3 => {
    const ring = rings[i];
    const r = radii[i] ?? 0.1;
    const d = ring?.n[s % sides] ?? [1, 0, 0];
    const c = ring?.p ?? [0, 0, 0];
    return [c[0] + d[0] * r, c[1] + d[1] * r, c[2] + d[2] * r];
  };
  for (let i = 0; i + 1 < rings.length; i++) {
    const ca = paint(colors[i] ?? [0.1, 0.1, 0.1]);
    const cb = paint(colors[i + 1] ?? ca.color);
    for (let s = 0; s < sides; s++) {
      const na = rings[i]?.n[s] ?? [1, 0, 0];
      const nb = rings[i]?.n[(s + 1) % sides] ?? na;
      const nc = rings[i + 1]?.n[(s + 1) % sides] ?? nb;
      const nd = rings[i + 1]?.n[s] ?? na;
      mesh.vertex(at(i, s), na, [s, i], ca);
      mesh.vertex(at(i, s + 1), nb, [s + 1, i], ca);
      mesh.vertex(at(i + 1, s + 1), nc, [s + 1, i + 1], cb);
      mesh.vertex(at(i, s), na, [s, i], ca);
      mesh.vertex(at(i + 1, s + 1), nc, [s + 1, i + 1], cb);
      mesh.vertex(at(i + 1, s), nd, [s, i + 1], cb);
    }
  }
}

/** Unit directions of an icosahedron's corners, and its faces. */
const ICO = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const v: Vec3[] = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1],
  ].map(([x, y, z]) => unit([x ?? 0, -(z ?? 0), y ?? 0]));
  const f: readonly (readonly [number, number, number])[] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];
  return { v, f };
})();

/** An octahedron's corners and faces. */
const OCT = {
  v: [
    [1, 0, 0],
    [0, 1, 0],
    [-1, 0, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as Vec3[],
  f: [
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4],
    [1, 0, 5],
    [2, 1, 5],
    [3, 2, 5],
    [0, 3, 5],
  ] as (readonly [number, number, number])[],
};

/**
 * A crown lobe: a lumpy ellipsoid (icosahedron near, octahedron further),
 * normals bent out from the crown's middle so the crown shades as one mass.
 */
function blob(mesh: MeshData, lobe: Lobe, p: Plan, fine: boolean): void {
  const shape = fine ? ICO : OCT;
  const jitter = new Random(lobe.seed);
  const bumps = ICO.v.map(() => jitter.range(0.82, 1.12));
  const cos = Math.cos(lobe.turn);
  const sin = Math.sin(lobe.turn);
  const middle: Vec3 = [0, 0, p.waist];
  // Grown to cover about what a sphere of the lobe's size would: a
  // polyhedron's corners touch the sphere but its faces fall inside.
  const grow = fine ? 1.08 : 1.25;
  const corners = shape.v.map((d, i): Vec3 => {
    const k = (fine ? (bumps[i] ?? 1) : 1) * grow;
    const x = d[0] * lobe.radii[0] * k;
    const y = d[1] * lobe.radii[1] * k;
    return [
      lobe.centre[0] + x * cos - y * sin,
      lobe.centre[1] + x * sin + y * cos,
      lobe.centre[2] + d[2] * lobe.radii[2] * k,
    ];
  });
  for (const [a, b, c] of shape.f) {
    softTri(mesh, corners[a], corners[b], corners[c], middle, lobe.color, 0.65);
  }
}

/**
 * A spruce tier: a star-cut skirt from the trunk at `top` out and down to
 * its rim, and its underside back in to the trunk.
 */
function skirt(mesh: MeshData, tier: Tier, p: Plan, sides: number): void {
  const n = sides * 2;
  const apex: Vec3 = [0, 0, tier.top];
  const under: Vec3 = [0, 0, tier.z + (tier.top - tier.z) * 0.35];
  const rim: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const a = tier.turn + (i / n) * Math.PI * 2;
    const r = i % 2 === 1 ? tier.radius * 0.72 : tier.radius;
    // Tips droop below the notches.
    const z = tier.z - (i % 2 === 0 ? 0.25 : 0);
    rim.push([Math.cos(a) * r, Math.sin(a) * r, z]);
  }
  const middle: Vec3 = [0, 0, p.waist];
  const below = scale(tier.color, 0.6);
  for (let i = 0; i < n; i++) {
    const a = rim[i] ?? apex;
    const b = rim[(i + 1) % n] ?? apex;
    softTri(mesh, a, b, apex, middle, tier.color, 0.5);
    softTri(mesh, b, a, under, middle, below, 0.3);
  }
}

/**
 * The whole crown as one shape: for a spruce a six-sided cone over a shallow
 * underside; for the rest five sides from a point under the crown out to
 * its widest ring, in to a flat top at full height (18 triangles).
 */
function crown(mesh: MeshData, p: Plan): void {
  const { height: h, crownRadius: R, crownBase: cb } = p.size;
  const sides = p.conifer ? 6 : 5;
  const ringAt = (z: number, r: number): Vec3[] =>
    Array.from({ length: sides }, (_, i): Vec3 => {
      const a = p.yaw + (i / sides) * Math.PI * 2;
      return [Math.cos(a) * r, Math.sin(a) * r, z];
    });
  const ring = ringAt(p.waist, R * FAR_FLARE.low);
  const middle: Vec3 = [0, 0, p.waist];
  const leaf = farLeaf(p);
  const under = scale(leaf, 0.9);
  if (p.conifer) {
    const top: Vec3 = [0, 0, h];
    const bottom: Vec3 = [0, 0, p.waist + (h - p.waist) * 0.1];
    for (let i = 0; i < sides; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % sides];
      softTri(mesh, a, b, top, middle, leaf, 0.5);
      softTri(mesh, b, a, bottom, middle, under, 0.5);
    }
    return;
  }
  const crest = ringAt(h, R * FAR_FLARE.low * 0.55);
  const bottom: Vec3 = [0, 0, cb];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    softTri(mesh, ring[j], ring[i], bottom, middle, under, 0.5);
    softTri(mesh, ring[i], ring[j], crest[j], middle, leaf, 0.5);
    softTri(mesh, ring[i], crest[j], crest[i], middle, leaf, 0.5);
  }
  for (let i = 1; i + 1 < sides; i++) {
    softTri(mesh, crest[0], crest[i], crest[i + 1], middle, scale(leaf, 1.05), 0.5);
  }
}

/**
 * How far the far levels' leaves are lifted toward a fresh mid green. A
 * crown must not turn brighter as the camera backs off, or it reads as more
 * trees than stand there: only a touch, for a coarse crown's missing shading.
 */
const FAR_LIFT = 0.1;

/**
 * The far levels' leaf colour: the crown's own, lifted a little toward a
 * fresh mid green. Conifers stay darker than broadleaves.
 */
function farLeaf(p: Plan): Vec3 {
  const lifted = mixColor(p.leaf, srgb(0x4f7a34), FAR_LIFT);
  // Keep each species' darkness relative to a birch, softened.
  return scale(lifted, Math.min(1.1, Math.sqrt(luma(p.leaf) / BIRCH_LUMA)));
}

function luma(c: Vec3): number {
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

const BIRCH_LUMA = luma(scale(srgb(0x3b4a24), 0.95));

/**
 * How much wider the far crowns are than the near ones: a five-sided ring
 * and a four-point kite cover only part of the round crown they stand for.
 */
const FAR_FLARE = { low: 1.12, lowest: 1.25 } as const;

/**
 * How far a tree's leaves reach at any level, over its crown radius: the
 * far levels' flare. Plant by `crownRadius * TREE_REACH` to keep every
 * level's crown inside a boundary.
 */
export const TREE_REACH: number = Math.max(1, ...Object.values(FAR_FLARE));

/** The farthest level: 8 triangles from the trunk's foot through the crown's widest ring to its top. */
function kite(mesh: MeshData, p: Plan): void {
  const { height: h, crownRadius: R } = p.size;
  const ring: Vec3[] = [];
  for (let i = 0; i < 4; i++) {
    const a = p.yaw + (i / 4) * Math.PI * 2;
    const r = R * FAR_FLARE.lowest;
    ring.push([Math.cos(a) * r, Math.sin(a) * r, p.waist]);
  }
  const top: Vec3 = [0, 0, h];
  const foot: Vec3 = [0, 0, -0.4];
  const middle: Vec3 = [0, 0, p.waist];
  const leaf = farLeaf(p);
  const under = scale(leaf, 0.9);
  for (let i = 0; i < 4; i++) {
    const a = ring[i] ?? top;
    const b = ring[(i + 1) % 4] ?? top;
    softTri(mesh, a, b, top, middle, leaf, 0.5);
    // The lower half is what a view from above at an angle sees most of:
    // leaf-coloured, its normals tipped up so it lights like the crown.
    const n = blend(faceNormal(b, a, foot), [0, 0, 1], 0.35);
    mesh.vertex(b, soft(b, middle, n, 0.5), [0, 0], paint(under));
    mesh.vertex(a, soft(a, middle, n, 0.5), [0, 0], paint(under));
    mesh.vertex(foot, n, [0, 0], paint(under));
  }
}

/** A triangle whose normals lean out from `middle` by `k`, so facets shade as one mass. */
function softTri(
  mesh: MeshData,
  a: Vec3 | undefined,
  b: Vec3 | undefined,
  c: Vec3 | undefined,
  middle: Vec3,
  color: Vec3,
  k: number,
): void {
  if (a === undefined || b === undefined || c === undefined) {
    return;
  }
  const n = faceNormal(a, b, c);
  const pt = paint(color);
  mesh.vertex(a, soft(a, middle, n, k), [a[0], a[2]], pt);
  mesh.vertex(b, soft(b, middle, n, k), [b[0], b[2]], pt);
  mesh.vertex(c, soft(c, middle, n, k), [c[0], c[2]], pt);
}

function soft(p: Vec3, middle: Vec3, n: Vec3, k: number): Vec3 {
  const out = unit([p[0] - middle[0], p[1] - middle[1], (p[2] - middle[2]) * 0.8]);
  return blend(n, out, k);
}

function blend(a: Vec3, b: Vec3, k: number): Vec3 {
  return unit([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
}

function unit(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
