import type { AssetBuild, MaterialName, Paint, Random, Vec2, Vec3 } from '@neon-transit/assets';
import { MeshData, place, scale, shapes, srgb } from '@neon-transit/assets';
import { Matrix4 } from 'three/webgpu';

/**
 * The one person model: a coat and a head, sometimes an umbrella. The
 * elevated line's street life builds each person whole with `figure`; the
 * walkers in agents.ts instance `walkerModel` and give each its height and
 * coat from `personLooks`, so both draw the same people.
 */

const COATS = [0x1c1e24, 0x2a2c33, 0x3a3226, 0x23293a, 0x5a1e22, 0x6a6a70, 0x2e3a2c, 0x8a7a64];
const UMBRELLAS = [0xc8202a, 0xe8e8e8, 0x1a1a20, 0x1a1a20, 0x2a5ad0, 0xf0c020];
const SKIN: Paint = { color: scale(srgb(0xb08a6a), 0.7) };
const POLE: Paint = { color: scale(srgb(0x2a2e36), 0.9) };
const WHITE: Paint = { color: [1, 1, 1] };
/** Where the head sits, as a share of the person's height. */
export const NECK = 0.86;
/** The height `walkerModel` is built at; each walker is stretched from it. */
export const MODEL_HEIGHT = 1.725;

/** What varies from person to person. */
export interface PersonLooks {
  /** Metres, 1.6 to 1.85. */
  readonly height: number;
  /** Linear RGB. */
  readonly coat: Vec3;
}

export function personLooks(random: Random): PersonLooks {
  const height = random.range(1.6, 1.85);
  const coat = scale(srgb(random.pick(COATS)), random.range(0.8, 1.3));
  return { height, coat };
}

/** Near: as built for the station. Far: fewer sides and rings, same outline. */
export type PersonDetail = 'near' | 'far';

/** The coat's outline up from the feet, as (radius, share of height). */
const BODY: Record<PersonDetail, readonly Vec2[]> = {
  near: [
    [0, 0],
    [0.15, 0],
    [0.19, 0.5],
    [0.21, 0.78],
    [0.12, NECK],
    [0, NECK],
  ],
  far: [
    [0, 0],
    [0.15, 0],
    [0.21, 0.78],
    [0.12, NECK],
    [0, NECK],
  ],
};
/** The head's outline up from the neck, metres. */
const HEAD: Record<PersonDetail, readonly Vec2[]> = {
  near: [
    [0, 0],
    [0.09, 0.02],
    [0.1, 0.12],
    [0.07, 0.2],
    [0, 0.22],
  ],
  far: [
    [0, 0],
    [0.1, 0.12],
    [0, 0.22],
  ],
};
const SIDES: Record<PersonDetail, { body: number; head: number }> = {
  near: { body: 7, head: 6 },
  far: { body: 4, head: 4 },
};

/** The coat, `height` tall, facing +x (broader across y), feet at the origin. */
function body(height: number, coat: Paint, detail: PersonDetail): MeshData {
  const outline = BODY[detail].map(([r, z]): Vec2 => [r, z * height]);
  const mesh = new MeshData();
  mesh.append(shapes.lathe(outline, coat, SIDES[detail].body), new Matrix4().makeScale(1, 1.25, 1));
  return mesh;
}

/** The head of a person `height` tall, on their shoulders. */
function head(height: number, detail: PersonDetail): MeshData {
  const mesh = new MeshData();
  mesh.append(shapes.lathe(HEAD[detail], SKIN, SIDES[detail].head), place(0, 0, height * NECK));
  return mesh;
}

/** A person 1.6 to 1.85 m tall, facing +x, feet at the origin: coat, head, sometimes an umbrella. */
export function figure(random: Random, umbrella: boolean): AssetBuild {
  const { height, coat } = personLooks(random);
  const paint = new MeshData();
  paint.append(body(height, { color: coat }, 'near'));
  paint.append(head(height, 'near'));
  const parts = new Map<MaterialName, MeshData>([['paint', paint]]);
  if (umbrella) {
    const canopy = shapes.lathe(
      [
        [0, 0],
        [0.55, 0],
        [0.45, 0.12],
        [0, 0.3],
      ],
      { color: scale(srgb(random.pick(UMBRELLAS)), 0.8) },
      8,
    );
    paint.append(canopy, place(0.1, 0, height + 0.25));
    const pole = new MeshData();
    pole.append(shapes.cylinder(0.012, 0.7, POLE, 4), place(0.1, 0, height - 0.4));
    parts.set('metal', pole);
  }
  return { parts, lights: [] };
}

/**
 * A walker to instance: `figure`'s coat and head at MODEL_HEIGHT, the coat
 * white so each walker's colour multiplies it. The body comes first; its
 * vertices are the first `coatVertices`.
 */
export function walkerModel(detail: PersonDetail): { mesh: MeshData; coatVertices: number } {
  const mesh = body(MODEL_HEIGHT, WHITE, detail);
  const coatVertices = mesh.vertexCount;
  mesh.append(head(MODEL_HEIGHT, detail));
  return { mesh, coatVertices };
}

/**
 * Where a vertex of `walkerModel` at `z` goes for a walker `stretch`
 * (height / MODEL_HEIGHT) times as tall: the coat stretches, the head rides
 * on it unchanged, as `figure` builds them. agents.ts does the same on the GPU.
 */
export function stretchedZ(z: number, stretch: number): number {
  const neck = MODEL_HEIGHT * NECK;
  return Math.min(z, neck) * stretch + Math.max(z - neck, 0);
}
