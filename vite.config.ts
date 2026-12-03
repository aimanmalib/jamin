import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import en from './lang/en.json' with { type: 'json' };
import ms from './lang/ms.json' with { type: 'json' };
import { loadConfig } from './src/config.js';
import { shareMetaPlugin } from './src/deploy/share-meta.js';

// The web app lives in web/ and reads config/, lang/, examples/, contracts/ and the compiled artifacts from the
// repository root, so the root is the Vite root. `npm run build` compiles the contracts first.
// The page title, description and link preview tags come from config/jamin.json and lang/ (decision 0031).
export default defineConfig({
  plugins: [react(), shareMetaPlugin(loadConfig().site, { en, ms })],
  build: { outDir: 'dist', assetsDir: 'assets', sourcemap: false, chunkSizeWarningLimit: 4000 },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
