import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? 18787);
const dataDir = process.env.PLAYWRIGHT_DATA_DIR ?? fs.mkdtempSync(path.join(os.tmpdir(), 'strata-e2e-'));
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `node --import tsx server/index.ts`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      STRATA_DATA_DIR: dataDir,
      STRATA_RUNNERS: 'local',
      STRATA_MODE: 'local',
      STRATA_PUBLIC_URL: baseURL,
      NODE_ENV: 'production',
    },
  },
});
