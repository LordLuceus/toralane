import type { Page } from '@playwright/test';

import { ACCOUNTS, announcement, cardLink, cardsIn, column, expect, rest, test, type Project } from './world';

/** Four tasks that differ in everything the filters look at. */
async function arrange(project: Project) {
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
  const login = await project.task('Fix login', {
    column: 'Todo',
    assignee: ACCOUNTS.writer.username,
    priority: 'urgent',
    labels: ['Bug'],
  });
  const docs = await project.task('Write docs', { column: 'Todo', priority: 'low' });
  const copy = await project.task('Login page copy', { column: 'In Progress', assignee: ACCOUNTS.agent.username });
  const stuck = await project.task('Stuck on a vendor', { column: 'Blocked', blocked_reason: 'Vendor' });
  return { login, docs, copy, stuck };
}
const filters = (page: Page) => page.locator('summary', { hasText: 'Filters' });
const apply = (page: Page) => page.getByRole('button', { name: 'Apply filters' }).click();
const shown = (page: Page) => page.locator('[data-task]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.task));
const query = (page: Page) => new URL(page.url()).searchParams.toString();

test.describe('board filters', () => {
  test('the filters are behind a disclosure, and each one narrows the board', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    // Closed until wanted, so the way to the board stays short.
    await expect(filters(page)).toHaveText('Filters');
    await expect(page.getByLabel('Priority')).toBeHidden();
    await filters(page).click();

    await page.getByLabel('Priority').selectOption('none');
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    await expect(page.getByText('Showing 2 of 4 tasks.', { exact: true }).first()).toBeVisible();
    expect(await shown(page)).toEqual([t.copy, t.stuck]);
    expect(query(page)).toBe('priority=none');
    await expect(filters(page)).toHaveText('Filters: 1 active');
    await expect(page.getByRole('button', { name: 'Apply filters' })).toBeFocused();
    // A column says how many of its tasks are showing.
    await expect(column(page, 'Todo').locator('header')).toContainText('Category: Ready, 2 tasks, 0 shown');
    await expect(column(page, 'Done').locator('header')).toContainText('Category: Done, 0 tasks');

    await page.getByLabel('Assignee').selectOption({ label: ACCOUNTS.agent.name });
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.copy]);
    expect(query(page)).toBe(`priority=none&assignee=${ACCOUNTS.agent.username}`);
    await expect(filters(page)).toHaveText('Filters: 2 active');

    await page.getByLabel('Priority').selectOption({ label: 'Any priority' });
    await page.getByLabel('Assignee').selectOption({ label: 'Unassigned' });
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    expect(await shown(page)).toEqual([t.docs, t.stuck]);

    await page.getByLabel('Assignee').selectOption({ label: 'Anyone' });
    await page.getByLabel('Label').selectOption('Bug');
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.login]);

    await page.getByLabel('Label').selectOption({ label: 'Any label' });
    await page.getByLabel('Priority').selectOption({ label: 'Low' });
    await apply(page);
    await expect(page.locator('[data-task]')).toHaveCount(1);
    expect(await shown(page)).toEqual([t.docs]);

    await page.getByLabel('Priority').selectOption({ label: 'Any priority' });
    await page.getByLabel('Blocked', { exact: true }).selectOption({ label: 'Blocked' });
    await apply(page);
    await expect(page.locator(`[data-task="${t.docs}"]`)).toHaveCount(0);
    expect(await shown(page)).toEqual([t.stuck]);
    await page.getByLabel('Blocked', { exact: true }).selectOption({ label: 'Not blocked' });
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 3 of 4 tasks.');
    expect(query(page)).toBe('blocked=no');

    // Nothing matching is said in so many words.
    await page.getByLabel('Priority').selectOption({ label: 'High' });
    await apply(page);
    await expect(announcement(page)).toHaveText('No tasks match.');
    await expect(page.getByRole('main').getByText('No tasks match.', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(announcement(page)).toHaveText('Showing all 4 tasks.');
    await expect(page.locator('[data-task]')).toHaveCount(4);
    expect(query(page)).toBe('');
    await expect(filters(page)).toHaveText('Filters');
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeFocused();
    await expect(page.getByLabel('Priority')).toHaveValue('');
    await expect(page.getByLabel('Blocked', { exact: true })).toHaveValue('');
    await expect(page.getByRole('main').getByText(/^(Showing|No tasks)/)).toHaveCount(0);
  });

  test('filters in the address survive a reload and opening a task', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}?priority=urgent&label=bug`);
    // With filters on, the disclosure starts open and shows them.
    await expect(filters(page)).toHaveText('Filters: 2 active');
    await expect(page.getByLabel('Priority')).toHaveValue('urgent');
    await expect(page.getByLabel('Label')).toHaveValue('Bug');
    await expect(page.getByText('Showing 1 of 4 tasks.')).toBeVisible();
    expect(await shown(page)).toEqual([t.login]);

    await cardLink(page, t.login).click();
    await expect(page.getByRole('complementary').getByLabel('Title')).toHaveValue('Fix login');
    expect(query(page)).toBe(`priority=urgent&label=bug&task=${t.login}`);
    await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
    expect(query(page)).toBe('priority=urgent&label=bug');
    await expect(cardLink(page, t.login)).toBeFocused();
    expect(await shown(page)).toEqual([t.login]);
  });

  test('filters being filled in are left alone when the address changes for another reason', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await filters(page).click();
    await page.getByLabel('Label').selectOption('Bug');
    await page.getByLabel('Priority').selectOption({ label: 'Urgent' });
    // Opening and closing a task changes the address, but not the filters.
    await cardLink(page, t.docs).click();
    await expect(page.getByRole('complementary').getByLabel('Title')).toHaveValue('Write docs');
    await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('complementary')).toHaveCount(0);
    await expect(page.getByLabel('Label')).toHaveValue('Bug');
    await expect(page.getByLabel('Priority')).toHaveValue('urgent');
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
  });

  test('closing and reopening the filters keeps what was typed', async ({ page, project }) => {
    await arrange(project);
    await page.goto(`/p/${project.key}`);
    await filters(page).click();
    await page.getByLabel('Label').selectOption('Bug');
    await page.getByLabel('Priority').selectOption({ label: 'Urgent' });
    await filters(page).click();
    await expect(page.getByLabel('Label')).toBeHidden();
    await filters(page).click();
    await expect(page.getByLabel('Label')).toHaveValue('Bug');
    await expect(page.getByLabel('Priority')).toHaveValue('urgent');
  });

  test('moving a card among filtered cards goes by the cards that show', async ({ page, project }) => {
    const first = await project.task('Alpha one', { column: 'Todo' });
    const hidden = await project.task('Something else', { column: 'Todo' });
    const second = await project.task('Alpha two', { column: 'Todo' });
    await page.goto(`/p/${project.key}?text=alpha`);
    expect(await cardsIn(page, 'Todo')).toEqual([first, second]);

    await cardLink(page, first).focus();
    await page.keyboard.press('ArrowDown');
    await expect(cardLink(page, second)).toBeFocused();
    await page.keyboard.press('Shift+ArrowUp');
    await expect(announcement(page)).toHaveText(`Reordered ${second} in Todo.`);
    expect(await cardsIn(page, 'Todo')).toEqual([second, first]);
    await expect(cardLink(page, second)).toBeFocused();

    // The Move menu offers the same: down is the only way left for the top card.
    await page.getByRole('button', { name: `Move ${second} to…` }).click();
    await expect(page.getByRole('menuitem', { name: 'Up', exact: true })).toHaveCount(0);
    // The card moves on screen at once; the write has to land before the page is left below.
    const saved = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.getByRole('menuitem', { name: 'Down', exact: true }).click();
    await expect.poll(() => cardsIn(page, 'Todo')).toEqual([first, second]);
    await saved;

    await page.goto(`/p/${project.key}`);
    // The hidden card was passed on the way up: it now comes last.
    expect(await cardsIn(page, 'Todo')).toEqual([first, second, hidden]);
  });

  test('a card that stops matching says it is hidden, and focus goes to the filters', async ({ page, project }) => {
    const id = await project.task('Soon stuck', { column: 'Todo' });
    await page.goto(`/p/${project.key}?blocked=no`);
    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await page.getByRole('menuitem', { name: 'Blocked' }).click();
    await page.getByLabel('Blocked reason').fill('Vendor');
    await page.getByRole('button', { name: 'Move task' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${id} to Blocked. It no longer matches the filters, so it is hidden.`);
    await expect(page.locator(`[data-task="${id}"]`)).toHaveCount(0);
    await expect(filters(page)).toBeFocused();
    await expect(page.getByRole('main').getByText('No tasks match.', { exact: true })).toBeVisible();
  });

  test('a new task that does not match the filters says so', async ({ page, project }) => {
    await page.goto(`/p/${project.key}?priority=urgent`);
    await page.getByLabel('Add a task to Todo').fill('Plain task');
    await page.getByLabel('Add a task to Todo').press('Enter');
    await expect(announcement(page)).toHaveText(`Created ${project.key}-1 in Todo. It doesn't match the filters, so it is hidden.`);
    await expect(page.getByRole('main').getByText('No tasks match.', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Add a task to Todo')).toBeFocused();
  });

  test('a reader can filter too', async ({ browser, project }) => {
    const t = await arrange(project);
    const context = await browser.newContext({ storageState: ACCOUNTS.reader.state });
    const page = await context.newPage();
    await page.goto(`/p/${project.key}`);
    await filters(page).click();
    await page.getByLabel('Priority').selectOption({ label: 'Urgent' });
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.login]);
    await context.close();
  });
});

