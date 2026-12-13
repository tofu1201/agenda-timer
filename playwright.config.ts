import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser', timeout: 40_000, workers: 1,
  use: { baseURL: process.env.APP_URL || 'http://127.0.0.1:5173', channel: process.platform === 'darwin' ? 'chrome' : undefined, headless: true, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
});
