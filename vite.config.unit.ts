import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      exclude: ['lib/**/vendor/**'],
      include: ['lib/**/*.ts'],
    },
  },
});
