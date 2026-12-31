/**
 * Street life: the small things placed along a generated city's streets, from
 * the city alone (seeded, nothing stored), so a save or a road edit comes back
 * with the same or freshly placed things. Placement modules say what goes
 * where as plain records; furniture.ts builds them at a level of detail; the
 * tile source (source.ts) puts each in the building tile its foot stands in.
 *
 * City space: x east, y north, z up, metres. `turn` is radians about z; each
 * model faces +x (its front, the side people use) with its foot at the origin.
 */

/** Every kind of thing a placement can ask for. */
export const STREET_THING_KINDS = [
  /** A café table with chairs, maybe someone sat at it (`size`: seats 2 or 4). */
  'cafeTable',
  /** A market parasol over a café table, closed or open. */
  'parasol',
  /** A café's A-board or menu board on the pavement. */
  'aBoard',
  /** A rectangular planter, `size` metres long. */
  'planter',
  /** A round planter with a shrub or small tree. */
  'tub',
  /** A litter bin. */
  'bin',
  /** A short bollard. */
  'bollard',
  /** A round advertising column. */
  'column',
  /** A bench, its sitter facing +x. */
  'bench',
  /** A bike rack, `size` stands. */
  'bikeRack',
] as const;
export type StreetThingKind = (typeof STREET_THING_KINDS)[number];

export interface StreetThing {
  readonly kind: StreetThingKind;
  readonly x: number;
  readonly y: number;
  /** The ground or pavement top its foot stands on. */
  readonly z: number;
  readonly turn: number;
  /** Picks its look: the same thing at every level of detail. */
  readonly seed: number;
  /** Kind-specific size (seats, length, stands); 0 for the default. */
  readonly size: number;
  /** The lot whose ground it stands on (-1 for the street), so it goes when a depot clears the lot. */
  readonly lot: number;
}

/** Pavement tops are this far over Road Lab's road line. */
export const KERB_TOP = 0.15;
