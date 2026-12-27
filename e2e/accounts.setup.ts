// Runs before every other browser test, on an empty database: creates the first admin through
// the first-run page, then the shared accounts, and saves a signed-in browser state for each.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { expect, test as setup } from '@playwright/test';

import { ACCOUNTS, PASSWORD, TOKEN_FILE, otherBrowser, rest, setUpTwoFactor, signIn } from './world';

setup('first-run setup creates the admin, who can then create the other accounts', async ({ page, browser }) => {
  const { admin, writer, reader, agent } = ACCOUNTS;
  mkdirSync(dirname(TOKEN_FILE), { recursive: true });

  // A new instance sends everyone to the setup form.
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Set up Toralane' })).toBeVisible();
  await page.getByLabel('Username').fill(admin.username);
  await page.getByLabel('Display name').fill(admin.name);
  await page.getByLabel('Email').fill(admin.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create admin account' }).click();

  // An admin must have two-factor authentication: the first thing they meet is its setup, and
  // nothing else is offered until it is done.
  await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeVisible();
  await expect(page.getByText('Admins must turn on two-factor authentication. Set it up to continue.')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  // Tests use the admin's saved session, so nothing needs the key again.
  const { codes } = await setUpTwoFactor(page, 'Continue');
  expect(codes).toHaveLength(10);
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  await expect(page.getByText('No projects yet. Create the first one.')).toBeVisible();
  await page.context().storageState({ path: admin.state });

  // A token for the REST helper.
  await page.goto('/account');
  await page.getByLabel('Token name').fill('Browser tests');
  await page.getByRole('button', { name: 'Create token' }).click();
  const token = await page.getByTestId('new-token').locator('code').innerText();
  writeFileSync(TOKEN_FILE, token.trim());

  for (const person of [writer, reader]) {
    await rest('POST', '/accounts', {
      username: person.username,
      name: person.name,
      email: person.email,
      password: PASSWORD,
      role: person.role,
    });
    const theirs = await otherBrowser(browser);
    await signIn(theirs, person.email);
    await theirs.context().storageState({ path: person.state });
    await theirs.context().close();
  }
  await rest('POST', '/accounts', { username: agent.username, name: agent.name, role: agent.role, is_agent: true });

  // Setup is over: the sign-in page no longer offers it.
  const login = await otherBrowser(browser);
  await login.goto('/login');
  await expect(login.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await expect(login.getByLabel('Username')).toHaveCount(0);
  await login.context().close();
});
