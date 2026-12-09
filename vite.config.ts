import type { Connect } from 'vite';
import { defineConfig, type Plugin } from 'vite';
import { handleFetch } from './server/fetch-proxy';
import { handleRender, handleRenderFile } from './server/render';

/** Local helpers for importing from links (see server/). Run in dev and preview only. */
function linkImport(): Plugin {
  const mount = (m: Connect.Server) => {
    m.use('/api/render-file', (req, res) => handleRenderFile(req, res));
    m.use('/api/render', (req, res) => void handleRender(req, res));
    m.use('/api/fetch', (req, res) => void handleFetch(req, res));
  };
  return {
    name: 'comic-reader-link-import',
    configureServer: (server) => mount(server.middlewares),
    configurePreviewServer: (server) => mount(server.middlewares),
  };
}

export default defineConfig({
  plugins: [linkImport()],
  worker: { format: 'es' },
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['pdfjs-dist'] },
  server: { port: 5180 },
});
