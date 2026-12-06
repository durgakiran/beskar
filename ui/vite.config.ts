import { defineConfig, loadEnv, type Plugin } from 'vite';
import { securityPolicyPlugin } from './security-policy';
import react from '@vitejs/plugin-react';
import path from 'path';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';

// Docker's /packages/editor contains the PDF-only build. Its main editor and
// styles come from node_modules (optionally overlaid by builder-local-packages).
// Use workspace outputs together, so a partial build cannot split the package.
const workspaceEditorDist = path.resolve(__dirname, '../packages/editor/dist');
const hasWorkspaceEditor = ['index.mjs', 'styles.css', 'index.css']
  .every(file => existsSync(path.join(workspaceEditorDist, file)));
const workspaceBoardDist = path.resolve(__dirname, '../packages/glideboard/dist');
const workspaceDrawingDist = path.resolve(__dirname, '../packages/glideline/dist');
const hasWorkspaceWhiteboard = [
  path.join(workspaceBoardDist, 'index.js'),
  path.join(workspaceBoardDist, 'styles.css'),
  path.join(workspaceDrawingDist, 'index.js'),
].every(file => existsSync(file));

function pdfAssets(): Plugin {
  const directories = ['cmaps', 'iccs', 'standard_fonts', 'wasm'];
  const assets = Promise.all(directories.map(async (directory) => {
    const root = new URL(`./node_modules/pdfjs-dist/${directory}/`, import.meta.url);
    return (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map(({ name }) => [`/pdf-assets/${directory}/${name}`, new URL(name, root)] as const);
  })).then((entries) => new Map(entries.flat()));

  return {
    name: 'whiteboard-pdf-assets',
    async configureServer(server) {
      const files = await assets;
      server.middlewares.use(async (request, response, next) => {
        const url = files.get(request.url?.split('?')[0]);
        if (!url || request.method !== 'GET') return next();
        try {
          response.setHeader('Content-Type', url.pathname.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
          response.end(await readFile(url));
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      for (const [assetPath, url] of await assets) {
        this.emitFile({ type: 'asset', fileName: assetPath.slice(1), source: await readFile(url) });
      }
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), pdfAssets(), securityPolicyPlugin(mode === 'desktop', loadEnv(mode, process.cwd(), 'VITE_'))],
  // Desktop API requests use the native proxy and its runtime server config.
  ...(mode === 'desktop' ? {
    define: Object.fromEntries([
      'VITE_USER_SERVER_URL', 'VITE_EDITOR_SERVER_URL',
      'VITE_API_BASE_URL', 'VITE_API_URL',
    ].map(name => [`import.meta.env.${name}`, JSON.stringify('/api/v1')])),
  } : {}),
  resolve: {
    alias: {
      '@durgakiran/editor/pdf': path.resolve(__dirname, '../packages/editor/dist/pdf.mjs'),
      ...(hasWorkspaceEditor ? {
        '@durgakiran/editor/styles.css': path.join(workspaceEditorDist, 'styles.css'),
        '@durgakiran/editor/index.css': path.join(workspaceEditorDist, 'index.css'),
        '@durgakiran/editor': path.join(workspaceEditorDist, 'index.mjs'),
      } : {}),
      ...(hasWorkspaceWhiteboard ? {
        '@durgakiran/glideboard/styles.css': path.join(workspaceBoardDist, 'styles.css'),
        '@durgakiran/glideboard': path.join(workspaceBoardDist, 'index.js'),
        '@durgakiran/glideline': path.join(workspaceDrawingDist, 'index.js'),
      } : {}),
      '@http/hooks':        path.resolve(__dirname, 'app/core/http/hooks'),
      '@http':              path.resolve(__dirname, 'app/core/http'),
      '@editor':            path.resolve(__dirname, 'app/core/editor'),
      '@components':        path.resolve(__dirname, 'app/components'),
      '@queries/space':     path.resolve(__dirname, 'app/core/queries/space'),
      '@/lib/utils':        path.resolve(__dirname, 'app/lib/utils/index.ts'),
      'app':                path.resolve(__dirname, 'app'),
    },
    dedupe: [
      '@tiptap/core',
      '@tiptap/pm',
      '@tiptap/react',
      'prosemirror-state',
      'prosemirror-view',
      'prosemirror-model',
      'prosemirror-transform',
      'y-prosemirror',
      'yjs',
      '@preact/signals',
      'preact',
      'react',
      'react-dom'
    ],
  },
  server: {
    proxy: {
      '/auth': { target: 'http://localhost:9095', changeOrigin: true },
      '/api/v1/media': { target: 'http://localhost:9245', changeOrigin: true },
      '/api':  { target: 'http://localhost:9095', changeOrigin: true },
      '/ws':   { target: 'ws://localhost:8086',  ws: true, changeOrigin: true },
    },
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/, /packages\/glideline\/dist/],
    },
    rollupOptions: {
      input: mode === 'desktop'
        ? { desktop: 'index.desktop.html' }
        : { main: 'index.html' },
    },
  },
}));
