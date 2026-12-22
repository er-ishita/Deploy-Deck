import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e', workers: 1, timeout: 45000,
  use: { baseURL: 'http://localhost:5186' },
  webServer: {
    command: 'npm run dev', url: 'http://localhost:5186', timeout: 90000,
    reuseExistingServer: false, env: { MONITORING_ENABLED: 'false' },
  },
});
