/**
 * What the people's meshes are tagged with: the types, which colour a vertex
 * takes, the optional parts, and the detail levels. Shared by the geometry
 * (person-build.ts), the dressing (person.ts) and the shader (crowd-material.ts).
 */

export const PERSON_TYPES = [
  'commuter',
  'parka',
  'umbrella',
  'elder',
  'kid',
  'bag',
  'pram',
  'dog',
  'sitter',
] as const;
export type PersonType = (typeof PERSON_TYPES)[number];

/** Which colour a vertex takes: as built, the coat, the accent, skin, hair. */
export const TONE = { fixed: 0, coat: 1, accent: 2, skin: 3, hair: 4 } as const;

/** Optional parts: a person shows part `n` when bit n - 1 of their flags is set. */
export const FEATURE = {
  beanie: 1,
  brim: 2,
  scarf: 3,
  phone: 4,
  earpiece: 5,
  badge: 6,
  hoodUp: 7,
  strips: 8,
  rim: 9,
  hoodDown: 10,
  hair: 11,
} as const;
export type Feature = keyof typeof FEATURE;

/** Detail levels in a crowd mesh, and the metres from the camera each takes over. */
export const PERSON_LEVEL_FROM: readonly number[] = [0, 70, 240];

/** Leg and arm tags: + is the left side (+y, facing +x). Arms swing against their leg. */
export const LEFT_LEG = 1;
export const RIGHT_LEG = -1;
export const LEFT_ARM = 2;
export const RIGHT_ARM = -2;

/** Where the head sits, as a share of the person's height. */
export const NECK = 0.86;
/** Seat height of a sitter, as café chairs and benches have it. */
export const SEAT = 0.46;
