import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Product tests only. Spike apps under spikes/ have no tests.
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
