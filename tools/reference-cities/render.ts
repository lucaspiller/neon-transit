import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import type { ReferenceCity } from './load.ts';

/** Shots go here, one PNG per city plus a sheet. */
export const SHOT_DIR = 'shots/reference';
const PX = 1000;

/**
 * Draws each city with a 2D canvas in headless Chromium: shaded terrain with
 * 10 m bands, water, streets coloured by kind (bridges magenta, stairs
 * green). Writes shots/reference/<city>.png and a sheet; returns the paths.
 */
export async function renderCities(
  cities: readonly { city: ReferenceCity; label: string }[],
  sheetOptions: { readonly name: string; readonly cols: number } = { name: 'sheet', cols: 4 },
): Promise<string[]> {
  await mkdir(SHOT_DIR, { recursive: true });
  const browser = await chromium.launch();
  const paths: string[] = [];
  try {
    const page = await browser.newPage({ viewport: { width: PX, height: PX } });
    const tiles: string[] = [];
    for (const { city, label } of cities) {
      const data = {
        px: PX,
        size: city.size,
        samples: city.terrain.samples,
        heights: [...city.terrain.heights],
        x: [...city.streets.nodes.x],
        y: [...city.streets.nodes.y],
        from: [...city.streets.edges.from],
        to: [...city.streets.edges.to],
        kind: [...city.streets.edges.kind],
        flags: [...city.streets.edges.flags],
        label,
      };
      const url = await page.evaluate(draw, data);
      tiles.push(url);
      const path = `${SHOT_DIR}/${city.name}.png`;
      await writeFile(path, Buffer.from(url.split(',')[1] ?? '', 'base64'));
      paths.push(path);
    }
    if (tiles.length > 1) {
      const cols = Math.min(tiles.length, sheetOptions.cols);
      const tile = 500;
      const sheet = await browser.newPage({
        viewport: { width: cols * tile, height: Math.ceil(tiles.length / cols) * tile },
      });
      const images = tiles.map(
        (t) => `<img src="${t}" width=${String(tile)} height=${String(tile)}>`,
      );
      await sheet.setContent(
        `<body style="margin:0;background:#000;display:flex;flex-wrap:wrap;width:${String(cols * tile)}px">${images.join('')}</body>`,
      );
      const path = `${SHOT_DIR}/${sheetOptions.name}.png`;
      await sheet.screenshot({ path });
      paths.push(path);
    }
  } finally {
    await browser.close();
  }
  return paths;
}

interface DrawData {
  readonly px: number;
  readonly size: number;
  readonly samples: number;
  readonly heights: number[];
  readonly x: number[];
  readonly y: number[];
  readonly from: number[];
  readonly to: number[];
  readonly kind: number[];
  readonly flags: number[];
  readonly label: string;
}

/** Runs in the page: self-contained, no imports. */
function draw(d: DrawData): string {
  const W = d.px;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = W;
  const g = canvas.getContext('2d');
  if (g === null) {
    throw new Error('no 2D canvas');
  }
  const s = W / d.size;
  const X = (x: number): number => x * s;
  const Y = (y: number): number => W - y * s;
  const last = d.samples - 1;
  const h = (i: number, j: number): number =>
    d.heights[Math.min(last, Math.max(0, j)) * d.samples + Math.min(last, Math.max(0, i))] ?? 0;
  let hmax = 1;
  for (const v of d.heights) {
    hmax = Math.max(hmax, v);
  }
  const cell = d.size / last;
  const img = g.createImageData(W, W);
  for (let py = 0; py < W; py++) {
    for (let px = 0; px < W; px++) {
      const gx = (px / W) * last;
      const gy = ((W - py) / W) * last;
      const i = Math.round(gx);
      const j = Math.round(gy);
      const v = h(i, j);
      const k = (py * W + px) * 4;
      if (v < 0) {
        img.data[k] = 14;
        img.data[k + 1] = 42;
        img.data[k + 2] = 90;
      } else {
        // Light from the north-west.
        const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * cell);
        const dy = (h(i, j + 1) - h(i, j - 1)) / (2 * cell);
        const shade = Math.max(0, Math.min(1, 0.65 + (-dx * -0.7 + dy * 0.7) * 2.5));
        const t = v / hmax;
        const band = Math.floor(v / 10) % 2 === 0 ? 0 : 8;
        img.data[k] = (30 + t * 70 + band) * shade + 10;
        img.data[k + 1] = (34 + t * 55 + band) * shade + 10;
        img.data[k + 2] = (30 + t * 35 + band) * shade + 10;
      }
      img.data[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const colour = ['#8d93ad', '#d2d6ea', '#ffe27a', '#ff9a3c', '#ff4f4f'];
  const width = [0.7, 1.1, 1.9, 2.8, 2.4];
  // Smallest kinds first so main roads draw on top.
  for (let kind = 0; kind <= 4; kind++) {
    for (let e = 0; e < d.from.length; e++) {
      if (d.kind[e] !== kind) {
        continue;
      }
      const a = d.from[e] ?? 0;
      const b = d.to[e] ?? 0;
      const flags = d.flags[e] ?? 0;
      g.beginPath();
      g.moveTo(X(d.x[a] ?? 0), Y(d.y[a] ?? 0));
      g.lineTo(X(d.x[b] ?? 0), Y(d.y[b] ?? 0));
      g.strokeStyle =
        (flags & 1) !== 0 ? '#ff4fff' : (flags & 2) !== 0 ? '#5dff7a' : (colour[kind] ?? '#fff');
      g.lineWidth = (width[kind] ?? 1) + ((flags & 1) !== 0 ? 1 : 0);
      g.stroke();
    }
  }
  g.fillStyle = 'rgba(0,0,0,0.65)';
  g.fillRect(0, 0, W, 48);
  g.fillStyle = '#fff';
  g.font = '15px monospace';
  const lines = d.label.split('\n');
  lines.forEach((text, i) => {
    g.fillText(text, 8, 19 + i * 20);
  });
  const legend: [string, string][] = [
    ['lane', colour[0] ?? ''],
    ['street', colour[1] ?? ''],
    ['avenue', colour[2] ?? ''],
    ['boulevard', colour[3] ?? ''],
    ['arterial', colour[4] ?? ''],
    ['bridge', '#ff4fff'],
    ['stairs', '#5dff7a'],
  ];
  g.font = '13px monospace';
  g.fillStyle = 'rgba(0,0,0,0.65)';
  g.fillRect(0, W - 26, W, 26);
  let lx = 8;
  for (const [name, c] of legend) {
    g.fillStyle = c;
    g.fillRect(lx, W - 17, 14, 4);
    g.fillStyle = '#ddd';
    g.fillText(name, lx + 18, W - 9);
    lx += 30 + name.length * 8;
  }
  g.fillText('1 km', W - 70, W - 9);
  g.fillStyle = '#fff';
  g.fillRect(W - 80 - 1000 * s, W - 16, 1000 * s, 3);
  return canvas.toDataURL('image/png');
}
