import { defineConfig } from 'vite';

// Relative base so the build works from any static host or subfolder (e.g. GitHub Pages).
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 900 },
});
