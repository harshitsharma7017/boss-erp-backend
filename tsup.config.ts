import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  clean: true,
  // @boss/shared is consumed as TypeScript source, so bundle it.
  noExternal: ['@boss/shared'],
});
