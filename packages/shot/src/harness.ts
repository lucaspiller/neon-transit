import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { chromium } from 'playwright';
import type { ViteDevServer } from 'vite';
import { createServer } from 'vite';
import { REPO_ROOT } from './args.ts';

const READY_TIMEOUT_MS = 20_000;
/** The page fetches this name; the harness answers with the save it was given. */
const SHOT_SAVE = '__shot__.json';

/** The page's summary of its city (window.neonTransit.city). */
export interface CitySummary {
  readonly seed: number;
  readonly generator: number;
  readonly nodes: number;
  readonly edges: number;
  readonly blocks: number;
  readonly lots: number;
  readonly districts: readonly string[];
  /** Null for a city loaded from a save. */
  readonly generateMs: number | null;
}

export interface PageState {
  readonly tick: number;
  readonly clock: string;
  readonly moving: { readonly walking: number; readonly driving: number; readonly stuck: number };
  readonly backend: string;
  readonly city: CitySummary | null;
}

export interface GamePage {
  readonly page: Page;
  readonly state: PageState;
  /** Console errors and uncaught exceptions seen so far. */
  readonly errors: string[];
  hash(): Promise<string>;
}

export interface OpenOptions {
  /** Save file contents, served in place of /saves/__shot__.json. */
  readonly saveText: string;
  /** Extra URL parameters (time, tick). */
  readonly params: Readonly<Record<string, string>>;
  readonly width: number;
  readonly height: number;
}

export interface OpenSeedOptions {
  /** Generated in the page's worker instead of loading a save. */
  readonly seed: number;
  /** Extra URL parameters (time, tick, overlay, view). */
  readonly params: Readonly<Record<string, string>>;
  readonly width: number;
  readonly height: number;
}

/** A dev server and a headless browser, shared by any number of pages. */
export interface Harness {
  readonly browser: Browser;
  /** Chromium command-line flags added on top of Playwright's defaults. */
  readonly launchArgs: readonly string[];
  /** The game page's URL, ending in a slash. */
  readonly base: string;
  /** Opens the game page and waits for it to be ready; close it with `game.page.close()`. */
  open(options: OpenOptions | OpenSeedOptions): Promise<GamePage>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  /**
   * Full Chromium in new headless mode, which gets a real GPU adapter for
   * WebGPU. The default headless shell has none; the map pages keep it so
   * their golden images don't move.
   */
  readonly webgpu?: boolean;
  /** Another checkout's root to serve the game from, for before/after shots. */
  readonly root?: string;
  /**
   * Turns off Chromium's vsync and frame-rate limit, so requestAnimationFrame
   * is not pinned to 60 fps while timing. Frame cost itself is read with
   * cityPage.measurePipelined (the number to quote) and cityPage.measureSync
   * (the breakdown), neither of which waits for vsync.
   */
  readonly unthrottled?: boolean;
}

/** Chromium flags the harness adds for timing runs (see HarnessOptions.unthrottled). */
export const UNTHROTTLED_ARGS = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];

/** Starts the game's dev server and headless Chromium. */
export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  let server: ViteDevServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await createServer({
      root: join(options.root ?? REPO_ROOT, 'packages/game'),
      logLevel: 'error',
      clearScreen: false,
      server: { port: 0, hmr: false, watch: null },
    });
    await server.listen();
    const base = server.resolvedUrls?.local[0];
    if (base === undefined) {
      throw new Error('Vite dev server did not report a URL');
    }
    const launchArgs = options.unthrottled === true ? UNTHROTTLED_ARGS : [];
    browser = await chromium.launch({
      headless: true,
      ...(options.webgpu === true ? { channel: 'chromium' as const } : {}),
      ...(launchArgs.length === 0 ? {} : { args: [...launchArgs] }),
    });
    const started = { server, browser, base };
    return {
      browser,
      launchArgs,
      base,
      open: async (options) => openGamePage(started.browser, started.base, options),
      async close() {
        await started.browser.close();
        await started.server.close();
      },
    };
  } catch (error) {
    await browser?.close();
    await server?.close();
    throw error;
  }
}

/**
 * Opens the page on a save or a seed, paused with no HUD, and waits for the
 * page contract's data-ready. Throws on data-error, closing the page.
 */
export async function openGamePage(
  browser: Browser,
  base: string,
  options: OpenOptions | OpenSeedOptions,
): Promise<GamePage> {
  const page = await browser.newPage({
    viewport: { width: options.width, height: options.height },
  });
  try {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));
    const source: Record<string, string> = {};
    if ('saveText' in options) {
      const { saveText } = options;
      await page.route(`**/saves/${SHOT_SAVE}`, async (route) =>
        route.fulfill({ body: saveText, contentType: 'application/json' }),
      );
      source['save'] = SHOT_SAVE;
    } else {
      source['seed'] = String(options.seed);
    }

    const query = new URLSearchParams({
      ...source,
      hud: '0',
      speed: '0',
      mode: 'map',
      ...options.params,
    });
    await page.goto(`${base}?${query.toString()}`);
    await page
      .waitForFunction(
        `document.documentElement.dataset.ready === 'true' ||
         document.documentElement.dataset.error !== undefined`,
        undefined,
        { timeout: READY_TIMEOUT_MS },
      )
      .catch(() => {
        throw new Error(`Page not ready after ${String(READY_TIMEOUT_MS / 1000)} s`);
      });
    // Strings, not functions: this package has no DOM types.
    const pageError = await page.evaluate<string | undefined>(
      'document.documentElement.dataset.error',
    );
    if (pageError !== undefined) {
      throw new Error(`Page error: ${pageError}`);
    }
    const state = await page.evaluate<PageState>(
      '({ tick: neonTransit.tick, clock: neonTransit.clock, moving: neonTransit.moving, backend: neonTransit.backend, city: neonTransit.city })',
    );
    return {
      page,
      state,
      errors,
      hash: async () => page.evaluate<string>('neonTransit.hash()'),
    };
  } catch (error) {
    await page.close();
    throw error;
  }
}

/**
 * Starts the game's dev server and headless Chromium, opens the page on the
 * given save paused with no HUD, waits for the page contract's data-ready,
 * runs `use`, and always closes both.
 */
export async function withGamePage<T>(
  options: OpenOptions | OpenSeedOptions,
  use: (game: GamePage) => Promise<T>,
  harnessOptions: HarnessOptions = {},
): Promise<T> {
  const harness = await startHarness(harnessOptions);
  try {
    return await use(await harness.open(options));
  } finally {
    await harness.close();
  }
}
