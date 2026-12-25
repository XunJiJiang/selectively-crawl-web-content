import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'electron',
    environment: 'node',
    include: ['main/**/*.test.ts', 'build/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**', 'out/**', 'release/**'],
  },
});
