// oxlint-disable no-empty-pattern -- Playwright requires a fixture's first argument to be a destructuring pattern, even an empty one.
// The accounts the browser tests share, and a REST client for arranging data and for making
// changes "from elsewhere" (as an agent would) while a page is open.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { test as base, expect, type Browser, type Page } from '@playwright/test';
import pg from 'pg';

import { totp } from '../src/core/totp';
import { APP_URL, DATABASE_URL } from './env';

const authFile = (name: string) => fileURLToPath(new URL(`./.auth/${name}`, import.meta.url));

export const PASSWORD = 'browser-test-password';
/** Everyone but the agent can sign in. `state` is the signed-in browser state saved by accounts.setup.ts. */
export const ACCOUNTS = {
  admin: { username: 'ada', name: 'Ada Admin', email: 'ada@example.com', role: 'admin', state: authFile('ada.json') },
  writer: { username: 'wes', name: 'Wes Writer', email: 'wes@example.com', role: 'member', state: authFile('wes.json') },
  reader: { username: 'rita', name: 'Rita Reader', email: 'rita@example.com', role: 'member', state: authFile('rita.json') },
  agent: { username: 'bot', name: 'Build Bot', role: 'member' },
} as const;
export const TOKEN_FILE = authFile('ada-token.txt');

