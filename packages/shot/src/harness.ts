import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import { chromium } from 'playwright';
import type { ViteDevServer } from 'vite';
import { createServer } from 'vite';
import { REPO_ROOT } from './args.ts';

const READY_TIMEOUT_MS = 20_000;
/** The page fetches this name; the harness answers with the save it was given. */
const SHOT_SAVE = '__shot__.json';

export interface PageState {
  readonly tick: number;
  readonly clock: string;
  readonly probes: number;
  readonly backend: string;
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

/**
 * Starts the game's dev server and headless Chromium, opens the page on the
 * given save paused with no HUD, waits for the page contract's data-ready,
 * runs `use`, and always closes both.
 */
export async function withGamePage<T>(
  options: OpenOptions,
  use: (game: GamePage) => Promise<T>,
): Promise<T> {
  let server: ViteDevServer | undefined;
  let browser: Browser | undefined;
  try {
    server = await createServer({
      root: join(REPO_ROOT, 'packages/game'),
      logLevel: 'error',
      clearScreen: false,
      server: { port: 0, hmr: false, watch: null },
    });
    await server.listen();
    const base = server.resolvedUrls?.local[0];
    if (base === undefined) {
      throw new Error('Vite dev server did not report a URL');
    }

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
      viewport: { width: options.width, height: options.height },
    });
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`**/saves/${SHOT_SAVE}`, async (route) =>
      route.fulfill({ body: options.saveText, contentType: 'application/json' }),
    );

    const query = new URLSearchParams({ save: SHOT_SAVE, hud: '0', speed: '0', ...options.params });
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
      '({ tick: neonTransit.tick, clock: neonTransit.clock, probes: neonTransit.probes, backend: neonTransit.backend })',
    );
    return await use({
      page,
      state,
      errors,
      hash: async () => page.evaluate<string>('neonTransit.hash()'),
    });
  } finally {
    await browser?.close();
    await server?.close();
  }
}
