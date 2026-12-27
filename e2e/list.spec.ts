import type { Page } from '@playwright/test';

import { ACCOUNTS, announcement, cardLink, cardsIn, expect, rest, test, type Project } from './world';

async function arrange(project: Project) {
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Docs', colour: 'blue' });
  const login = await project.task('Fix login', {
    column: 'Todo',
    assignee: ACCOUNTS.writer.username,
    priority: 'urgent',
    labels: ['Bug', 'Docs'],
    due_date: '2027-03-01',
  });
  const docs = await project.task('Write docs', { column: 'Todo', priority: 'low' });
  const copy = await project.task('Apple page copy', { column: 'In Progress', assignee: ACCOUNTS.agent.username, due_date: '2027-01-15' });
  const stuck = await project.task('Stuck on a vendor', { column: 'Blocked', blocked_reason: 'Waiting for Acme' });
  return { login, docs, copy, stuck };
}
const list = (page: Page, project: Project, more = '') => page.goto(`/p/${project.key}?view=list${more}`);
const row = (page: Page, title: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: title, exact: true }) });
const titles = (page: Page) => page.getByRole('rowheader');
const query = (page: Page) => new URL(page.url()).searchParams.toString();
/** The Move button's icon: its name, "Move WEB-1 to…", is checked where the menu is used. */
const MOVE = '⇄';
const headers = async (page: Page) => {
  await expect(page.getByRole('table')).toBeVisible();
  const snapshot = await page.getByRole('row').first().ariaSnapshot();
  return [...snapshot.matchAll(/columnheader "([^"]+)"/g)].map((m) => m[1]);
};
const sortBy = (page: Page, name: string) => page.getByRole('columnheader', { name }).getByRole('button');

