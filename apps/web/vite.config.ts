import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = path.dirname(fileURLToPath(import.meta.url));
const isOsiMobileBuild = process.env.VITE_OSI_MOBILE === '1';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: isOsiMobileBuild ? path.resolve(webDir, 'dist-ios') : path.resolve(webDir, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: isOsiMobileBuild
        ? {
            main: path.resolve(webDir, 'index.html'),
          }
        : {
            main: path.resolve(webDir, 'index.html'),
            download: path.resolve(webDir, 'download/index.html'),
            guide: path.resolve(webDir, 'guide/index.html'),
          },
    },
  },
  resolve: {
    alias: [
      { find: /^@sigcurve\/stat-core$/, replacement: path.resolve(webDir, '../../packages/stat-core/src/index.ts') },
      { find: /^@sigcurve\/stat-core\/schema$/, replacement: path.resolve(webDir, '../../packages/stat-core/src/schema/index.ts') },
      { find: /^@sigcurve\/stat-data$/, replacement: path.resolve(webDir, '../../packages/stat-data/src/index.ts') },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
