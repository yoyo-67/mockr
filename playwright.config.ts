import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests-e2e',
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  globalSetup: './tests-e2e/global-setup.ts',
  timeout: 30_000,
});
