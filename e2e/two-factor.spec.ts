// Two-factor sign-in (TL-28): a code from an authenticator app after the password.
import type { Page } from '@playwright/test';

import { PASSWORD, announcement, answer, codeFor, expect, makePerson, otherBrowser, rest, setUpTwoFactor, signIn, test } from './world';

// Each test signs in as its own throwaway person.
test.use({ storageState: { cookies: [], origins: [] } });

const signOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
};
/** Types the email and password; what comes next is the test's business. */
const password = async (page: Page, email: string) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
};
const codeBox = (page: Page) => page.getByLabel('Code from your authenticator app');
/** A person who has turned two-factor authentication on, signed in. */
async function withTwoFactor(page: Page) {
  const me = await makePerson();
  await signIn(page, me.email);
  await page.goto('/two-factor');
  return { me, ...(await setUpTwoFactor(page)) };
}

test.describe('two-factor authentication', () => {
  test('it is set up from the Account page with a key that can be read, and is on after a code', async ({ page }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    await page.goto('/account');
    const section = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'Two-factor authentication' }) });
    await expect(section.getByText('Off.')).toBeVisible();
    await section.getByRole('link', { name: 'Manage two-factor authentication' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeVisible();
    await expect(page).toHaveTitle('Two-factor authentication - Toralane');
    await expect(page.getByRole('main').getByText('Two-factor authentication is off.')).toBeVisible();

    await page.getByRole('button', { name: 'Set up two-factor authentication' }).click();
    // Focus goes to the step's heading; the QR code has a text alternative and the key is text.
    await expect(page.getByRole('heading', { level: 2, name: 'Set up your authenticator app' })).toBeFocused();
    await expect(page.getByRole('img', { name: 'QR code of the setup key' })).toBeVisible();
    const key = await page.getByLabel('Setup key').inputValue();
    expect(key).toMatch(/^[A-Z2-7]{32}$/);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy setup key' }).click();
    await expect(announcement(page)).toHaveText('Setup key copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(key);

    // A wrong code says so, next to the field, and keeps the setup open.
    await page.getByLabel('Code from the app').fill('000000');
    await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
    await expect(page.getByRole('alert')).toContainText('not the code the authenticator app shows now');
    await expect(page.getByLabel('Code from the app')).toBeFocused();
    await expect(page.getByLabel('Setup key')).toHaveValue(key);

    await page.getByLabel('Code from the app').fill(await codeFor(key));
    await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeFocused();
    await expect(announcement(page)).toHaveText('Two-factor authentication is on.');
    const codes = await page.getByRole('main').getByRole('listitem').allTextContents();
    expect(codes).toHaveLength(10);
    for (const code of codes) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    await page.getByRole('button', { name: 'Copy recovery codes' }).click();
    await expect(announcement(page)).toHaveText('Recovery codes copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(codes.join('\n'));

    // They are shown once.
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeFocused();
    await expect(page.getByRole('main').getByText('Two-factor authentication is on.', { exact: true })).toBeVisible();
    await expect(page.getByText('10 recovery codes left.')).toBeVisible();
    await expect(page.getByText(codes[0])).toHaveCount(0);
    await page.goto('/account');
    await expect(section.getByText('On. 10 recovery codes left.')).toBeVisible();
  });

  test('signing in asks for a code after the password, and a recovery code works once', async ({ page }) => {
    const { me, key, codes } = await withTwoFactor(page);
    await signOut(page);

    await password(page, me.email);
    await expect(page.getByRole('heading', { level: 1, name: 'Enter your code' })).toBeVisible();
    await expect(codeBox(page)).toBeFocused();
    // Nothing is signed in yet.
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);

    await codeBox(page).fill('000000');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('That code is not right. Try the next code from the app, or a recovery code.');
    await expect(codeBox(page)).toBeFocused();

    await codeBox(page).fill(await codeFor(key));
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await signOut(page);

    // A recovery code in place of the app's code.
    await password(page, me.email);
    await codeBox(page).fill(codes[2]);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await page.goto('/two-factor');
    await expect(page.getByText('9 recovery codes left.')).toBeVisible();
    await signOut(page);
    await password(page, me.email);
    await codeBox(page).fill(codes[2]);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('That code is not right.');

    // Back returns to the email and password.
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.getByLabel('Email')).toBeFocused();
  });

  test('a wrong password does not reveal that a code would be asked for', async ({ page }) => {
    const { me } = await withTwoFactor(page);
    await signOut(page);
    await page.goto('/login');
    await page.getByLabel('Email').fill(me.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('That email and password do not match an account.');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  });

  test('the password alone opens no session, whichever door is tried', async ({ page }) => {
    const { me } = await withTwoFactor(page);
    await signOut(page);
    const origin = new URL(page.url()).origin;
    // The sign-in library's own endpoint is closed.
    const direct = await page.request.post('/api/auth/sign-in/email', {
      data: { email: me.email, password: PASSWORD },
      headers: { origin },
    });
    expect(direct.status()).toBe(404);
    const ours = await page.request.post('/api/sign-in', { data: { email: me.email, password: PASSWORD }, headers: { origin } });
    expect(await ours.json()).toEqual({ status: 'code_required' });
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('turning it off needs the password; afterwards no code is asked for', async ({ page }) => {
    const { me } = await withTwoFactor(page);
    await page.getByLabel('Current password').fill('not-the-password');
    await page.getByRole('button', { name: 'Turn off two-factor authentication' }).click();
    await expect(announcement(page)).toHaveText('Error: The current password is not correct. Nothing was changed.');
    await expect(page.getByRole('main').getByText('Two-factor authentication is on.', { exact: true })).toBeVisible();

    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Turn off two-factor authentication' }).click();
    await expect(announcement(page)).toHaveText('Two-factor authentication is off.');
    await expect(page.getByRole('main').getByText('Two-factor authentication is off.', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeFocused();
    await signOut(page);
    await signIn(page, me.email);
  });

  test('setting it up on a new device needs the password and replaces the key and the codes', async ({ page }) => {
    const { me, key, codes } = await withTwoFactor(page);
    await page.getByRole('button', { name: 'Set up on a new device' }).click();
    // The browser stops at the empty password.
    await expect(page.getByLabel('Current password')).toBeFocused();
    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Set up on a new device' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Set up your authenticator app' })).toBeFocused();
    const next = await page.getByLabel('Setup key').inputValue();
    expect(next).not.toBe(key);
    await page.getByLabel('Code from the app').fill(await codeFor(next));
    await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeFocused();
    const fresh = await page.getByRole('main').getByRole('listitem').allTextContents();
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(codes[0]);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await signOut(page);
    await signIn(page, me.email, PASSWORD, next);
  });

  test('setup can be cancelled, and nothing changes', async ({ page }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    await page.goto('/two-factor');
    await page.getByRole('button', { name: 'Set up two-factor authentication' }).click();
    await expect(page.getByLabel('Setup key')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByLabel('Setup key')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set up two-factor authentication' })).toBeFocused();
    await expect(page.getByRole('main').getByText('Two-factor authentication is off.')).toBeVisible();
  });

  test('new recovery codes replace the old ones, after asking', async ({ page }) => {
    const { codes } = await withTwoFactor(page);
    await page.getByRole('button', { name: 'New recovery codes' }).click();
    await answer(page, 'Replace your recovery codes?', 'Replace codes');
    await expect(page.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeFocused();
    await expect(announcement(page)).toHaveText('New recovery codes made. The old ones no longer work.');
    const fresh = await page.getByRole('main').getByRole('listitem').allTextContents();
    expect(fresh).toHaveLength(10);
    expect(fresh.some((code) => codes.includes(code))).toBe(false);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('10 recovery codes left.')).toBeVisible();
  });

  test('an admin must set it up before anything else, and cannot turn it off', async ({ page }) => {
    const me = await makePerson();
    await rest('PATCH', `/accounts/${me.username}`, { role: 'admin' });
    await password(page, me.email);
    await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeVisible();
    await expect(page.getByText('Admins must turn on two-factor authentication. Set it up to continue.')).toBeVisible();
    // Nothing else is on offer, whatever the address.
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await page.goto('/people');
    await expect(page.getByRole('heading', { level: 1, name: 'Two-factor authentication' })).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

    const { key } = await setUpTwoFactor(page, 'Continue');
    // The page that was asked for is there now.
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    await expect(page.getByRole('navigation')).toBeVisible();

    await page.goto('/two-factor');
    await expect(page.getByText('Admins must keep two-factor authentication on.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn off two-factor authentication' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Set up on a new device' })).toBeVisible();
    await signOut(page);
    await signIn(page, me.email, PASSWORD, key);
  });

  test('an admin resets it for a person who lost their device', async ({ page, browser }) => {
    const { me } = await withTwoFactor(page);
    await signOut(page);
    const context = await browser.newContext({ storageState: (await import('./world')).ACCOUNTS.admin.state });
    const admin = await context.newPage();
    await admin.goto(`/people/${me.username}`);
    await expect(admin.getByRole('main').getByText('Two-factor authentication is on.')).toBeVisible();
    await admin.getByRole('button', { name: 'Reset two-factor authentication' }).click();
    await answer(admin, `Reset two-factor authentication for ${me.name}?`, 'Reset');
    await expect(announcement(admin)).toHaveText(`Two-factor authentication reset for ${me.name}.`);
    await expect(admin.getByRole('main').getByText('Two-factor authentication is off.')).toBeVisible();
    // The button is gone: focus is on the section's heading.
    await expect(admin.getByRole('heading', { level: 2, name: 'Two-factor authentication' })).toBeFocused();
    await expect(admin.getByRole('button', { name: 'Reset two-factor authentication' })).toHaveCount(0);
    await context.close();

    const theirs = await otherBrowser(browser);
    await signIn(theirs, me.email);
    await theirs.context().close();
  });
});
