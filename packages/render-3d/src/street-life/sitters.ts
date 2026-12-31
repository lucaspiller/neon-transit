import type { AssetMaterial, MaterialName } from '@neon-transit/assets';
import { Random } from '@neon-transit/assets';
import type { City } from '@neon-transit/core';
import type { Node } from 'three/webgpu';
import { Group } from 'three/webgpu';
import { Crowd } from '../crowd.ts';
import { cafeSeats } from './furniture.ts';
import { allStreetThings } from './placement.ts';

/** How many café tables have anyone at them. */
const TAKEN = 0.4;
/** At a taken table, the chance each further seat has someone in it. */
const COMPANY = 0.45;
/** Mixes a table's seed, so who sits there doesn't follow how it's built. */
const SALT = 0x5a17e5;

/** Where someone sits at a café table, facing it. */
export interface CafeSitter {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  readonly seed: number;
  /** The lot of the café whose terrace it is. */
  readonly lot: number;
}

/**
 * The people sat at the city's café terraces: seeded per table from the city
 * alone, like the tables, so the same tables are always taken. Some tables
 * stand empty; a taken one has someone in its first seat and maybe company.
 */
export function cafeSitters(city: City, tileSize: number): CafeSitter[] {
  const sitters: CafeSitter[] = [];
  for (const thing of allStreetThings(city, tileSize)) {
    if (thing.kind !== 'cafeTable') {
      continue;
    }
    const random = new Random((thing.seed ^ SALT) >>> 0);
    if (!random.chance(TAKEN)) {
      continue;
    }
    const seats = cafeSeats(thing);
    const first = random.int(0, seats.length - 1);
    seats.forEach((seat, k) => {
      if (k === first || random.chance(COMPANY)) {
        sitters.push({ ...seat, seed: random.int(0, 0x7fffffff), lot: thing.lot });
      }
    });
  }
  return sitters;
}

/**
 * The café sitters as one crowd: a draw, whatever their number. A depot that
 * clears a lot takes its terrace with it (the tiles hide it by lot), so
 * `setCleared` rebuilds the crowd without that lot's sitters; there are few
 * enough of them that a rebuild is cheap.
 */
export class CafeCrowd {
  readonly root = new Group();
  private readonly sitters: readonly CafeSitter[];
  private built: ReturnType<Crowd['build']> | undefined;
  private key: string | undefined;
  private readonly materials: Readonly<Record<MaterialName, AssetMaterial>>;
  private readonly cars: Node<'vec3'> | undefined;

  constructor(
    city: City,
    tileSize: number,
    materials: Readonly<Record<MaterialName, AssetMaterial>>,
    cars?: Node<'vec3'>,
  ) {
    this.materials = materials;
    this.cars = cars;
    this.root.name = 'café sitters';
    this.sitters = cafeSitters(city, tileSize);
    this.setCleared([]);
  }

  /** How many are drawn, the draws, and the triangles at full detail. */
  get stats(): { people: number; draws: number; nearTriangles: number } {
    return this.built?.stats ?? { people: 0, draws: 0, nearTriangles: 0 };
  }

  /** Draws everyone but those at the cafés on these lots. */
  setCleared(lots: readonly number[]): void {
    const key = [...lots].sort((a, b) => a - b).join(',');
    if (key === this.key) {
      return;
    }
    this.key = key;
    const gone = new Set(lots);
    const crowd = new Crowd();
    for (const s of this.sitters) {
      if (!gone.has(s.lot)) {
        crowd.add('sitter', new Random(s.seed), s.x, s.y, s.z, s.heading);
      }
    }
    this.dispose();
    this.built = crowd.build(this.materials, this.cars);
    this.root.add(this.built.root);
  }

  dispose(): void {
    if (this.built !== undefined) {
      this.built.root.removeFromParent();
      this.built.dispose();
      this.built = undefined;
    }
  }
}
