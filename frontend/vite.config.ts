import { defineConfig } from 'vite';

export default defineConfig({
  // The Go server embeds this directory. public/.gitkeep keeps it in git.
  build: { outDir: '../backend/static', emptyOutDir: true },
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
