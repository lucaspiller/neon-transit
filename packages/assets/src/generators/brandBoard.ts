import type { AssetBuild } from '../kit/build.ts';
import { AssetBuilder, place } from '../kit/build.ts';
import type { Paint, Vec3 } from '../kit/mesh.ts';
import { box } from '../kit/shapes.ts';
import type { Brand } from '../brands.ts';
import { BRANDS, brandFor, brandSign, facing, livery, logoMark, wordmark } from '../brands.ts';
import { light, scale, srgb } from '../palette.ts';

/** Detail levels the board can show its decals at, most detailed first. */
export const BRAND_BOARD_DETAILS = ['ultra', 'high', 'standard', 'low', 'lowest'] as const;

const COLUMNS = 5;
const CELL_W = 6;
const CELL_H = 5;
const STRIP = 8;

const paint = (hex: number): Paint => ({ color: srgb(hex) });

/** A decal placement on the board's face (the board faces -y; x is right, z up, at depth y). */
const onBoard = (x: number, y: number, z: number): ReturnType<typeof facing> =>
  facing([x, y, z], [0, -1, 0]);

/**
 * A review sheet of every brand: its mark (painted on a plate, and lit on
 * the dark tile), its wordmark, and a vehicle-side swatch with its livery and
 * mark; below, a billboard and a shop fascia in two brands the seed picks.
 * Stands on the ground facing -y (the default camera), 30 m wide.
 */
export function brandBoard(detail: string | undefined, seed: number): AssetBuild {
  const d = BRAND_BOARD_DETAILS.find((x) => x === detail) ?? 'high';
  const b = new AssetBuilder();
  const rows = Math.ceil(BRANDS.length / COLUMNS);
  const width = COLUMNS * CELL_W;
  const gridTop = STRIP + rows * CELL_H;
  // Backing wall.
  b.add('stone', box(width + 1, 0.3, gridTop + 0.5, paint(0x1e1c1b)), place(0, 0.15, 0));

  BRANDS.forEach((brand, i) => {
    const col = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    const cx = -width / 2 + CELL_W * (col + 0.5);
    const cz = gridTop - CELL_H * (row + 0.5);
    cell(b, brand, cx, cz, d);
  });

  // Examples along the bottom: a billboard and a shop fascia.
  const ad = brandFor('advertiser', seed);
  const shop = brandFor('retail', seed + 1);
  billboardExample(b, ad, -7.5, d);
  shopExample(b, shop, 8.5, d);
  return b.build();
}

function cell(b: AssetBuilder, brand: Brand, cx: number, cz: number, d: BrandDetail): void {
  const tile = paint(0x302d2a);
  b.add(
    'stone',
    box(CELL_W - 0.3, 0.1, CELL_H - 0.3, tile),
    place(cx, -0.05, cz - (CELL_H - 0.3) / 2),
  );
  // Painted mark on its plate, and the same mark lit on the dark tile.
  logoMark(brand, b, onBoard(cx - 1.9, -0.1, cz + 0.85), 2.1, d);
  logoMark(brand, b, onBoard(cx + 1.9, -0.1, cz + 0.85), 1.5, d, { lit: true, plate: false });
  wordmark(brand, b, onBoard(cx, -0.1, cz - 0.55), 0.5, d, { color: 'paper' });
  // A vehicle side: body colour, the livery, and a mark.
  const w = 5.2;
  const h = 1.3;
  const sz = cz - 1.2 - h;
  b.add('paint', box(w, 0.1, h, { color: brand.bodyColor }), place(cx, -0.15, sz));
  const mid = onBoard(cx, -0.2, sz + h / 2);
  livery(brand, b, mid, w, h, d);
  logoMark(brand, b, onBoard(cx + w / 2 - 0.9, -0.2, sz + h / 2), 0.9, d);
}

type BrandDetail = (typeof BRAND_BOARD_DETAILS)[number];

function billboardExample(b: AssetBuilder, brand: Brand, cx: number, d: BrandDetail): void {
  const w = 13.5;
  const h = 5;
  const z0 = 1.8;
  const metal = paint(0x1b1d22);
  for (const x of [-w * 0.38, w * 0.38]) {
    b.add('metal', box(0.3, 0.3, z0 + h, metal), place(cx + x, -0.15, 0));
  }
  b.add('metal', box(w + 0.5, 0.3, h + 0.5, metal), place(cx, -0.15, z0 - 0.25));
  brandSign(brand, b, onBoard(cx, -0.3, z0 + h / 2), w, h, d);
  b.add('glow', box(w, 0.05, 0.08, { color: light(0xcfe6ff, 2) }), place(cx, -0.3, z0 + h + 0.3));
}

function shopExample(b: AssetBuilder, brand: Brand, cx: number, d: BrandDetail): void {
  const w = 11;
  const h = 6.5;
  const fascia = 1.6;
  const stone = paint(0x3a3430);
  b.add('stone', box(w + 0.6, 0.4, h, stone), place(cx, -0.2, 0.3));
  // Lit window: a warm room tinted by the brand.
  const warm: Vec3 = [0.25, 0.18, 0.12];
  const tint: Vec3 = scale(brand.palette.primary, 0.25);
  b.add(
    'glow',
    box(w - 1, 0.05, h - fascia - 1.2, {
      color: [warm[0] * 0.5 + tint[0], warm[1] * 0.5 + tint[1], warm[2] * 0.5 + tint[2]],
    }),
    place(cx, -0.45, 0.8),
  );
  b.add('metal', box(w - 0.8, 0.2, 0.5, paint(0x1b1d22)), place(cx, -0.5, 0.5));
  brandSign(brand, b, onBoard(cx, -0.4, h - fascia / 2 + 0.1), w - 0.6, fascia, d);
}
