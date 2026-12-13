import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  outDir: 'dist',
  format: ['cjs'],
  target: 'node20',
  platform: 'node',
  sourcemap: true,
  clean: true,
  splitting: false,
  minify: false,
  shims: false,
  dts: false,
  treeshake: true,
  // Loaded at run time from the user's project by `locin check`, never bundled.
  external: ['playwright', 'playwright-core', '@playwright/test'],
});
