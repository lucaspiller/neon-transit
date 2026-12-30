import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vite';

const SAVES_DIR = fileURLToPath(new URL('../../saves/', import.meta.url));

/** A hash of the sim's source (not its tests): clips made with other sim code may not show what they say. */
function simFingerprint(): string {
  const dir = fileURLToPath(new URL('../sim/src/', import.meta.url));
  const hash = createHash('sha256');
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))
    .sort()) {
    hash.update(name).update(readFileSync(dir + name));
  }
  return hash.digest('hex').slice(0, 16);
}

/** Serves GET /sim-fingerprint: simFingerprint() now, for the movement viewer to check its clips against. */
function serveSimFingerprint(): Plugin {
  const handle: Connect.NextHandleFunction = (request, response, next) => {
    if (request.url !== '/sim-fingerprint') {
      next();
      return;
    }
    response.setHeader('Content-Type', 'text/plain');
    response.end(simFingerprint());
  };
  return {
    name: 'serve-sim-fingerprint',
    configureServer: (server) => {
      server.middlewares.use(handle);
    },
    configurePreviewServer: (server) => {
      server.middlewares.use(handle);
    },
  };
}

/** Clips being made by yarn motion-clips, while they are. */
let makingClips: Promise<void> | undefined;

/** Whether saves/motion-clips.json exists and was made with the sim code there is now. */
async function clipsFresh(): Promise<boolean> {
  try {
    const clips = JSON.parse(await readFile(`${SAVES_DIR}motion-clips.json`, 'utf8')) as {
      sim?: string;
    };
    return clips.sim === simFingerprint();
  } catch {
    return false;
  }
}

/**
 * Before serving saves/motion-clips.json, runs yarn motion-clips (about 20 s) when the
 * clips are missing or were made with other sim code. They are not committed, so
 * every new checkout or worktree would otherwise open the movement viewer empty.
 */
function makeMotionClips(): Plugin {
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const handle: Connect.NextHandleFunction = (request, _response, next) => {
    if (!(request.url ?? '').startsWith('/saves/motion-clips.json')) {
      next();
      return;
    }
    makingClips ??= clipsFresh()
      .then(async (fresh) => {
        if (fresh) {
          return;
        }
        console.warn('Making the movement clips (yarn motion-clips)…');
        await promisify(execFile)('node', ['packages/cli/src/motion-clips.ts'], { cwd: repo });
      })
      .catch((error: unknown) => {
        console.error('yarn motion-clips failed:', error);
      })
      .finally(() => {
        makingClips = undefined;
      });
    makingClips.then(() => {
      next();
    }, next);
  };
  return {
    name: 'make-motion-clips',
    configureServer: (server) => {
      server.middlewares.use(handle);
    },
  };
}

/**
 * Serves GET /saves/<file> from the repo's saves/ directory, in dev and
 * preview, so the page can load the same saves as the Node tools.
 */
function serveSaves(): Plugin {
  const handle: Connect.NextHandleFunction = (request, response, next) => {
    const match = /^\/saves\/([^/?#]*)/.exec(request.url ?? '');
    if (match === null) {
      next();
      return;
    }
    let name = '';
    try {
      name = decodeURIComponent(match[1] ?? '');
    } catch {
      // Malformed escapes fall through to the name check below.
    }
    // A plain file name only: no slashes, no leading dot, so no traversal.
    if (!/^[\w-][\w.-]*$/.test(name)) {
      response.statusCode = 400;
      response.end('Bad save name');
      return;
    }
    readFile(SAVES_DIR + name).then(
      (data) => {
        response.setHeader('Content-Type', 'application/json');
        response.setHeader('Cache-Control', 'no-store');
        response.end(data);
      },
      () => {
        response.statusCode = 404;
        response.end(`No save named ${name}`);
      },
    );
  };
  return {
    name: 'neon-transit-saves',
    configureServer(server) {
      server.middlewares.use(handle);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handle);
    },
  };
}

/**
 * Serves Road Lab (packages/roadlab-editor) at /roadlab/ in dev, so it opens from the
 * game's page links without a second dev server. Its own `yarn roadlab` still works.
 */
function serveRoadLab(): Plugin {
  const dir = fileURLToPath(new URL('../roadlab-editor/', import.meta.url));
  return {
    name: 'serve-road-lab',
    configureServer: (server) => {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? '';
        if (!/^\/roadlab\/?(?:[?#]|$)/.test(url)) {
          next();
          return;
        }
        readFile(`${dir}index.html`, 'utf8')
          .then(async (html) =>
            server.transformIndexHtml(
              url,
              html.replace('"/src/main.ts"', `"/@fs${dir}src/main.ts"`),
            ),
          )
          .then((html) => {
            response.setHeader('Content-Type', 'text/html');
            response.end(html);
          }, next);
      });
    },
  };
}

export default defineConfig({
  plugins: [serveRoadLab(), makeMotionClips(), serveSaves(), serveSimFingerprint()],
  build: {
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        asset: fileURLToPath(new URL('asset.html', import.meta.url)),
        city: fileURLToPath(new URL('city.html', import.meta.url)),
        motion: fileURLToPath(new URL('motion.html', import.meta.url)),
      },
    },
  },
  // Module workers, so the worker can share chunks with the page.
  worker: { format: 'es' },
});
