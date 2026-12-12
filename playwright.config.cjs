const { defineConfig } = require('playwright/test');

// Electron-hosted shells (VS Code, T3 Code, etc.) export ELECTRON_RUN_AS_NODE=1,
// which breaks Electron's browser launch flags unless cleared for test workers.
delete process.env.ELECTRON_RUN_AS_NODE;

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  workers: 1,
  fullyParallel: false,
  outputDir: 'artifacts/playwright',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  }
});
