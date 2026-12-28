import { defineConfig } from 'vitest/config';

// Pinned so local runs and CI use the same mongod (matches the mongo:8.0.x Docker image).
process.env.MONGOMS_VERSION ??= '8.0.17';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./src/test/no-external-ai.ts', './src/test/gym-scope.ts'],
    globalSetup: ['./src/test/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
