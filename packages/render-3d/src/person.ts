import type { AssetBuild, MaterialName, Random, Vec3 } from '@neon-transit/assets';
import { MeshData, scale, srgb } from '@neon-transit/assets';
import { Matrix4 } from 'three/webgpu';
import type { Feature, PersonType } from './person-tags.ts';
import { FEATURE, TONE } from './person-tags.ts';
import { buildLevel, WHITE } from './person-build.ts';

/**
 * The city's people, built as die-cast miniatures: a clear outline (a head a
 * little generous, a shoulder line, a coat tapering to the hem, two legs) and
 * no face. Dressed for a Baltic winter night: long coats, parkas, wool hats,
 * scarves and umbrellas, muted coats with the odd bright one, two tones each.
 *
 * The simulation's walkers and street life draw them through crowd.ts: one
 * mesh per type holds all three levels of detail and every optional part,
 * each vertex tagged with what it is (person-build.ts), so one instanced draw
 * per type picks each person's level, colours, hat and gadgets and scissors
 * their legs as they walk. `bakePerson` builds the same people whole for
 * places that merge them into one static mesh (`figure`, `sitter`).
 */

export type { Feature, PersonType } from './person-tags.ts';
export { FEATURE, NECK, PERSON_LEVEL_FROM, PERSON_TYPES, SEAT, TONE } from './person-tags.ts';

/** What a person wears: linear RGB coat and accent, a size and the parts they show. */
export interface Dress {
  readonly coat: Vec3;
  readonly accent: Vec3;
  /** Times the type's build height. */
  readonly scale: number;
  /** FEATURE bits. */
  readonly flags: number;
  /** Skin and hair brightness, times the built colour. */
  readonly skin: number;
  readonly hair: number;
}

// Muted winter coats: charcoal, graphite, camel, navy, bottle green, burgundy, taupe, black,
// slate, olive. The odd bright one: a yellow raincoat, a red coat, an orange parka.
const COATS = [
  0x2b2d31, 0x3a3c42, 0x9a7650, 0x1e2a44, 0x1f3d2e, 0x5e1f2a, 0x6b5f52, 0x18191c, 0x3c4a5c,
  0x4a4a32,
];
const BRIGHT_COATS = [0xe0b020, 0xb3202a, 0xd8641e, 0x2a6ab0];
// Hats, scarves and umbrellas: mostly quiet, a few loud (red, mustard, teal).
const ACCENTS = [
  0xd8cfb8, 0x8a8a88, 0xa82028, 0xc8962a, 0x2a7a7a, 0x9a4422, 0x1e2a44, 0x5e1f2a, 0x1f3d2e,
  0x18191c, 0xe8e4da, 0xc02a2a,
];
const UMBRELLAS = [0x18191c, 0x18191c, 0x18191c, 0x1e2a44, 0x5e1f2a, 0xc02a2a, 0xe0b020, 0xd8d4cc];
const KID_ACCENTS = [0xe0b020, 0xc02a2a, 0x2aa0c0, 0xe86a9a, 0x6ac040];
const DOGS = [0x2a2420, 0x8a6a40, 0xd8c8a8, 0x5a4030, 0x6a6a6a, 0x1a1a1c];

const models = new Map<PersonType, MeshData>();

/** A type's crowd mesh: every level and optional part, tagged (see crowd.ts). */
export function personMesh(type: PersonType): MeshData {
  let mesh = models.get(type);
  if (mesh === undefined) {
    mesh = new MeshData();
    for (let level = 0; level < 3; level++) {
      mesh.append(buildLevel(type, level));
    }
    models.set(type, mesh);
  }
  return mesh;
}

const levelModels = new Map<string, MeshData>();

/** Just `level`'s triangles of a type's crowd mesh, tagged as personMesh's are: for draws that hold one level. */
export function personLevelMesh(type: PersonType, level: number): MeshData {
  const key = `${type}:${String(level)}`;
  let mesh = levelModels.get(key);
  if (mesh === undefined) {
    mesh = buildLevel(type, level);
    levelModels.set(key, mesh);
  }
  return mesh;
}