test.describe('list view', () => {
  test('Board and List are two views of the project, and the address says which', async ({ page, project }) => {
    await arrange(project);
    await page.goto(`/p/${project.key}`);
    await expect(page.getByRole('link', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('link', { name: 'List', exact: true })).not.toHaveAttribute('aria-current');
    await page.getByRole('link', { name: 'List', exact: true }).click();
    await expect(announcement(page)).toHaveText('List view.');
    expect(query(page)).toBe('view=list');
    await expect(page.getByRole('link', { name: 'List', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('link', { name: 'List', exact: true })).toBeFocused();
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.locator('[data-column]')).toHaveCount(0);
    // The table has a heading to jump to.
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Tasks']);

    await page.getByRole('link', { name: 'Board', exact: true }).click();
    await expect(announcement(page)).toHaveText('Board view.');
    expect(query(page)).toBe('');
    await expect(page.getByRole('table')).toHaveCount(0);
    await expect(page.locator('[data-column]')).toHaveCount(6);
  });

  test('every task is a row, in board order, with everything a card shows', async ({ page, project }) => {
    const t = await arrange(project);
    await list(page, project);
    // By accessible name: the arrow that marks the sorted column is decoration.
    expect(await headers(page)).toEqual(['Select all', 'Task', 'ID', 'Column', 'Priority', 'Assignee', 'Labels', 'Due', 'Move']);
    await expect(titles(page)).toHaveText(['Fix login', 'Write docs', 'Apple page copy', 'Stuck on a vendor']);
    await expect(row(page, 'Fix login').getByRole('cell')).toHaveText([
      '',
      t.login,
      'Todo',
      'Urgent',
      '@wes',
      'Bug, Docs',
      '1 March 2027',
      MOVE,
    ]);
    await expect(row(page, 'Write docs').getByRole('cell')).toHaveText(['', t.docs, 'Todo', 'Low', '', '', '', MOVE]);
    await expect(row(page, 'Apple page copy').getByRole('cell')).toHaveText([
      '',
      t.copy,
      'In Progress',
      '',
      '@bot (agent)',
      '',
      '15 January 2027',
      MOVE,
    ]);
    await expect(row(page, 'Stuck on a vendor').getByRole('cell').nth(2)).toHaveText('Blocked: Waiting for Acme');
    await expect(page.getByRole('columnheader', { name: 'Column' })).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.getByRole('columnheader', { name: 'Task' })).not.toHaveAttribute('aria-sort');
  });

  test('a column header sorts by it, again reverses it, and the address keeps the order', async ({ page, project }) => {
    await arrange(project);
    await list(page, project);
    await sortBy(page, 'Priority').click();
    await expect(announcement(page)).toHaveText('Sorted by priority, ascending.');
    await expect(titles(page)).toHaveText(['Apple page copy', 'Stuck on a vendor', 'Write docs', 'Fix login']);
    await expect(page.getByRole('columnheader', { name: 'Priority' })).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.getByRole('columnheader', { name: 'Column' })).not.toHaveAttribute('aria-sort');
    await expect(sortBy(page, 'Priority')).toBeFocused();
    expect(query(page)).toBe('view=list&sort=priority');

    await sortBy(page, 'Priority').click();
    await expect(announcement(page)).toHaveText('Sorted by priority, descending.');
    await expect(titles(page)).toHaveText(['Fix login', 'Write docs', 'Apple page copy', 'Stuck on a vendor']);
    await expect(page.getByRole('columnheader', { name: 'Priority' })).toHaveAttribute('aria-sort', 'descending');
    await expect(sortBy(page, 'Priority')).toBeFocused();
    expect(query(page)).toBe('view=list&sort=priority&dir=desc');

    await page.reload();
    await expect(titles(page)).toHaveText(['Fix login', 'Write docs', 'Apple page copy', 'Stuck on a vendor']);
    await expect(page.getByRole('columnheader', { name: 'Priority' })).toHaveAttribute('aria-sort', 'descending');

    await sortBy(page, 'Task').click();
    await expect(announcement(page)).toHaveText('Sorted by task, ascending.');
    await expect(titles(page)).toHaveText(['Apple page copy', 'Fix login', 'Stuck on a vendor', 'Write docs']);
    await sortBy(page, 'Due').click();
    await expect(titles(page)).toHaveText(['Apple page copy', 'Fix login', 'Write docs', 'Stuck on a vendor']);
    await sortBy(page, 'Assignee').click();
    await expect(titles(page)).toHaveText(['Apple page copy', 'Fix login', 'Write docs', 'Stuck on a vendor']);
    await sortBy(page, 'ID').click();
    await sortBy(page, 'ID').click();
    await expect(titles(page)).toHaveText(['Stuck on a vendor', 'Apple page copy', 'Write docs', 'Fix login']);
    // Labels and Move are not orders.
    await expect(page.getByRole('columnheader', { name: 'Labels' }).getByRole('button')).toHaveCount(0);
  });

  test('the filters work on the list, and both survive switching views', async ({ page, project }) => {
    await arrange(project);
    await list(page, project, '&sort=title');
    await page.locator('summary', { hasText: 'Filters' }).click();
    await page.getByLabel('Search tasks').fill('o');
    await page.getByLabel('Priority').selectOption({ label: 'Low' });
    await page.getByRole('button', { name: 'Apply filters' }).click();
    await expect(announcement(page)).toHaveText('Showing 1 of 4 tasks.');
    await expect(titles(page)).toHaveText(['Write docs']);

    await page.getByRole('link', { name: 'Board', exact: true }).click();
    await expect(page.locator('[data-task]')).toHaveCount(1);
    expect(query(page)).toBe('text=o&priority=low');
    await page.getByRole('link', { name: 'List', exact: true }).click();
    await expect(titles(page)).toHaveText(['Write docs']);

    await page.getByLabel('Search tasks').fill('nothing like this');
    await expect(page.getByRole('table')).toHaveCount(0);
    await expect(page.getByRole('main').getByText('No tasks match.', { exact: true })).toHaveCount(1);
  });

  test('a task opens from its row and focus comes back to it', async ({ page, project }) => {
    const t = await arrange(project);
    await list(page, project, '&sort=priority');
    await page.getByRole('link', { name: 'Write docs' }).click();
    await expect(page.getByRole('complementary').getByLabel('Title', { exact: true })).toHaveValue('Write docs');
    expect(query(page)).toBe(`view=list&sort=priority&task=${t.docs}`);
    await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('link', { name: 'Write docs' })).toBeFocused();
    expect(query(page)).toBe('view=list&sort=priority');
  });

  test('rows move with the same menu as cards', async ({ page, project }) => {
    const t = await arrange(project);
    await list(page, project);
    await page.getByRole('button', { name: `Move ${t.docs} to…` }).click();
    await expect(page.getByRole('menuitem', { name: 'Todo current' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'In Progress' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${t.docs} to In Progress.`);
    await expect(row(page, 'Write docs').getByRole('cell').nth(2)).toHaveText('In Progress');
    await expect(titles(page)).toHaveText(['Fix login', 'Apple page copy', 'Write docs', 'Stuck on a vendor']);
    await expect(page.getByRole('link', { name: 'Write docs' })).toBeFocused();

    // Up and Down reorder within the column: the board's order.
    await page.getByRole('button', { name: `Move ${t.docs} to…` }).click();
    await page.getByRole('menuitem', { name: 'Up', exact: true }).click();
    await expect(announcement(page)).toHaveText(`Reordered ${t.docs} in In Progress.`);
    await expect(titles(page)).toHaveText(['Fix login', 'Write docs', 'Apple page copy', 'Stuck on a vendor']);
    await expect(page.getByRole('link', { name: 'Write docs' })).toBeFocused();

    // A blocked column asks why.
    await page.getByRole('button', { name: `Move ${t.login} to…` }).click();
    await page.getByRole('menuitem', { name: 'Blocked' }).click();
    await page.getByLabel('Blocked reason').fill('Needs a key');
    await page.getByRole('button', { name: 'Move task' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${t.login} to Blocked.`);
    await expect(row(page, 'Fix login').getByRole('cell').nth(2)).toHaveText('Blocked: Needs a key');
    await expect(page.getByRole('link', { name: 'Fix login' })).toBeFocused();

    await page.getByRole('link', { name: 'Board', exact: true }).click();
    await expect.poll(() => cardsIn(page, 'In Progress')).toEqual([t.docs, t.copy]);
    expect(await cardsIn(page, 'Blocked')).toEqual([t.stuck, t.login]);
  });

  test('a task can be added to any column from the list', async ({ page, project }) => {
    await list(page, project);
    await expect(page.getByText('No tasks yet.')).toBeVisible();
    await page.getByLabel('New task title').fill('From the list');
    await page.getByLabel('Add to column').selectOption('In Progress');
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(announcement(page)).toHaveText(`Created ${project.key}-1 in In Progress.`);
    await expect(row(page, 'From the list').getByRole('cell')).toHaveText(['', `${project.key}-1`, 'In Progress', '', '', '', '', MOVE]);
    await expect(page.getByLabel('New task title')).toHaveValue('');
    await expect(page.getByLabel('New task title')).toBeFocused();
    // The column stays chosen for the next one.
    await expect(page.getByLabel('Add to column')).toHaveValue('In Progress');

    await page.getByLabel('New task title').fill('Stuck from the start');
    await page.getByLabel('Add to column').selectOption('Blocked');
    await page.getByRole('button', { name: 'Add task' }).click();
    await page.getByLabel('Blocked reason').fill('No access');
    await page.getByRole('button', { name: 'Add task' }).last().click();
    await expect(announcement(page)).toHaveText(`Created ${project.key}-2 in Blocked.`);
    await expect(row(page, 'Stuck from the start').getByRole('cell').nth(2)).toHaveText('Blocked: No access');
  });

  test('a column over its WIP limit is named above the table', async ({ page, project }) => {
    await rest('PATCH', `/projects/${project.key}/columns/In Progress`, { wip_limit: 1 });
    await project.task('One', { column: 'In Progress' });
    await list(page, project);
    await expect(page.getByText(/WIP limit/)).toHaveCount(0);
    await project.task('Two', { column: 'In Progress' });
    await page.reload();
    await expect(page.getByText('Over WIP limit: In Progress (2 of 1).')).toBeVisible();
  });

  test.describe('with read access', () => {
    test.use({ storageState: ACCOUNTS.reader.state });
    test('the list shows the tasks but nothing to change them with', async ({ page, project }) => {
      const t = await arrange(project);
      await list(page, project);
      await expect(titles(page)).toHaveCount(4);
      expect(await headers(page)).toEqual(['Task', 'ID', 'Column', 'Priority', 'Assignee', 'Labels', 'Due']);
      await expect(page.getByRole('button', { name: `Move ${t.login} to…` })).toHaveCount(0);
      await expect(page.getByLabel('New task title')).toHaveCount(0);
      await sortBy(page, 'Due').click();
      await expect(titles(page).first()).toHaveText('Apple page copy');
    });
  });

  test('the board still opens tasks and keeps focus after visiting the list', async ({ page, project }) => {
    const t = await arrange(project);
    await list(page, project);
    await page.getByRole('link', { name: 'Board', exact: true }).click();
    await cardLink(page, t.login).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await expect(announcement(page)).toHaveText(`Reordered ${t.login} in Todo.`);
    await expect(cardLink(page, t.login)).toBeFocused();
  });
});
