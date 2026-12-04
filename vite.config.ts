/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5199,
    host: '127.0.0.1',
  },
  test: {
    include: ['test/**/*.test.ts'],
  },
});
