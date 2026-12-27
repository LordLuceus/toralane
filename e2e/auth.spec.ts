import { ACCOUNTS, PASSWORD, expect, signIn, test } from './world';

test.describe('signing in', () => {
  // These start signed out.
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const path of ['/', '/search', '/people', '/people/ada', '/account', '/p/ANY']) {
    test(`${path} sends a signed-out visitor to the sign-in page`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
      await expect(page).toHaveTitle('Sign in - Toralane');
      // Nothing about the account shows in the header.
      await expect(page.getByRole('navigation')).toHaveCount(0);
    });
  }

  test('a wrong password is refused with a message', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(ACCOUNTS.writer.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('That email and password do not match an account.');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('signing in shows who you are; signing out ends the session', async ({ page }) => {
    await signIn(page, ACCOUNTS.writer.email, PASSWORD);
    await expect(page.getByRole('link', { name: 'Wes Writer (member)' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('the REST API does not accept the browser session', async ({ page }) => {
    await signIn(page, ACCOUNTS.writer.email, PASSWORD);
    const res = await page.request.get('/api/v1/whoami');
    expect(res.status()).toBe(401);
  });
});
