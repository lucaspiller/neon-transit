import type { AdSpec } from '../ads.ts';
import { AD_ARTS } from '../ads.ts';
import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import { QUARTER_NEON } from '../quarter-neon.ts';
import { brandsIn } from '../brand-data.ts';
import { billboard, poster } from '../components.ts';
import { Random } from '../random.ts';
import { srgb } from '../palette.ts';

const COLUMNS = 8;
const POSTER_W = 3.4;
const POSTER_H = 4.8;
const PITCH = 4.4;
const BOARD_W = 8.4;
const BOARD_H = 3.2;
const BOARD_PITCH = 9.6;

const WALL: Paint = { color: srgb(0x1e1c1b) };

/**
 * A review sheet of the city's ads: every art design as a wall poster, every
 * advertiser's own sign as a poster, and below them the rooftop boards (the
 * art that composes on a wide board, then each advertiser again). The seed
 * picks which of a quarter's neon colours each art design is drawn in.
 * Stands on the ground facing -y (the default camera).
 */
export function adBoard(seed: number): AssetBuild {
  const random = new Random(seed * 17 + 3);
  const b = new AssetBuilder();
  const neon = QUARTER_NEON[seed % QUARTER_NEON.length] ?? [0xff2bd6];
  const accent = (): number => neon[random.int(0, neon.length - 1)] ?? 0xff2bd6;
  const brands = brandsIn('advertiser');
  const wide = AD_ARTS.filter((a) => a.fits === 'both');

  const posters: AdSpec[] = [
    ...AD_ARTS.map((a) => ({ design: a.design, accent: accent(), seed: random.seed() })),
    ...brands.map((brand) => ({
      design: 0,
      brand: brand.id,
      accent: accent(),
      seed: random.seed(),
    })),
  ];
  const rows = Math.ceil(posters.length / COLUMNS);
  const width = COLUMNS * PITCH + 2;
  const boardRows = 1 + Math.ceil(brands.length / 4);
  const top = boardRows * (BOARD_H + 1.6) + rows * (POSTER_H + 0.8) + 1;
  b.add('stone', box(width + 2, 0.3, top + 0.5, WALL), place(0, 0.15, 0));

  posters.forEach((ad, i) => {
    const x = ((i % COLUMNS) - (COLUMNS - 1) / 2) * PITCH;
    const z = top - 0.5 - (Math.floor(i / COLUMNS) + 1) * (POSTER_H + 0.8) + 0.4;
    b.include(poster(new Random(seed + i), POSTER_W, POSTER_H, ad), place(x, 0, z, Math.PI));
  });
  const boards: AdSpec[] = [
    ...wide.map((a) => ({ design: a.design, accent: accent(), seed: random.seed() })),
    ...brands.map((brand) => ({
      design: 0,
      brand: brand.id,
      accent: accent(),
      seed: random.seed(),
    })),
  ];
  const perRow = 4;
  boards.forEach((ad, i) => {
    const x = ((i % perRow) - (perRow - 1) / 2) * BOARD_PITCH;
    const row = Math.floor(i / perRow);
    const z = 0.6 + (boardRows - 1 - row) * (BOARD_H + 1.6);
    const spec = { ...ad };
    b.include(
      billboard(new Random(seed * 31 + i), BOARD_W, BOARD_H, [1, 1, 1], spec),
      place(x, -1.6, z - 1.2, Math.PI),
    );
  });
  return b.build();
}
