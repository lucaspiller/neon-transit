/** The tree library's species, settings and their tables: forms, mixes and heights (see tree.ts). */

export const TREE_SPECIES = [
  'birch',
  'pine',
  'spruce',
  'oak',
  'linden',
  'maple',
  'alder',
  'rowan',
] as const;
export type TreeSpecies = (typeof TREE_SPECIES)[number];

/**
 * Where a tree grows, which sets its species mix and height:
 * - `park`: mixed broadleaves with a few conifers, 6 to 14 m.
 * - `square`: street-tree broadleaves on paving, 5 to 8 m.
 * - `street`: verges along roads, 6 to 12 m.
 * - `wild`: open ground and wooded slopes, conifer-heavy, 8 to 18 m.
 * - `wet`: by water: alder and birch, 6 to 14 m.
 */
export const TREE_SETTINGS = ['park', 'square', 'street', 'wild', 'wet'] as const;
export type TreeSetting = (typeof TREE_SETTINGS)[number];

export interface Form {
  /** Crown radius over height. */
  readonly reach: readonly [number, number];
  /** Crown base over height. */
  readonly base: readonly [number, number];
  /** Trunk radius over height. */
  readonly trunk: number;
  /** Where in a setting's height range it falls: below 1 tall, above 1 short. */
  readonly stature: number;
  readonly leaves: readonly number[];
  readonly bark: number;
}

export const FORMS: Readonly<Record<TreeSpecies, Form>> = {
  // Narrow, open, hanging crown on a white trunk banded black.
  birch: {
    reach: [0.2, 0.26],
    base: [0.3, 0.42],
    trunk: 0.014,
    stature: 1,
    leaves: [0x3b4a24, 0x41502a, 0x364620],
    bark: 0xb8b4aa,
  },
  // Tall bare stem, orange high up; a flat, broken crown at the top.
  pine: {
    reach: [0.2, 0.28],
    base: [0.55, 0.68],
    trunk: 0.018,
    stature: 0.7,
    leaves: [0x223421, 0x263a24, 0x1f3020],
    bark: 0x6e4a32,
  },
  // A dark, dense cone of drooping tiers down to the ground.
  spruce: {
    reach: [0.17, 0.22],
    base: [0.04, 0.1],
    trunk: 0.016,
    stature: 0.75,
    leaves: [0x15261b, 0x18291c, 0x132419],
    bark: 0x352a22,
  },
  // Broad, lumpy and wide, on a thick short trunk.
  oak: {
    reach: [0.38, 0.48],
    base: [0.22, 0.32],
    trunk: 0.03,
    stature: 1,
    leaves: [0x2a381c, 0x2e3c1e, 0x26351b],
    bark: 0x36302a,
  },
  // A tall, regular dome, pointed a little at the top.
  linden: {
    reach: [0.27, 0.33],
    base: [0.22, 0.3],
    trunk: 0.022,
    stature: 0.85,
    leaves: [0x2b4220, 0x2f4623, 0x283d1e],
    bark: 0x2e2a25,
  },
  // A round, dense head on a short trunk.
  maple: {
    reach: [0.33, 0.4],
    base: [0.24, 0.32],
    trunk: 0.024,
    stature: 1.1,
    leaves: [0x30451f, 0x344a22, 0x2c401c],
    bark: 0x2c2822,
  },
  // A dark, loose cone-ish oval; by water.
  alder: {
    reach: [0.22, 0.28],
    base: [0.18, 0.26],
    trunk: 0.018,
    stature: 1,
    leaves: [0x1f3319, 0x22371b, 0x1c2f17],
    bark: 0x3a3834,
  },
  // Small, open and feathery, a little paler.
  rowan: {
    reach: [0.3, 0.37],
    base: [0.28, 0.38],
    trunk: 0.017,
    stature: 1.8,
    leaves: [0x354823, 0x394c26, 0x324420],
    bark: 0x48443e,
  },
};

export const MIX: Readonly<Record<TreeSetting, readonly (readonly [TreeSpecies, number])[]>> = {
  park: [
    ['linden', 5],
    ['maple', 4],
    ['oak', 3],
    ['birch', 2],
    ['rowan', 1],
    ['spruce', 1],
    ['pine', 1],
  ],
  // Broad crowns mostly (linden, maple, oak), so a square or a street reads as planted from above.
  square: [
    ['linden', 5],
    ['maple', 3],
    ['birch', 2],
    ['oak', 1],
    ['rowan', 1],
  ],
  street: [
    ['linden', 6],
    ['maple', 4],
    ['birch', 2],
    ['rowan', 1],
    ['oak', 1],
  ],
  wild: [
    ['pine', 5],
    ['spruce', 5],
    ['birch', 4],
    ['oak', 1],
    ['alder', 1],
    ['rowan', 1],
  ],
  wet: [
    ['alder', 5],
    ['birch', 3],
    ['spruce', 1],
    ['rowan', 1],
  ],
};

export const HEIGHTS: Readonly<Record<TreeSetting, readonly [number, number]>> = {
  park: [6, 14],
  square: [5, 8],
  street: [6, 12],
  wild: [8, 18],
  wet: [6, 14],
};
