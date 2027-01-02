import type { AssetMaterial } from '@neon-transit/assets';
import { Random, toGeometry } from '@neon-transit/assets';
import type { InstancedBufferGeometry, InstancedInterleavedBuffer } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import { Group, Mesh } from 'three/webgpu';
import { crowdGeometry, crowdMaterial, PERSON_FLOATS } from './crowd-material.ts';
import { writePerson } from './crowd.ts';
import type { Dress, PersonType } from './person.ts';
import { dress, PERSON_TYPES, personLevelMesh } from './person.ts';
import { PERSON_LEVEL_FROM } from './person-tags.ts';

/**
 * The simulation's walkers, drawn as the city's people: one instanced draw
 * per type and level of detail (person.ts), each walker's type, clothes and hat picked from their
 * id so they never change. The agent layer tells this class where each
 * walker is every frame; it keeps what the legs need, how far each has
 * walked (from the places the sim gave, so a foot planted on the pavement
 * stays there) and how fully they are walking (so people stood at a crossing
 * stop stepping), and fills the instance buffers. The level is bucketed here, by
 * distance from the eye with a little slack so nobody flickers between two, so
 * a draw holds only the triangles its people show.
 */

/** The types a walker takes, and how common each is. */
const MIX: readonly [PersonType, number][] = [
  ['commuter', 0.33],
  ['parka', 0.26],
  ['umbrella', 0.14],
  ['elder', 0.09],
  ['bag', 0.08],
  ['kid', 0.07],
  ['pram', 0.03],
];
/** Types whose free hand can hold a dog's lead, and the share of them who have a dog. */
const WITH_DOG: readonly PersonType[] = ['commuter', 'parka', 'elder'];
const DOG_SHARE = 0.08;
/** Slower than this, metres a second, and a walker is stood still. */
const STILL = 0.25;
/** How fast a walker settles into a stride or out of one, per second. */
const SETTLE = 4;

/** Past a level's distance by this much (a fraction of it) to change to it or back. */
const SLACK = 0.06;
const LEVELS = PERSON_LEVEL_FROM.length;

/** One person type's draw at one level of detail. */
interface Batch {
  readonly mesh: Mesh;
  readonly geometry: InstancedBufferGeometry;
  readonly buffer: InstancedInterleavedBuffer;
  readonly data: Float32Array;
  readonly capacity: number;
  count: number;
}

