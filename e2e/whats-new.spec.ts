import { readFileSync } from 'node:fs';

import {
  ACCOUNTS,
  expect,
  makePerson,
  notYetShownWhatsNew,
  otherBrowser,
  rest,
  routeAnnouncement,
  signIn,
  signInQuietly,
  test,
} from './world';

interface Release {
  version: string;
  date: string;
  changes: string[];
}
const releases: Release[] = JSON.parse(readFileSync(new URL('../src/core/release-notes.json', import.meta.url), 'utf8'));
const [latest] = releases;
const title = `What's new in version ${latest.version}`;

test.describe("what's new dialog", () => {
  // Each test signs in as its own throwaway person: the dialog must never open for the shared accounts.
  test.use({ storageState: { cookies: [], origins: [] } });

  /** Someone whose account was there before the running version. */
  const makeReturningPerson = async () => {
    const person = await makePerson();
    await notYetShownWhatsNew(person.username);
    return person;
  };

  test('the first page after an update opens the notes, with focus on their heading', async ({ page }) => {
    const me = await makeReturningPerson();
    await signInQuietly(page, me.email);
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    // Focus is on the heading, so a screen reader starts at the top and reads down. Nothing else names the dialog.
    await expect(dialog.getByRole('heading', { level: 2, name: title })).toBeFocused();
    await expect(dialog).not.toHaveAttribute('aria-describedby');
    await expect(dialog.getByRole('listitem')).toHaveText(latest.changes);
    // One step from the heading to the only control.
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  });

  test('closing it puts focus on the page heading, and it does not come back', async ({ page, browser }) => {
    const me = await makeReturningPerson();
    await signInQuietly(page, me.email);
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: title });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeFocused();

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Once per account, not once per browser. (`signIn` finds the page heading by role, which an open dialog would hide.)
    const other = await otherBrowser(browser);
    await signIn(other, me.email);
    await expect(other.getByRole('dialog')).toHaveCount(0);
    await other.context().close();
  });

  test('Escape closes it for good as well', async ({ page }) => {
    const me = await makeReturningPerson();
    await signInQuietly(page, me.email);
    await page.goto('/search');
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog.getByRole('heading', { level: 2, name: title })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeFocused();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('it opens right after signing in', async ({ page }) => {
    const me = await makeReturningPerson();
    await page.goto('/login');
    await page.getByLabel('Email').fill(me.email);
    await page.getByLabel('Password').fill('browser-test-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('dialog', { name: title })).toBeVisible();
  });

  test('someone whose account was created on this version is not shown it', async ({ page }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a page opened for one task is left alone; the notes wait for the next page load', async ({ page, project }) => {
    const me = await makeReturningPerson();
    await rest('PUT', `/accounts/${me.username}/grants/${project.key}`, { level: 'write' });
    const task = await project.task('Read me first');
    await signInQuietly(page, me.email);
    await page.goto(`/p/${project.key}?task=${task}`);
    await expect(page.getByRole('complementary').getByLabel('Title')).toHaveValue('Read me first');
    await page.waitForTimeout(500);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.goto('/');
    await expect(page.getByRole('dialog', { name: title })).toBeVisible();
  });

  test('it never opens in the middle of work, only when a page loads', async ({ page }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    // The server is updated while this page is open.
    await notYetShownWhatsNew(me.username);
    // Going to another page fetches the session again, and so does any save.
    await page.getByRole('link', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
    await page.getByRole('link', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('dialog', { name: title })).toBeVisible();
  });

  test('on a phone it fits the screen and scrolls inside itself', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    const me = await makeReturningPerson();
    await signInQuietly(page, me.email);
    await page.goto('/');
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(600);
    // The button is reachable even when the list is longer than the screen.
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("what's new page", () => {
  test('Account links to a page that lists every version, newest first', async ({ page }) => {
    await page.goto('/account');
    await expect(page.getByRole('heading', { level: 2, name: 'About Toralane' })).toBeVisible();
    await expect(page.getByText(`Version ${latest.version}.`)).toBeVisible();
    await page.getByRole('link', { name: "What's new", exact: true }).click();
    await expect(page).toHaveURL(/\/whats-new$/);
    await expect(page.getByRole('heading', { level: 1, name: "What's new" })).toBeVisible();
    await expect(routeAnnouncement(page)).toHaveText("What's new - Toralane");
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(releases.map((r) => `Version ${r.version}`));
    // Each version is a section: its date in words, then its changes.
    const newest = page.getByRole('main').locator('section').first();
    await expect(newest.getByRole('listitem')).toHaveText(latest.changes);
    await expect(newest.getByText(/^Released \d{1,2} [A-Z][a-z]+ \d{4}$/)).toBeVisible();
    await page.getByRole('link', { name: 'Back to Account' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    // Reading the page is not what opens or dismisses the dialog: nothing pops up for a shared account.
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('it needs an account', async ({ browser }) => {
    const page = await otherBrowser(browser);
    await page.goto('/whats-new');
    await expect(page).toHaveURL(/\/login$/);
    await page.context().close();
  });

  test(`agents read the same notes over REST as ${ACCOUNTS.admin.name} sees`, async () => {
    expect(await rest('GET', '/release-notes')).toEqual({ version: latest.version, releases });
  });
});
