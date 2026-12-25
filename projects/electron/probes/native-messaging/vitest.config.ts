import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  test: {
    name: 'electron-native-messaging-probe',
    environment: 'node',
    include: ['*.test.ts'],
  },
});
