import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

test('owner configures an environment, inspects a failure and signs back in', async ({ page }) => {
  const db = new PrismaClient();
  const email = `e2e-${randomUUID()}@example.com`;
  const password = randomUUID();
  const value = randomUUID();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  async function credentials() {
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
  }
  try {
    await page.goto('/');
    await button('Create account').click();
    await credentials();
    await button('Create account').click();
    await button('New project').click();
    await page.getByLabel('Create project').fill('Dashboard test');
    await button('Create project').click();
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    await page.getByLabel('Variable name').fill('DEMO_VALUE');
    await page.getByLabel('New value').fill(value);
    await button('Save variable').click();
    await expect(page.getByText('DEMO_VALUE', { exact: true })).toBeVisible();
    await expect(page.getByLabel('New value')).toHaveValue('');
    const environmentId = await page.getByLabel('Environment', { exact: true }).inputValue();
    await db.deployment.create({ data: { environmentId, commitSha: 'ab'.repeat(20), status: 'FAILED',
      source: 'test/example', branch: 'main', buildLog: 'Fixture build failed' } });
    await expect(page.getByText('Fixture build failed')).toBeVisible({ timeout: 10000 });
    await button('All projects').click();
    await expect(page.getByRole('alert')).toContainText('Deployment failed', { timeout: 15000 });
    await button('View history').click();
    await expect(page.getByText('Fixture build failed')).toBeVisible();
    await button('Sign out').click();
    await credentials();
    await button('Sign in').click();
    await expect(page.getByRole('button', { name: /Dashboard test No repository/ })).toBeVisible();
    await expect(page.locator('body')).not.toContainText(value);
  } finally {
    await page.close();
    await db.organization.deleteMany({ where: { memberships: { some: { user: { email } } } } });
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
