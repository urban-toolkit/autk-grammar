import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@urban-toolkit/deckgl-grammar': path.resolve(__dirname, '../adapters/deckgl/src/index.ts'),
    },
  },
  optimizeDeps: {
    exclude: [
      '@urban-toolkit/the-urban-grammar',
      '@urban-toolkit/autk-grammar',
      '@urban-toolkit/autk-db',
      '@urban-toolkit/deckgl-grammar',
      '@duckdb/duckdb-wasm',
    ],
    // autk-db is served as it is, so Vite does not bundle what it imports. autk-db 5 imports turf, whose CommonJS
    // dependencies (fast-deep-equal among them) the browser can load only once Vite bundles them.
    include: ['@urban-toolkit/autk-db > @turf/turf'],
  },
  server: {
    fs: { allow: ['..'] },
    open: '/',
    cors: {
      origin: '*',
      allowedHeaders: 'Range, Content-Type, Authorization',
      exposedHeaders: 'Content-Range',
    },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
