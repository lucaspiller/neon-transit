import type { Vec3 } from './kit/mesh.ts';
import { srgb } from './palette.ts';
import { Random } from './random.ts';

export const SECTORS = [
  'courier',
  'dairy',
  'grocery',
  'frozen',
  'cement',
  'construction',
  'water',
  'power',
  'lighting',
  'roads',
  'refuse',
  'transit',
  'telecom',
  'cafe',
  'pharmacy',
  'bank',
  'charging',
  'drink',
  'fashion',
  'media',
] as const;

export type Sector = (typeof SECTORS)[number];

/** Groups of sectors, for pickers that don't care which. */
export const SECTOR_GROUPS = {
  food: ['dairy', 'grocery', 'frozen'],
  building: ['cement', 'construction'],
  municipal: ['water', 'power', 'lighting', 'roads', 'refuse'],
  retail: ['cafe', 'pharmacy', 'bank', 'grocery'],
  // Who pays for the city's ads. The couriers and food brands are there so a name on a
  // billboard is also the name on the vans and reefers in the street below.
  advertiser: [
    'telecom',
    'cafe',
    'pharmacy',
    'bank',
    'charging',
    'dairy',
    'grocery',
    'frozen',
    'courier',
    'transit',
    'drink',
    'fashion',
    'media',
  ],
} as const satisfies Record<string, readonly Sector[]>;

export type SectorGroup = keyof typeof SECTOR_GROUPS;

export const MARK_KINDS = [
  'chevrons',
  'bars',
  'diamond',
  'ring',
  'sun',
  'crystal',
  'peaks',
  'blocks',
  'drop',
  'bolt',
  'sunburst',
  'road',
  'trefoil',
  'arch',
  'arcs',
  'cup',
  'cross',
  'pillars',
  'plug',
  'wolf',
  'star',
  'bubbles',
] as const;

export type MarkKind = (typeof MARK_KINDS)[number];

export type LiveryStyle = 'band' | 'stripe' | 'diagonal' | 'chevrons' | 'full';

export interface BrandPalette {
  /** Linear RGB colours. */
  readonly primary: Vec3;
  readonly secondary: Vec3;
  /** A neon-ish pick, used sparingly (edges, small marks). */
  readonly accent: Vec3;
  readonly ink: Vec3;
  /** Off-white, never pure white. */
  readonly paper: Vec3;
}

export interface Brand {
  readonly id: string;
  readonly name: string;
  readonly sector: Sector;
  readonly palette: BrandPalette;
  /** The same colours as sRGB hex (primary, secondary, accent). */
  readonly hex: readonly [number, number, number];
  readonly mark: MarkKind;
  readonly livery: { readonly style: LiveryStyle };
  /** What a slab side is painted before the livery goes on. */
  readonly bodyColor: Vec3;
}

export interface BrandSpec {
  id: string;
  name: string;
  sector: Sector;
  colors: readonly [number, number, number];
  mark: MarkKind;
  style: LiveryStyle;
  ink?: number;
  paper?: number;
}