/** Triangles a person of `type` shows at `level`: with all their parts on, or just those `flags` show. */
export function levelTriangles(type: PersonType, level: number, flags?: number): number {
  const mesh = personMesh(type);
  let n = 0;
  for (let v = 0; v < mesh.vertexCount; v += 3) {
    if (
      mesh.windows[v * 4 + 3] === level &&
      (flags === undefined || shows(flags, mesh.windows[v * 4 + 2] ?? 0))
    ) {
      n++;
    }
  }
  return n;
}

const bit = (feature: Feature): number => 1 << (FEATURE[feature] - 1);

/** Dresses a person of `type`. */
export function dress(type: PersonType, random: Random): Dress {
  const muted = (): Vec3 => scale(srgb(random.pick(COATS)), random.range(0.8, 1.2));
  const bright = (): Vec3 => scale(srgb(random.pick(BRIGHT_COATS)), random.range(0.7, 0.9));
  const accent = (): Vec3 => scale(srgb(random.pick(ACCENTS)), random.range(0.75, 1));
  const on = (feature: Feature, chance: number): number =>
    random.chance(chance) ? bit(feature) : 0;
  const skin = random.range(0.45, 1.2);
  const hair = random.range(0.35, 2.2);
  const gadgets = (): number => on('phone', 0.16) | on('earpiece', 0.1) | on('badge', 0.07);
  /** A hat or hair, and a scarf if there's no hat, so everyone shows a second colour. */
  const head = (beanie: number, brim: number, scarf: number): number => {
    const pick = random.float();
    const hat = pick < beanie ? bit('beanie') : pick < beanie + brim ? bit('brim') : bit('hair');
    const wrap = hat === bit('hair') && !random.chance(0.15) ? bit('scarf') : on('scarf', scarf);
    return hat | wrap;
  };
  switch (type) {
    case 'commuter':
    case 'bag':
      return {
        coat: random.chance(0.05) ? bright() : muted(),
        accent: accent(),
        scale: random.range(0.93, 1.06),
        flags: head(0.3, 0.18, 0.35) | gadgets(),
        skin,
        hair,
      };
    case 'parka': {
      const hood = random.chance(0.45);
      return {
        coat: random.chance(0.14) ? bright() : muted(),
        accent: accent(),
        scale: random.range(0.93, 1.06),
        flags:
          (hood ? bit('hoodUp') : bit('hoodDown') | head(0.4, 0, 0.3)) |
          on('strips', 0.4) |
          gadgets(),
        skin,
        hair,
      };
    }
    case 'umbrella':
    case 'pram':
      return {
        coat: random.chance(0.08) ? bright() : muted(),
        accent:
          type === 'umbrella'
            ? scale(srgb(random.pick(UMBRELLAS)), random.range(0.75, 1))
            : accent(),
        scale: random.range(0.93, 1.06),
        flags:
          head(0.15, 0.08, 0.5) | (type === 'umbrella' ? on('rim', 0.3) : 0) | on('earpiece', 0.08),
        skin,
        hair,
      };
    case 'elder':
      return {
        coat: muted(),
        accent: accent(),
        scale: random.range(0.9, 0.99),
        flags: head(0.3, 0.5, 0.7),
        skin,
        hair: random.range(1.8, 3),
      };
    case 'kid': {
      const hood = random.chance(0.2);
      return {
        coat: random.chance(0.35) ? bright() : muted(),
        accent: scale(srgb(random.pick(KID_ACCENTS)), random.range(0.75, 0.95)),
        scale: random.range(0.88, 1.1),
        flags: (hood ? bit('hoodUp') : bit('beanie') | bit('hoodDown')) | on('strips', 0.5),
        skin,
        hair,
      };
    }
    case 'dog':
      return {
        coat: scale(srgb(random.pick(DOGS)), random.range(0.8, 1.1)),
        accent: scale(srgb(random.pick([0xc02a2a, 0x2a6ab0, 0xe0b020, 0x18191c])), 0.8),
        scale: random.range(0.8, 1.15),
        flags: 0,
        skin,
        hair,
      };
    case 'sitter':
      return {
        coat: random.chance(0.06) ? bright() : muted(),
        accent: accent(),
        scale: random.range(0.93, 1.05),
        flags: head(0.22, 0.1, 0.4) | on('phone', 0.25) | on('earpiece', 0.08),
        skin,
        hair,
      };
  }
}

