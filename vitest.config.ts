import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Decision 0032: the repository key files are never read while tests run.
    env: {
      JAMIN_KERING: '1',
    },
  },
});