/** Calls the REST API as the admin. Throws unless the call succeeds. */
export async function rest<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${APP_URL}/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${readFileSync(TOKEN_FILE, 'utf8')}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} answered ${res.status}: ${text}`);
  return text ? JSON.parse(text) : (undefined as T);
}

export interface Project {
  key: string;
  name: string;
  /** Adds a task over REST and returns its id. */
  task: (title: string, fields?: Record<string, unknown>) => Promise<string>;
}

// Projects made by the test now running. They are deleted afterwards, straight from the database
// (the app only archives): the project lists show 100 at most, and a full run makes more than that.
const madeHere: string[] = [];
async function deleteProjects() {
  if (!madeHere.length) return;
  if (!new URL(DATABASE_URL).pathname.endsWith('_e2e')) throw new Error('Not a browser-test database.');
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query('delete from project where key = any($1)', [madeHere.splice(0)]);
  await db.end();
}

let made = 0;
/** A project key (or the stem of a username) no other test uses. `willBeProject` has it deleted after the test. */
export function uniqueKey(willBeProject = false) {
  const key = `E${(Date.now() % 1e6).toString(36)}${(made++).toString(36)}${Math.floor(Math.random() * 36).toString(36)}`.toUpperCase();
  if (willBeProject) madeHere.push(key);
  return key;
}

export async function makeProject(name?: string): Promise<Project> {
  const key = uniqueKey(true);
  name ??= `Project ${key}`;
  await rest('POST', '/projects', { key, name });
  await rest('PUT', `/accounts/${ACCOUNTS.writer.username}/grants/${key}`, { level: 'write' });
  await rest('PUT', `/accounts/${ACCOUNTS.reader.username}/grants/${key}`, { level: 'read' });
  await rest('PUT', `/accounts/${ACCOUNTS.agent.username}/grants/${key}`, { level: 'write' });
  return {
    key,
    name,
    task: async (title, fields = {}) => (await rest('POST', '/tasks', { project: key, title, ...fields })).task.id,
  };
}

/** `project` is a fresh project with the default columns: the writer and the agent can write, the reader can read. */
export const test = base.extend<{ project: Project; cleanUp: void; noBrowserDialogs: void }>({
  storageState: ACCOUNTS.admin.state,
  // The app asks its questions in its own dialogs (TL-8). A browser alert, confirm or prompt fails the test.
  noBrowserDialogs: [
    async ({ page }, use) => {
      // E2E_SLOW=300 runs every test with writes delayed by that many milliseconds.
      if (process.env.E2E_SLOW) await slowWrites(page, Number(process.env.E2E_SLOW));
      const seen: string[] = [];
      page.on('dialog', (dialog) => {
        // Leaving a page with unsaved text is the browser's own question (and a test's `goto` means "leave").
        if (dialog.type() === 'beforeunload') return void dialog.accept().catch(() => {});
        seen.push(`${dialog.type()}: ${dialog.message()}`);
        void dialog.dismiss().catch(() => {});
      });
      await use();
      expect(seen, 'browser dialogs opened').toEqual([]);
    },
    { auto: true },
  ],
  cleanUp: [
    async ({}, use) => {
      await use();
      await deleteProjects();
    },
    { auto: true },
  ],
  project: async ({}, use) => {
    await use(await makeProject());
  },
});
export { expect };

/** The live region that announces saves, moves and errors. */
export const announcement = (page: Page) => page.getByTestId('announcer');
/** The live region that announces the page title after an in-app navigation. */
export const routeAnnouncement = (page: Page) => page.getByTestId('route-announcer');
export const card = (page: Page, id: string) => page.locator(`[data-task="${id}"]`);
export const cardLink = (page: Page, id: string) => page.locator(`[data-card-link="${id}"]`);
export const column = (page: Page, name: string) => page.locator(`[data-column="${name}"]`);
/** The ids of the cards in a column, top to bottom. */
export const cardsIn = (page: Page, name: string) =>
  column(page, name)
    .locator('[data-task]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.task));

/** `key` is the person's authenticator key, if they have two-factor authentication on. */
export async function signIn(page: Page, email: string, password = PASSWORD, key?: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (key) {
    await page.getByLabel('Code from your authenticator app').fill(await codeFor(key));
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
}

const lastStep = new Map<string, number>();
/**
 * What an authenticator app holding `key` shows. A code works once and must be newer than the
 * last one used, so this hands out the code of the half minute before now, then of now, then of
 * the next, and after that waits for time to catch up.
 */
export async function codeFor(key: string): Promise<string> {
  const now = Math.floor(Date.now() / 30_000);
  const step = Math.max(now - 1, (lastStep.get(key) ?? 0) + 1);
  if (step > now + 1) await new Promise((done) => setTimeout(done, (step - 1) * 30_000 - Date.now() + 500));
  lastStep.set(key, step);
  return totp(key, step * 30_000);
}

/**
 * Turns two-factor authentication on from its page (which must be showing its setup button) and
 * returns the key and the recovery codes. `finish` is the button that leaves the codes.
 */
export async function setUpTwoFactor(page: Page, finish: 'Done' | 'Continue' = 'Done') {
  await page.getByRole('button', { name: 'Set up two-factor authentication' }).click();
  const key = await page.getByLabel('Setup key').inputValue();
  await page.getByLabel('Code from the app').fill(await codeFor(key));
  await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Recovery codes' })).toBeFocused();
  const codes = await page.getByRole('main').getByRole('listitem').allTextContents();
  await page.getByRole('button', { name: finish, exact: true }).click();
  return { key, codes };
}

/** A throwaway person who can sign in, so a test can change their account without touching the shared ones. */
export async function makePerson() {
  const username = `u${uniqueKey().toLowerCase()}`;
  const person = { username, name: `Person ${username}`, email: `${username}@example.com` };
  await rest('POST', '/accounts', { ...person, password: PASSWORD });
  return person;
}

/**
 * Makes an account one that has not been shown the running version's "What's new" yet, as every
 * account is after an update. Straight in the database: nothing in the app can undo having seen it.
 * Only for accounts from `makePerson`: on a shared account the dialog would open in other tests.
 */
export async function notYetShownWhatsNew(username: string) {
  if (!new URL(DATABASE_URL).pathname.endsWith('_e2e')) throw new Error('Not a browser-test database.');
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  await db.query('update account set seen_release = null where username = $1', [username]);
  await db.end();
}

/** Signs in without visiting a page, so the test chooses the first page the person sees. */
export async function signInQuietly(page: Page, email: string, password = PASSWORD) {
  const res = await page.request.post('/api/sign-in', { data: { email, password }, headers: { origin: APP_URL } });
  expect(res.ok(), 'signed in').toBe(true);
}

/** A second browser that nobody is signed in to. (A new context would otherwise start as the test's own account.) */
export async function otherBrowser(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  return context.newPage();
}

/** Answers the app's confirmation dialog with one of its buttons. */
export async function answer(page: Page, question: string | RegExp, button: string) {
  const dialog = page.getByRole('dialog', { name: question });
  await dialog.getByRole('button', { name: button, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/**
 * Makes every write take `ms` longer, as it does away from the dev machine. Answers that arrive
 * after the page has already shown the change are where focus and drafts get lost.
 */
export async function slowWrites(page: Page, ms = 300) {
  await page.route('**/*', async (route) => {
    if (route.request().method() !== 'GET') await new Promise((done) => setTimeout(done, ms));
    await route.continue();
  });
}
