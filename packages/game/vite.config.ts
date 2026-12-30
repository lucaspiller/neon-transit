import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vite';

const SAVES_DIR = fileURLToPath(new URL('../../saves/', import.meta.url));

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

export default defineConfig({
  plugins: [serveSaves()],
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
