/**
 * The reference cities: real European towns whose terrain and streets we
 * compare generated cities against. Each is a 3 km square centred on the
 * historic core, the same size as a generated city.
 */
export interface ReferenceCitySpec {
  /** File name in reference/: lower case, no spaces. */
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  /** Why it's in the set, in one line. */
  readonly why: string;
}

export const REFERENCE_CITIES: readonly ReferenceCitySpec[] = [
  {
    name: 'bruges',
    lat: 51.2089,
    lon: 3.2247,
    why: 'Flat medieval core inside an oval canal ring where the walls stood; canals everywhere.',
  },
  {
    name: 'krakow',
    lat: 50.058,
    lon: 19.939,
    why: 'Planned 13th-century grid core, the Planty ring on the old walls, Wawel hill and the Vistula.',
  },
  {
    name: 'cologne',
    lat: 50.9375,
    lon: 6.95,
    why: 'Roman and medieval core on a big river with a semicircular Ring boulevard and Deutz opposite.',
  },
  {
    name: 'ljubljana',
    lat: 46.05,
    lon: 14.506,
    why: 'Small river town wrapped around a castle hill, old core on both banks, many bridges.',
  },
  {
    name: 'prague',
    lat: 50.087,
    lon: 14.413,
    why: 'Four grown-together towns (Old Town, New Town, Lesser Town, Hradčany) across a river, castle hill.',
  },
  {
    name: 'dubrovnik',
    lat: 42.6475,
    lon: 18.1,
    why: 'Walled harbour town on a steep coast: one main street, stepped lanes up both slopes.',
  },
  {
    name: 'lisbon',
    lat: 38.711,
    lon: -9.135,
    why: 'Steep hills with stairs (Alfama, Bairro Alto) around the planned Pombaline Baixa grid, on an estuary.',
  },
  {
    name: 'bergen',
    lat: 60.394,
    lon: 5.324,
    why: 'Harbour town on a fjord inlet between steep mountains, lanes climbing the slopes.',
  },
  {
    name: 'siena',
    lat: 43.3186,
    lon: 11.3307,
    why: 'Hill town without water: streets run along three ridges and meet at the Campo.',
  },
  {
    name: 'barcelona',
    lat: 41.383,
    lon: 2.175,
    why: 'Medieval Ciutat Vella next to the planned 19th-century Eixample grid, by the sea and port.',
  },
  {
    name: 'tbilisi',
    lat: 41.6925,
    lon: 44.805,
    why: 'Old town in a river gorge under a fortress ridge, contour streets and steep links.',
  },
];
