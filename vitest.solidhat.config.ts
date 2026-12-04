import { defineConfig } from 'vitest/config';
import { solidhatPreset } from '@solidcash/solidhat/vitest-preset';

export default defineConfig(solidhatPreset({"hardhat":3,"ethers":6}, {
  // Contract calls on the production-profile mock take seconds each.
  test: {
    include: ['test/**/*.test.{ts,js}'],
    testTimeout: 120_000,
    // Decision 0032: the repository key files are never read while tests run.
    env: {
      JAMIN_KERING: '1',
    },
  },
}));
