import type { AssetMaterial, MaterialName, Random } from '@neon-transit/assets';
import { toGeometry } from '@neon-transit/assets';
import type { Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import type { Dress, PersonType } from './person.ts';
import { dress, levelTriangles, PERSON_TYPES, personMesh } from './person.ts';
import { crowdGeometry, crowdMaterial, PERSON_FLOATS, SLOT, SLOTS } from './crowd-material.ts';

/**
 * Standing and seated people, and the way every person is put on the GPU.
 *
 * `Crowd` is the API for static figures: add someone of a type at a place and
 * a heading (café sitters, queues, a statue's worth of onlookers), call
 * `build` and get one instanced draw per type, all of them in one group, with
 * the three levels of detail, the hats and the gadgets worked out in the
 * vertex shader (crowd-material.ts). The simulation's walkers use the same
 * meshes and material through walkers.ts, writing their places every frame.
 */

/** A full step cycle (left and right) and leg length (hip height), metres, as built. */
const GAIT: Partial<Record<PersonType, readonly [number, number]>> = {
  dog: [0.55, 0.3],
  kid: [1.0, 0.6],
  elder: [1.1, 0.875],
};
const ADULT_GAIT = [1.45, 0.875] as const;
/** Leg swing either way of someone stood, radians: a slight stance. */
const STANCE = 0.06;

/** How a type of person steps: metres a full cycle, and the swing at a walk and at rest, radians. */
export function gaitOf(
  type: PersonType,
  size: number,
): { stride: number; swing: number; stance: number } {
  const [stride, leg] = GAIT[type] ?? ADULT_GAIT;
  // The swing that sweeps the planted foot back half a stride, so it doesn't slide.
  return {
    stride: stride * size,
    swing: Math.asin(Math.min(0.6, stride / (4 * leg))),
    stance: type === 'sitter' ? 0 : STANCE,
  };
}

/**
 * Writes one person into slot `i` of an instance buffer: where they are and face,
 * the metres they have walked, how fully they are walking (0 stood still, 1 at
 * a stride), how they're dressed, and 1 in `marked` to draw them in neon.
 */
export function writePerson(
  data: Float32Array,
  i: number,
  type: PersonType,
  look: Dress,
  at: { x: number; y: number; z: number; heading: number },
  walked: number,
  gait: number,
  marked = 0,
): void {
  const o = i * PERSON_FLOATS;
  const { stride, swing, stance } = gaitOf(type, look.scale);
  const p = o + SLOTS.place * SLOT;
  data[p] = at.x;
  data[p + 1] = at.y;
  data[p + 2] = at.z;
  data[p + 3] = at.heading;
  const w = o + SLOTS.walk * SLOT;
  data[w] = walked;
  data[w + 1] = gait;
  data[w + 2] = swing;
  data[w + 3] = stance;
  const c = o + SLOTS.coat * SLOT;
  data[c] = look.coat[0];
  data[c + 1] = look.coat[1];
  data[c + 2] = look.coat[2];
  data[c + 3] = look.scale;
  const a = o + SLOTS.accent * SLOT;
  data[a] = look.accent[0];
  data[a + 1] = look.accent[1];
  data[a + 2] = look.accent[2];
  data[a + 3] = look.flags;
  const s = o + SLOTS.shade * SLOT;
  data[s] = look.skin;
  data[s + 1] = look.hair;
  data[s + 2] = stride;
  data[s + 3] = marked;
}

interface Member {
  readonly type: PersonType;
  readonly look: Dress;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  /** Where in their step they stand, metres walked. */
  readonly phase: number;
}

/** A set of people who stay where they're put. */
export class Crowd {
  private readonly members: Member[] = [];

  /**
   * Someone of `type` at (x, y, z) facing `heading` (radians, 0 east). A
   * 'sitter' has their seat's middle at the point, a SEAT-high seat under them;
   * a 'dog' is placed beside its owner (see DOG in person-build.ts), so give
   * it the owner's place and heading. Returns how they're dressed; pass `look`
   * to dress them so (a pair, a dog to match).
   */
  add(
    type: PersonType,
    random: Random,
    x: number,
    y: number,
    z: number,
    heading: number,
    options: { look?: Dress } = {},
  ): Dress {
    const look = options.look ?? dress(type, random);
    const phase = random.range(0, gaitOf(type, look.scale).stride);
    this.members.push({ type, look, x, y, z, heading, phase });
    return look;
  }

  get count(): number {
    return this.members.length;
  }

  /**
   * The draws: one mesh per type with anyone in it, in `root`. `cars` is the
   * headlight light map that lights them, as the rest of the city.
   */
  build(
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    cars?: Node<'vec3'>,
  ): {
    root: Group;
    dispose(): void;
    stats: { people: number; draws: number; nearTriangles: number };
  } {
    const root = new Group();
    root.name = 'crowd';
    const owned: { dispose(): void }[] = [];
    let nearTriangles = 0;
    const material = crowdMaterial(materials.paint, cars);
    owned.push(material);
    for (const type of PERSON_TYPES) {
      const list = this.members.filter((m) => m.type === type);
      if (list.length === 0) {
        continue;
      }
      const base = toGeometry(personMesh(type));
      const { geometry, data } = crowdGeometry(base, list.length);
      list.forEach((m, i) => {
        writePerson(data, i, type, m.look, { ...m }, m.phase, 0);
      });
      geometry.instanceCount = list.length;
      const mesh = new Mesh(geometry, material);
      mesh.name = `crowd-${type}`;
      mesh.frustumCulled = false;
      root.add(mesh);
      owned.push(geometry, base);
      nearTriangles += levelTriangles(type, 0) * list.length;
    }
    return {
      root,
      dispose: () => {
        for (const o of owned) {
          o.dispose();
        }
      },
      stats: { people: this.count, draws: root.children.length, nearTriangles },
    };
  }
}
