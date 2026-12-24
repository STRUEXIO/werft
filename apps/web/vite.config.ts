import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { localeAssets } from './localeAssets.js';

/**
 * List of all assets of this build for the service worker (Audit F13): separately loaded parts (notes, table,
 * storage...) are not in the index.html, but should remain available offline and not be deleted as "old".
 */
function assetList(): Plugin {
  return {
    name: 'werft-asset-list',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && !f.endsWith('.map'))
        .map((f) => `/${f}`)
        .sort();
      this.emitFile({ type: 'asset', fileName: 'asset-list.json', source: JSON.stringify(files) });
    },
  };
}

/**
 * Precompressed versions (.br,.gz) for text assets – the server delivers them depending on the accept encoding
 * (`precompressed`). Saves about two thirds of the data on the first load, without computing time per request;
 * important on the mobile phone.
 */
function precompress(): Plugin {
  let outDir = 'dist';
  return {
    name: 'werft-precompress',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const root = path.resolve(__dirname, outDir);
      const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
      for (const file of walk(root)) {
        if (!/\.(js|mjs|css|json|svg|html|webmanifest|txt)$/.test(file)) continue;
        const data = fs.readFileSync(file);
        if (data.length < 1024) continue;
        fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }));
        fs.writeFileSync(`${file}.gz`, zlib.gzipSync(data, { level: 9 }));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localeAssets(), assetList(), precompress()],
  resolve: {
    alias: {
      // Use the TypeScript source text of the common packages directly in the browser (such as KaBa)
      '@werft/contracts': path.resolve(__dirname, '../../packages/contracts/src/index.ts'),
      '@werft/domain': path.resolve(__dirname, '../../packages/domain/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: { '/api': { target: 'http://localhost:3000', ws: true } },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    rollupOptions: {
      output: {
        // Basic libraries in their own, long cacheable packages
        manualChunks: { react: ['react', 'react-dom'], tanstack: ['@tanstack/react-query', '@tanstack/react-router'] },
      },
    },
  },
});