export const SPECS: readonly BrandSpec[] = [
  // Couriers
  {
    id: 'karvo',
    name: 'KARVO',
    sector: 'courier',
    colors: [0xb8412f, 0x2b2f3a, 0xffb02e],
    mark: 'chevrons',
    style: 'chevrons',
  },
  {
    id: 'sparna',
    name: 'SPARNA',
    sector: 'courier',
    colors: [0x2d5b8a, 0xe3dfcf, 0x24e1ff],
    mark: 'bars',
    style: 'diagonal',
  },
  {
    id: 'zilvik',
    name: 'ZILVIK',
    sector: 'courier',
    colors: [0xd0662a, 0x2b2f3a, 0xffe08a],
    mark: 'diamond',
    style: 'full',
  },
  // Food
  {
    id: 'pienra',
    name: 'PIENRA',
    sector: 'dairy',
    colors: [0x3f78b5, 0xf2efe6, 0xb4ff2b],
    mark: 'ring',
    style: 'band',
  },
  {
    id: 'rudava',
    name: 'RUDAVA',
    sector: 'grocery',
    colors: [0x7a9a2e, 0xe7c14a, 0xff4a1c],
    mark: 'sun',
    style: 'stripe',
  },
  {
    id: 'ledura',
    name: 'LEDURA',
    sector: 'frozen',
    colors: [0x59a6c9, 0x1d3a5a, 0xff2bd6],
    mark: 'crystal',
    style: 'diagonal',
  },
  // Building
  {
    id: 'kalvex',
    name: 'KALVEX',
    sector: 'cement',
    colors: [0x6e7b88, 0xe0792b, 0xffb02e],
    mark: 'peaks',
    style: 'full',
  },
  {
    id: 'brukas',
    name: 'BRUKAS',
    sector: 'construction',
    colors: [0xa88f62, 0x2a2d31, 0xff9a3c],
    mark: 'blocks',
    style: 'chevrons',
  },
  // Municipal
  {
    id: 'vandra',
    name: 'VANDRA',
    sector: 'water',
    colors: [0x2f8fa3, 0xe6efec, 0x24e1ff],
    mark: 'drop',
    style: 'band',
  },
  {
    id: 'elkra',
    name: 'ELKRA',
    sector: 'power',
    colors: [0x3c4a8c, 0xe0c43c, 0xcfe6ff],
    mark: 'bolt',
    style: 'stripe',
  },
  {
    id: 'lukta',
    name: 'LUKTA',
    sector: 'lighting',
    colors: [0xe08a3a, 0x2a2624, 0xffd9a0],
    mark: 'sunburst',
    style: 'band',
  },
  {
    id: 'trasa',
    name: 'TRASA',
    sector: 'roads',
    colors: [0xe0b030, 0x23272b, 0xff4a1c],
    mark: 'road',
    style: 'chevrons',
  },
  {
    id: 'saubra',
    name: 'SAUBRA',
    sector: 'refuse',
    colors: [0x299e94, 0xbcbba7, 0xb4ff2b],
    mark: 'trefoil',
    style: 'full',
  },
  // Others
  {
    id: 'kursa',
    name: 'KURSA',
    sector: 'transit',
    colors: [0x9c2f5c, 0xf0efe8, 0xff5ab0],
    mark: 'arch',
    style: 'band',
  },
  {
    id: 'raida',
    name: 'RAIDA',
    sector: 'telecom',
    colors: [0x5b47b5, 0xd2c4ff, 0x24e1ff],
    mark: 'arcs',
    style: 'diagonal',
  },
  {
    id: 'ryta',
    name: 'RYTA',
    sector: 'cafe',
    colors: [0x7a4a32, 0xf0dcc0, 0xffa63d],
    mark: 'cup',
    style: 'stripe',
  },
  {
    id: 'medra',
    name: 'MEDRA',
    sector: 'pharmacy',
    colors: [0x2a8f4e, 0xe4eee4, 0xb4ff2b],
    mark: 'cross',
    style: 'band',
  },
  {
    id: 'verta',
    name: 'VERTA',
    sector: 'bank',
    colors: [0x2b2f3a, 0xc9a45c, 0xffd23c],
    mark: 'pillars',
    style: 'stripe',
  },
  {
    id: 'zapra',
    name: 'ZAPRA',
    sector: 'charging',
    colors: [0x2b2f3a, 0x24e1ff, 0xb4ff2b],
    mark: 'plug',
    style: 'diagonal',
  },
  // Advertisers with no vehicles in the fleets: drinks, clothes, screens.
  {
    id: 'gaiva',
    name: 'GAIVA',
    sector: 'drink',
    colors: [0xd9502a, 0xf3e3c8, 0xffe08a],
    mark: 'bubbles',
    style: 'stripe',
  },
  {
    id: 'vilka',
    name: 'VILKA',
    sector: 'fashion',
    colors: [0x2b2f3a, 0xe9e6dc, 0xff2bd6],
    mark: 'wolf',
    style: 'diagonal',
  },
  {
    id: 'zvaiga',
    name: 'ZVAIGA',
    sector: 'media',
    colors: [0x1a6b7a, 0xf0efe8, 0xff5ab0],
    mark: 'star',
    style: 'band',
  },
];

export function makeBrand(spec: BrandSpec): Brand {
  const [p, s, a] = spec.colors;
  const palette: BrandPalette = {
    primary: srgb(p),
    secondary: srgb(s),
    accent: srgb(a),
    ink: srgb(spec.ink ?? 0x14161c),
    paper: srgb(spec.paper ?? 0xe6e2d3),
  };
  return {
    id: spec.id,
    name: spec.name,
    sector: spec.sector,
    palette,
    hex: spec.colors,
    mark: spec.mark,
    livery: { style: spec.style },
    bodyColor: spec.style === 'full' ? palette.primary : palette.paper,
  };
}

export const BRANDS: readonly Brand[] = SPECS.map(makeBrand);

export function brandById(id: string): Brand | undefined {
  return BRANDS.find((b) => b.id === id);
}

/** Every brand in a sector or group (or any of several). */
export function brandsIn(
  sectors: Sector | SectorGroup | readonly (Sector | SectorGroup)[],
): readonly Brand[] {
  const wanted = new Set<string>();
  for (const s of typeof sectors === 'string' ? [sectors] : sectors) {
    const group = (SECTOR_GROUPS as Record<string, readonly string[]>)[s];
    for (const g of group ?? [s]) {
      wanted.add(g);
    }
  }
  return BRANDS.filter((b) => wanted.has(b.sector));
}

/** A brand of the sector(s), chosen by the seed (same seed, same brand). Any brand if none match. */
export function brandFor(
  sectors: Sector | SectorGroup | readonly (Sector | SectorGroup)[],
  seed: number,
): Brand {
  const pool = brandsIn(sectors);
  const from = pool.length > 0 ? pool : BRANDS;
  const brand = from[new Random(seed).int(0, from.length - 1)];
  if (brand === undefined) {
    throw new Error('no brands');
  }
  return brand;
}
