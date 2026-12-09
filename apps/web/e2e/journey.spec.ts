import { expect, test } from '@playwright/test';

const login = async (page: import('@playwright/test').Page, email: string) => {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel(/password/i).fill('Password123!');
  await page.getByRole('button', { name: /sign in/i }).click();
};

test('procurement lands on purchasing and cannot open quality', async ({ page }) => {
  await login(page, 'proc1@supplysphere.test');
  await expect(page).toHaveURL(/\/purchasing/);
  await page.goto('/quality');
  await expect(page).toHaveURL(/forbidden/);
});

test('supplier sees only the supplier portal', async ({ page }) => {
  await login(page, 'supplier1@supplysphere.test');
  await expect(page).toHaveURL(/\/supplier-portal/);
  await page.goto('/inventory');
  await expect(page).toHaveURL(/forbidden/);
});

test('planner lands on production', async ({ page }) => {
  await login(page, 'planner1@supplysphere.test');
  await expect(page).toHaveURL(/\/production/);
});