test.describe('search box', () => {
  const box = (page: Page) => page.getByRole('searchbox', { name: 'Search tasks' });

  test('typing narrows the board with no button, says how many show once, and keeps focus', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto('/');
    await page.goto(`/p/${project.key}`);
    // Always there: the filters are still closed. It is the first field after the heading.
    await expect(box(page)).toBeVisible();
    await expect(page.getByRole('main').locator('input, select, textarea').first()).toHaveAttribute('type', 'search');

    await box(page).pressSequentially('LOGIN', { delay: 30 });
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    await expect(page.getByRole('main').getByText('Showing 2 of 4 tasks.', { exact: true })).toBeVisible();
    expect(await shown(page)).toEqual([t.login, t.copy]);
    expect(query(page)).toBe('text=LOGIN');
    await expect(box(page)).toBeFocused();
    // The Filters count is for what is in the panel, which stays closed.
    await expect(filters(page)).toHaveText('Filters');
    await expect(page.getByLabel('Priority')).toBeHidden();

    // A space typed between two words stays while the second word is on its way.
    await box(page).pressSequentially(' ', { delay: 30 });
    await expect(box(page)).toHaveValue('LOGIN ');
    await box(page).pressSequentially('fix', { delay: 30 });
    await expect(box(page)).toHaveValue('LOGIN fix');
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.login]);

    // Enter does no harm.
    await box(page).press('Enter');
    await expect(box(page)).toBeFocused();
    expect(query(page)).toBe('text=LOGIN+fix');
    expect(await shown(page)).toEqual([t.login]);

    await page.reload();
    await expect(box(page)).toHaveValue('LOGIN fix');
    expect(await shown(page)).toEqual([t.login]);
    // Typing does not fill the browser's history: Back leaves the board.
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  });

  test('nothing matching is said in text, and Escape or emptying the box shows everything again', async ({ page, project }) => {
    await arrange(project);
    await page.goto(`/p/${project.key}`);
    await box(page).fill('nothing like this');
    await expect(announcement(page)).toHaveText('No tasks match.');
    await expect(page.getByRole('main').getByText('No tasks match.', { exact: true })).toBeVisible();
    await expect(page.locator('[data-task]')).toHaveCount(0);

    await box(page).press('Escape');
    await expect(box(page)).toHaveValue('');
    await expect(announcement(page)).toHaveText('Showing all 4 tasks.');
    await expect(page.locator('[data-task]')).toHaveCount(4);
    await expect(box(page)).toBeFocused();
    expect(query(page)).toBe('');
    await expect(page.getByRole('main').getByText(/^(Showing|No tasks)/)).toHaveCount(0);

    await box(page).fill('docs');
    await expect(page.locator('[data-task]')).toHaveCount(1);
    await box(page).fill('');
    await expect(announcement(page)).toHaveText('Showing all 4 tasks.');
    await expect(page.locator('[data-task]')).toHaveCount(4);
  });

  test('a task key or number finds that task, and several find any of them', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await box(page).fill(t.copy.toLowerCase());
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.copy]);

    await box(page).fill('1, 4');
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    expect(await shown(page)).toEqual([t.login, t.stuck]);
  });

  test('it combines with the filters, and Clear filters empties it too', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await box(page).fill('1, 4');
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    await filters(page).click();
    await page.getByLabel('Blocked', { exact: true }).selectOption({ label: 'Blocked' });
    await apply(page);
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    expect(await shown(page)).toEqual([t.stuck]);
    await expect(filters(page)).toHaveText('Filters: 1 active');
    await expect(box(page)).toHaveValue('1, 4');

    await page.reload();
    await expect(box(page)).toHaveValue('1, 4');
    expect(await shown(page)).toEqual([t.stuck]);

    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(announcement(page)).toHaveText('Showing all 4 tasks.');
    await expect(box(page)).toHaveValue('');
    expect(query(page)).toBe('');
  });

  test('it works on the list, and an old address with a task key still does', async ({ page, project }) => {
    await arrange(project);
    await page.goto(`/p/${project.key}?view=list&key=2`);
    await expect(page.getByRole('rowheader')).toHaveText(['Write docs']);
    await expect(box(page)).toHaveValue('2');
    await box(page).fill('login');
    await expect(announcement(page)).toHaveText('Showing 2 of 4 tasks.');
    await expect(page.getByRole('rowheader')).toHaveText(['Fix login', 'Login page copy']);
    expect(query(page)).toBe('view=list&text=login');
  });

  test('filters opened before the page has finished loading stay open while searching', async ({ page, project }) => {
    await arrange(project);
    // Hold the scripts back: the page is readable, and the disclosure works, before they arrive.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.js(\?|$)/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/p/${project.key}`, { waitUntil: 'commit' });
    await filters(page).click();
    await expect(page.getByLabel('Priority')).toBeVisible();
    release();
    await expect(async () => {
      await box(page).fill('');
      await box(page).fill('login');
      await expect(page.locator('[data-task]')).toHaveCount(2, { timeout: 500 });
    }).toPass();
    await expect(page.getByLabel('Priority')).toBeVisible();
  });

  test('opening a task while searching keeps the search', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await box(page).fill('login');
    await expect(page.locator('[data-task]')).toHaveCount(2);
    await cardLink(page, t.login).click();
    await expect(page.getByRole('complementary').getByLabel('Title')).toHaveValue('Fix login');
    await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
    await expect(box(page)).toHaveValue('login');
    expect(await shown(page)).toEqual([t.login, t.copy]);
  });
});
