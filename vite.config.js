import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const input = {
  coral: resolve(__dirname, 'coral.html')
};
if (existsSync(resolve(__dirname, 'flap-coral.html'))) {
  input.flapCoral = resolve(__dirname, 'flap-coral.html');
}
if (existsSync(resolve(__dirname, 'index.html'))) {
  input.main = resolve(__dirname, 'index.html');
}

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input
    }
  },
  server: {
    port: 5173,
    strictPort: false
  },
  preview: {
    port: 4173,
    strictPort: false
  }
});