/** 0 to 1 from an id, the same every time. */
function hash(id: number, salt: number): number {
  let h = Math.imul((id ^ salt) + 0x7f4a7c15, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
}

/** The type of person citizen `id` is, as MIX has them. */
export function walkerType(id: number): PersonType {
  let r = hash(id, 0x51ed270b);
  for (const [type, share] of MIX) {
    r -= share;
    if (r <= 0) {
      return type;
    }
  }
  return 'commuter';
}

/** Does citizen `id`, of `type`, walk a dog? */
export function walksDog(id: number, type: PersonType): boolean {
  return WITH_DOG.includes(type) && hash(id, 0x2c1b3c6d) < DOG_SHARE;
}

export class Walkers {
  readonly root = new Group();
  /** Per type, a batch for each level of detail. */
  private readonly batches = new Map<PersonType, Batch[]>();
  private readonly owned: { dispose(): void }[] = [];
  /** Per id: the PERSON_TYPES index + 1 of the walker, 0 before they are dressed. */
  private typeOf = new Uint8Array(0);
  private readonly looks: Dress[] = [];
  /** Where the walker being put is, reused. */
  private readonly at = { x: 0, y: 0, z: 0, heading: 0 };
  private readonly dogs = new Map<number, Dress>();
  /** Per id: the level of detail they were last drawn at. */
  private levelOf = new Uint8Array(0);
  private eye: readonly [number, number, number] | undefined;
  /** Per id: metres walked at the last output and the one before, and the pace between them. */
  private walkedTo = new Float32Array(0);
  private walkedFrom = new Float32Array(0);
  private paceOf = new Float32Array(0);
  /** Per id: how fully they're walking, 0 to 1, settling toward the pace. */
  private gaitNow = new Float32Array(0);
  private lastNow = 0;
  private settle = 0;

  constructor(
    paint: AssetMaterial,
    cars: Node<'vec3'> | undefined,
    tint: Node<'float'>,
    capacity: number,
  ) {
    this.root.name = 'walkers';
    const material = crowdMaterial(paint, cars, tint, false);
    this.owned.push(material);
    const share = new Map<PersonType, number>(MIX);
    share.set('dog', 0.1);
    for (const type of PERSON_TYPES) {
      const of = share.get(type);
      if (of === undefined) {
        continue;
      }
      // Ids spread by hash over the types; leave room for an uneven spread, and for
      // everyone being at one level.
      const room = Math.min(capacity, Math.ceil(capacity * of * 1.5) + 64);
      const levels: Batch[] = [];
      for (let level = 0; level < LEVELS; level++) {
        const base = toGeometry(personLevelMesh(type, level));
        const { geometry, data, buffer } = crowdGeometry(base, room);
        // Static usage: the update range and needsUpdate upload it once a frame, not once a pass.
        const mesh = new Mesh(geometry, material);
        mesh.name = `walkers-${type}-${String(level)}`;
        mesh.frustumCulled = false;
        mesh.visible = false;
        geometry.instanceCount = 0;
        this.root.add(mesh);
        this.owned.push(geometry, base);
        levels.push({ mesh, geometry, buffer, data, capacity: room, count: 0 });
      }
      this.batches.set(type, levels);
    }
  }

  /** Room for ids up to `size`. */
  reserve(size: number): void {
    const types = new Uint8Array(size);
    types.set(this.typeOf);
    this.typeOf = types;
    const levels = new Uint8Array(size);
    levels.set(this.levelOf);
    this.levelOf = levels;
    const grow = (old: Float32Array): Float32Array<ArrayBuffer> => {
      const next = new Float32Array(size);
      next.set(old);
      return next;
    };
    this.walkedTo = grow(this.walkedTo);
    this.walkedFrom = grow(this.walkedFrom);
    this.paceOf = grow(this.paceOf);
    this.gaitNow = grow(this.gaitNow);
  }

  /** The type walker `id` is drawn as, once the layer has met them. */
  typeAt(id: number): PersonType | undefined {
    const k = this.typeOf[id] ?? 0;
    return k === 0 ? undefined : PERSON_TYPES[k - 1];
  }

  /**
   * A new output put walker `id` `metres` from where they are drawn, over
   * `seconds`; `alpha` is how far along their last glide they had got, and
   * `continuing` says they were there at the last output.
   */
  arrive(id: number, continuing: boolean, metres: number, seconds: number, alpha: number): void {
    if ((this.typeOf[id] ?? 0) === 0) {
      this.dressWalker(id);
    }
    if (continuing) {
      const now = lerp(this.walkedFrom[id] ?? 0, this.walkedTo[id] ?? 0, alpha);
      this.walkedFrom[id] = now;
      this.walkedTo[id] = now + metres;
      this.paceOf[id] = metres / Math.max(seconds, 0.001);
    } else {
      // Somewhere in their step, from their id, so a crowd doesn't march in time.
      const start = hash(id, 0x1b873593) * 2;
      this.walkedFrom[id] = start;
      this.walkedTo[id] = start;
      this.paceOf[id] = 0;
      this.gaitNow[id] = 0;
    }
  }

  /** Starts a frame at `now` milliseconds, the camera at `eye` (city space; none draws everyone whole). */
  begin(now: number, eye?: readonly [number, number, number]): void {
    this.eye = eye;
    // Stills settle the layer at Infinity: a quarter second's settling then, and the clock kept.
    const dt = Number.isFinite(now)
      ? Math.min(Math.max((now - this.lastNow) / 1000, 0), 0.25)
      : 0.25;
    if (Number.isFinite(now)) {
      this.lastNow = now;
    }
    this.settle = dt * SETTLE;
    for (const levels of this.batches.values()) {
      for (const batch of levels) {
        batch.count = 0;
      }
    }
  }

  /** Draws walker `id` at (x, y, z) facing `heading`, `alpha` along their glide; false if there is no room. */
  put(
    id: number,
    x: number,
    y: number,
    z: number,
    heading: number,
    alpha: number,
    marked: boolean,
  ): boolean {
    const type = this.typeAt(id);
    const level = this.detail(id, x, y, z);
    const batch = type === undefined ? undefined : this.batches.get(type)?.[level];
    if (type === undefined || batch === undefined || batch.count >= batch.capacity) {
      return false;
    }
    const target = (this.paceOf[id] ?? 0) > STILL ? 1 : 0;
    const was = this.gaitNow[id] ?? 0;
    const gait = was + Math.min(Math.max(target - was, -this.settle), this.settle);
    this.gaitNow[id] = gait;
    const walked = lerp(this.walkedFrom[id] ?? 0, this.walkedTo[id] ?? 0, alpha);
    const look = this.looks[id];
    if (look === undefined) {
      return false;
    }
    const at = this.at;
    at.x = x;
    at.y = y;
    at.z = z;
    at.heading = heading;
    const mark = marked ? 1 : 0;
    writePerson(batch.data, batch.count++, type, look, at, walked, gait, mark);
    const dog = this.dogs.get(id);
    const dogBatch = dog === undefined ? undefined : this.batches.get('dog')?.[level];
    if (dog !== undefined && dogBatch !== undefined && dogBatch.count < dogBatch.capacity) {
      // The dog's legs go by the same metres walked, on their own shorter stride.
      writePerson(dogBatch.data, dogBatch.count++, 'dog', dog, at, walked, gait, mark);
    }
    return true;
  }

  /** Ends the frame: sets each draw's count. Returns the walkers drawn. */
  end(): number {
    let people = 0;
    for (const [type, levels] of this.batches) {
      for (const batch of levels) {
        batch.geometry.instanceCount = batch.count;
        batch.mesh.visible = batch.count > 0;
        if (batch.count > 0) {
          batch.buffer.clearUpdateRanges();
          batch.buffer.addUpdateRange(0, batch.count * PERSON_FLOATS);
          batch.buffer.needsUpdate = true;
        }
        if (type !== 'dog') {
          people += batch.count;
        }
      }
    }
    return people;
  }

  /** The level of detail walker `id` at (x, y, z) is drawn at, as far as the eye is, with slack. */
  private detail(id: number, x: number, y: number, z: number): number {
    const eye = this.eye;
    if (eye === undefined) {
      return 0;
    }
    const d = Math.hypot(x - eye[0], y - eye[1], z - eye[2]);
    let level = Math.min(this.levelOf[id] ?? 0, LEVELS - 1);
    while (level + 1 < LEVELS && d > (PERSON_LEVEL_FROM[level + 1] ?? 0) * (1 + SLACK)) {
      level++;
    }
    while (level > 0 && d < (PERSON_LEVEL_FROM[level] ?? 0) * (1 - SLACK)) {
      level--;
    }
    this.levelOf[id] = level;
    return level;
  }

  dispose(): void {
    for (const owned of this.owned) {
      owned.dispose();
    }
    this.root.removeFromParent();
  }

  /** Picks walker `id`'s type and clothes from the id alone. */
  private dressWalker(id: number): void {
    const type = walkerType(id);
    const look = dress(type, new Random(id));
    this.typeOf[id] = PERSON_TYPES.indexOf(type) + 1;
    this.looks[id] = look;
    if (walksDog(id, type)) {
      this.dogs.set(id, dress('dog', new Random(id + 0x9e3779b9)));
    }
  }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
