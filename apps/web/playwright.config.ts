import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: './e2e', timeout: 60_000, retries: 1, use: { baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3800', trace: 'retain-on-failure' } });