/** Is part `feature` (a FEATURE number, 0 for always) on for `flags`? */
export function shows(flags: number, feature: number): boolean {
  return feature === 0 || ((flags >> (feature - 1)) & 1) === 1;
}

/**
 * A person built whole, as `dress` would have them, at `level`: what crowd.ts
 * draws, still, for meshes merged into one. Lit parts go to the glow material.
 */
export function bakePerson(type: PersonType, random: Random, level = 0): AssetBuild {
  const look = dress(type, random);
  const source = personMesh(type);
  const paint = new MeshData();
  const glow = new MeshData();
  const s = look.scale;
  const matrix = new Matrix4().makeScale(s, s, s);
  for (let v = 0; v < source.vertexCount; v += 3) {
    const tags = source.windows.slice(v * 4, v * 4 + 4);
    if (tags[3] !== level || !shows(look.flags, tags[2] ?? 0)) {
      continue;
    }
    const shine = source.facade[v * 4 + 2] ?? 0;
    const target = shine > 0 ? glow : paint;
    const tint = tintOf(tags[0] ?? 0, look);
    const corners: Vec3[] = [];
    let color: Vec3 = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const i = (v + k) * 3;
      corners.push([
        source.positions[i] ?? 0,
        source.positions[i + 1] ?? 0,
        source.positions[i + 2] ?? 0,
      ]);
      color = [
        (source.colors[i] ?? 0) * tint[0] * (shine > 0 ? shine : 1),
        (source.colors[i + 1] ?? 0) * tint[1] * (shine > 0 ? shine : 1),
        (source.colors[i + 2] ?? 0) * tint[2] * (shine > 0 ? shine : 1),
      ];
    }
    const [a, b, c] = corners as [Vec3, Vec3, Vec3];
    const tri = new MeshData();
    tri.tri(a, b, c, { color }, [
      [0, 0],
      [1, 0],
      [0, 1],
    ]);
    target.append(tri, matrix);
  }
  const parts = new Map<MaterialName, MeshData>([['paint', paint]]);
  if (glow.vertexCount > 0) {
    parts.set('glow', glow);
  }
  return { parts, lights: [] };
}

function tintOf(tone: number, look: Dress): Vec3 {
  switch (tone) {
    case TONE.coat:
      return look.coat;
    case TONE.accent:
      return look.accent;
    case TONE.skin:
      return [look.skin, look.skin, look.skin];
    case TONE.hair:
      return [look.hair, look.hair, look.hair];
    default:
      return WHITE;
  }
}

/** The walking and standing types street life mixes, with how common each is. */
const MIX: readonly [PersonType, number][] = [
  ['commuter', 0.3],
  ['parka', 0.24],
  ['umbrella', 0.26],
  ['elder', 0.08],
  ['bag', 0.07],
  ['kid', 0.05],
];

/** A type for someone in a crowd, as MIX has them; `umbrella` raises the umbrellas' share. */
export function pickType(random: Random, umbrellas = 0.26): PersonType {
  let r = random.float() * (1 - 0.26 + umbrellas);
  for (const [type, share] of MIX) {
    r -= type === 'umbrella' ? umbrellas : share;
    if (r <= 0) {
      return type;
    }
  }
  return 'commuter';
}

/**
 * A person 1.6 to 1.85 m tall, facing +x, feet at the origin, whole: one of
 * the street's types, with an umbrella if asked. `level` is the detail:
 * 0 whole, 1 and 2 the thinner ones the crowd shows farther off.
 */
export function figure(random: Random, withUmbrella: boolean, level = 0): AssetBuild {
  return bakePerson(withUmbrella ? 'umbrella' : pickType(random, 0), random, level);
}

/** A person sat on a seat SEAT high, facing +x, at detail `level` (0 whole). */
export function sitter(random: Random, level = 0): AssetBuild {
  return bakePerson('sitter', random, level);
}
