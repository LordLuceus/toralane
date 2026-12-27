// Automated accessibility checks (SPEC §9). They catch what a machine can: names, roles,
// contrast, structure. They do not replace listening to the pages with a screen reader.
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { ACCOUNTS, PASSWORD, codeFor, expect, makePerson, notYetShownWhatsNew, rest, signInQuietly, test, type Project } from './world';

/** Every page, in a state with something on it. */
const pages: Record<string, (page: Page, project: Project, task: string) => Promise<unknown>> = {
  projects: (page) => page.goto('/'),
  'projects, searching': async (page, project) => {
    await page.goto(`/?text=${project.key}`);
    await expect(page.getByText(/^Showing 1 of/)).toBeVisible();
  },
  board: (page, project) => page.goto(`/p/${project.key}`),
  'board with a task open': async (page, project, task) => {
    await page.goto(`/p/${project.key}?task=${task}`);
    await expect(page.getByRole('complementary').getByLabel('Title')).toBeVisible();
    await page.getByRole('button', { name: 'Edit description' }).click();
    // A comment being edited, too.
    await page.getByRole('complementary').getByRole('region').getByRole('button', { name: 'Edit', exact: true }).click();
  },
  'board with filters': async (page, project) => {
    await page.goto(`/p/${project.key}?priority=urgent`);
    await expect(page.getByLabel('Priority')).toBeVisible();
  },
  'board with tasks selected': async (page, project, task) => {
    await page.goto(`/p/${project.key}`);
    await page.getByRole('checkbox', { name: `Select ${task}`, exact: true }).check();
    await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  },
  'list with tasks selected': async (page, project) => {
    await page.goto(`/p/${project.key}?view=list`);
    await page.getByRole('checkbox', { name: 'Select all' }).check();
    await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  },
  'list view': async (page, project) => {
    await page.goto(`/p/${project.key}?view=list&sort=priority`);
    await expect(page.getByRole('table')).toBeVisible();
  },
  'project settings': (page, project) => page.goto(`/p/${project.key}/settings`),
  search: (page, project) => page.goto(`/search?project=${project.key}`),
  people: (page) => page.goto('/people'),
  'an account': (page) => page.goto('/people/wes'),
  account: (page) => page.goto('/account'),
  'two-factor authentication, on': async (page) => {
    await page.goto('/two-factor');
    await expect(page.getByRole('button', { name: 'New recovery codes' })).toBeVisible();
  },
  "what's new": (page) => page.goto('/whats-new'),
  'page not found': (page) => page.goto('/nowhere'),
};

async function arrange(project: Project) {
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Docs', colour: 'yellow' });
  const task = await project.task('Write the *guide*', {
    column: 'Todo',
    priority: 'urgent',
    labels: ['Bug', 'Docs'],
    due_date: '2027-01-02',
    assignee: ACCOUNTS.agent.username,
    description: 'A [link](https://example.com), `code` and a list:\n\n- one\n- two',
  });
  await project.task('Stuck', { column: 'Blocked', blocked_reason: 'Waiting for a vendor', priority: 'high' });
  await project.task('Low one', { column: 'Done', priority: 'low' });
  await rest('POST', `/tasks/${task}/comments`, { body: 'A comment' });
  return task;
}

async function violations(page: Page) {
  // Let the page settle: a loading placeholder is not the page. (The h1 is there even behind a dialog.)
  await expect(page.locator('h1:visible')).toBeVisible();
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  return results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join('; ')})`);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`accessibility checks, ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    for (const [name, visit] of Object.entries(pages)) {
      test(name, async ({ page, project }) => {
        await visit(page, project, await arrange(project));
        expect(await violations(page)).toEqual([]);
      });
    }

    test('sign in', async ({ browser }) => {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, colorScheme: scheme });
      const page = await context.newPage();
      await page.goto('/login');
      expect(await violations(page)).toEqual([]);
      await context.close();
    });

    test('two-factor authentication: setup, recovery codes and the code at sign-in', async ({ browser }) => {
      const person = await makePerson();
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, colorScheme: scheme });
      const page = await context.newPage();
      await signInQuietly(page, person.email);
      await page.goto('/two-factor');
      await expect(page.getByRole('button', { name: 'Set up two-factor authentication' })).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.getByRole('button', { name: 'Set up two-factor authentication' }).click();
      const key = await page.getByLabel('Setup key').inputValue();
      await page.getByLabel('Code from the app').fill('000000');
      await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.getByLabel('Code from the app').fill(await codeFor(key));
      await page.getByRole('button', { name: 'Turn on two-factor authentication' }).click();
      await expect(page.getByRole('button', { name: 'Copy recovery codes' })).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.getByRole('button', { name: 'Done', exact: true }).click();
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.getByLabel('Email').fill(person.email);
      await page.getByLabel('Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByLabel('Code from your authenticator app').fill('000000');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await context.close();
    });

    test("what's new dialog", async ({ browser }) => {
      // As a throwaway person: the dialog must never open for the shared accounts.
      const person = await makePerson();
      await notYetShownWhatsNew(person.username);
      const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, colorScheme: scheme });
      const page = await context.newPage();
      await signInQuietly(page, person.email);
      await page.goto('/');
      await expect(page.getByRole('dialog', { name: /^What's new in version/ })).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await context.close();
    });

    test('dialogs', async ({ page, project }) => {
      const task = await arrange(project);
      await page.goto('/');
      await page.getByRole('button', { name: 'New project' }).click();
      await expect(page.getByRole('dialog', { name: 'New project' })).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.goto(`/p/${project.key}?task=${task}`);
      await page.getByLabel('Add a comment').fill('Draft');
      await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.goto(`/p/${project.key}/settings`);
      for (const name of ['New column', 'New label']) {
        await page.getByRole('button', { name }).click();
        await expect(page.getByRole('dialog', { name })).toBeVisible();
        expect(await violations(page)).toEqual([]);
        await page.keyboard.press('Escape');
      }
      await page.goto('/people');
      await page.getByRole('button', { name: 'New account' }).click();
      await expect(page.getByRole('dialog', { name: 'New account' })).toBeVisible();
      expect(await violations(page)).toEqual([]);

      await page.goto(`/p/${project.key}/settings`);
      await page.getByRole('button', { name: 'Archive project' }).click();
      await expect(page.getByRole('dialog', { name: `Archive ${project.name}?` })).toBeVisible();
      expect(await violations(page)).toEqual([]);
    });
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const [name, visit] of Object.entries(pages)) {
    test(`${name}: passes the checks and nothing is cut off sideways`, async ({ page, project }) => {
      await visit(page, project, await arrange(project));
      expect(await violations(page)).toEqual([]);
      // The board scrolls sideways inside itself; the page as a whole never should.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test('the header keeps every link reachable', async ({ page }) => {
    await page.goto('/');
    for (const name of ['Projects', 'Search', 'People'])
      await expect(page.getByRole('navigation').getByRole('link', { name })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeInViewport();
  });

  test('a task opens over the whole screen and closes back to the board', async ({ page, project }) => {
    const task = await project.task('Pocket', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await page.locator(`[data-card-link="${task}"]`).click();
    const panel = (await page.getByRole('complementary').boundingBox())!;
    expect(panel.width).toBe(390);
    await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('complementary')).toHaveCount(0);
  });
});
