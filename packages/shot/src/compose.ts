import type { Browser } from 'playwright';

/** One captioned image on a sheet. Captions are trusted HTML. */
export interface Tile {
  readonly png?: Buffer;
  readonly caption: string;
  readonly error?: string;
  /** Scaled to the tile without smoothing: a far shot's pixels stay as the city drew them. */
  readonly pixelated?: boolean;
}

const GAP = 12;
const CAPTION = 22;
const BACKGROUND = '#04040a';

/**
 * Lays tiles out in a captioned grid and screenshots it to `outPath`.
 * Returns the sheet's size in pixels.
 */
export async function compose(
  browser: Browser,
  outPath: string,
  tiles: readonly Tile[],
  options: { title: string; width: number; height: number; cols: number },
): Promise<{ width: number; height: number }> {
  const cols = Math.min(options.cols, Math.max(1, tiles.length));
  const rows = Math.ceil(tiles.length / cols);
  const width = cols * (options.width + GAP) + GAP;
  const height = GAP + CAPTION + rows * (options.height + CAPTION + GAP) + GAP;
  const escape = (text: string): string =>
    text.replace(/[&<>"]/g, (c) => `&#${String(c.charCodeAt(0))};`);
  const cells = tiles.map((t) => {
    const image =
      t.png === undefined
        ? `<div class="missing">${escape(t.error ?? 'no image')}</div>`
        : `<img${t.pixelated === true ? ' class="px"' : ''} src="data:image/png;base64,${t.png.toString('base64')}">`;
    const bad = t.error === undefined ? '' : ` · <span class="bad">${escape(t.error)}</span>`;
    return `<figure>${image}<figcaption>${t.caption}${bad}</figcaption></figure>`;
  });
  const html = `<!doctype html><html><head><style>
    body { margin: 0; background: ${BACKGROUND}; color: #b8fbff;
      font: 13px ui-monospace, 'SF Mono', Menlo, monospace; }
    header { height: ${String(CAPTION)}px; padding: ${String(GAP)}px ${String(GAP)}px 0;
      color: #ff2bd6; letter-spacing: 0.2em; text-transform: uppercase; }
    main { display: grid; grid-template-columns: repeat(${String(cols)}, ${String(options.width)}px);
      gap: ${String(GAP)}px; padding: ${String(GAP)}px; }
    figure { margin: 0; }
    img, .missing { display: block; width: ${String(options.width)}px; height: ${String(options.height)}px; }
    img { object-fit: contain; background: #000; }
    img.px { image-rendering: pixelated; }
    .missing { display: grid; place-items: center; color: #ff2bd6; border: 1px solid #ff2bd6; }
    figcaption { height: ${String(CAPTION)}px; line-height: ${String(CAPTION)}px; color: rgb(184 251 255 / 75%);
      white-space: nowrap; overflow: hidden; }
    b { color: #e6faff; font-weight: 600; }
    .bad { color: #ff2bd6; }
  </style></head><body>
    <header>${escape(options.title)}</header>
    <main>${cells.join('')}</main>
  </body></html>`;
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.setContent(html);
    await page.waitForFunction('[...document.images].every((image) => image.complete)');
    await page.screenshot({ path: outPath, fullPage: true });
  } finally {
    await page.close();
  }
  return { width, height };
}
