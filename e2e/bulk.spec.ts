// Selecting several tasks and changing them in one go (TL-47), on the board and on the list.
import type { Page } from '@playwright/test';

import { ACCOUNTS, announcement, card, cardLink, cardsIn, column, expect, rest, test, type Project } from './world';

async function arrange(project: Project) {
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
  await rest('POST', `/projects/${project.key}/labels`, { name: 'Docs', colour: 'yellow' });
  const one = await project.task('First task', { column: 'Todo', labels: ['Docs'] });
  const two = await project.task('Second task', { column: 'Todo', labels: ['Bug', 'Docs'] });
  const three = await project.task('Third task', { column: 'Todo' });
  const other = await project.task('Elsewhere', { column: 'In Progress' });
  return { one, two, three, other };
}
const pick = (page: Page, id: string) => page.getByRole('checkbox', { name: `Select ${id}`, exact: true });
const bar = (page: Page) => page.locator('section', { has: page.getByRole('heading', { name: /selected$/ }) });
const count = (page: Page, text: string) => page.getByRole('heading', { level: 2, name: text, exact: true });
const field = (page: Page, name: string) => bar(page).getByLabel(name, { exact: true });
const apply = (page: Page, n: number) => page.getByRole('button', { name: `Apply to ${n} ${n === 1 ? 'task' : 'tasks'}`, exact: true });
const get = (id: string) => rest('GET', `/tasks/${id}`);

test.describe('changing several tasks at once', () => {
  test('tasks are selected with checkboxes, and the count is a heading and is announced', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    // Nothing selected: no actions in the way.
    await expect(page.getByRole('heading', { name: /selected$/ })).toHaveCount(0);

    await pick(page, t.one).check();
    await expect(count(page, '1 task selected')).toBeVisible();
    await expect(announcement(page)).toHaveText('1 task selected.');
    await expect(pick(page, t.one)).toBeFocused();
    await pick(page, t.three).check();
    await expect(count(page, '2 tasks selected')).toBeVisible();
    await expect(announcement(page)).toHaveText('2 tasks selected.');
    await pick(page, t.one).uncheck();
    await expect(count(page, '1 task selected')).toBeVisible();

    // A whole column at once; what was selected elsewhere stays.
    await pick(page, t.other).check();
    await column(page, 'Todo').getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(count(page, '4 tasks selected')).toBeVisible();
    await expect(announcement(page)).toHaveText('4 tasks selected.');
    for (const id of [t.one, t.two, t.three, t.other]) await expect(pick(page, id)).toBeChecked();

    // Clearing takes the actions away again; focus goes to the first task that was selected.
    await page.getByRole('button', { name: 'Clear selection' }).click();
    await expect(announcement(page)).toHaveText('No tasks selected.');
    await expect(page.getByRole('heading', { name: /selected$/ })).toHaveCount(0);
    for (const id of [t.one, t.two, t.three, t.other]) await expect(pick(page, id)).not.toBeChecked();
    await expect(cardLink(page, t.one)).toBeFocused();
  });

  test('one change is made to every selected task, and said once', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await pick(page, t.two).check();
    await field(page, 'Assign to').selectOption({ label: ACCOUNTS.writer.name });
    await field(page, 'Set priority').selectOption({ label: 'High' });
    await field(page, 'Add label').selectOption('Bug');
    await field(page, 'Remove label').selectOption('Docs');
    await field(page, 'Set due date').fill('2027-03-01');
    await apply(page, 2).click();

    await expect(announcement(page)).toHaveText('2 tasks changed.');
    await expect(page.getByRole('main').getByText('2 tasks changed.', { exact: true })).toBeVisible();
    // The count that was waiting to be announced does not come after it.
    await page.waitForTimeout(700);
    await expect(announcement(page)).toHaveText('2 tasks changed.');
    for (const id of [t.one, t.two]) {
      expect(await get(id)).toMatchObject({
        assignee: ACCOUNTS.writer.username,
        priority: 'high',
        labels: ['Bug'],
        due_date: '2027-03-01',
      });
      await expect(card(page, id)).toContainText('High');
      await expect(card(page, id)).toContainText(`@${ACCOUNTS.writer.username}`);
    }
    expect(await get(t.three)).toMatchObject({ assignee: null, priority: 'none', labels: [] });
    // The tasks that were changed are no longer selected, and focus is on the first of them.
    await expect(page.getByRole('heading', { name: /selected$/ })).toHaveCount(0);
    await expect(pick(page, t.one)).not.toBeChecked();
    await expect(cardLink(page, t.one)).toBeFocused();

    // Clearing the assignee and the due date.
    await pick(page, t.one).check();
    await field(page, 'Assign to').selectOption({ label: 'Nobody' });
    await bar(page).getByLabel('Clear the due date').check();
    await apply(page, 1).click();
    await expect(announcement(page)).toHaveText('1 task changed.');
    expect(await get(t.one)).toMatchObject({ assignee: null, due_date: null, priority: 'high' });
  });

  test('applying with nothing chosen changes nothing and says what to do', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await apply(page, 1).click();
    await expect(announcement(page)).toHaveText('Error: Choose a change to make first.');
    await expect(count(page, '1 task selected')).toBeVisible();
    expect((await get(t.one)).version).toBe(1);
  });

  test('the selected tasks move together, and a blocked column asks for the reason', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.three).check();
    await pick(page, t.one).check();
    await expect(field(page, 'Blocked reason')).toHaveCount(0);
    await field(page, 'Move to column').selectOption('Done');
    await apply(page, 2).click();
    await expect(announcement(page)).toHaveText('2 tasks changed.');
    // In the order they are on the board, not the order they were ticked in.
    await expect.poll(() => cardsIn(page, 'Done')).toEqual([t.one, t.three]);
    await expect(cardLink(page, t.one)).toBeFocused();

    await pick(page, t.one).check();
    await pick(page, t.two).check();
    await field(page, 'Move to column').selectOption('Blocked');
    await field(page, 'Blocked reason').fill('Waiting for a vendor');
    await apply(page, 2).click();
    await expect(announcement(page)).toHaveText('2 tasks changed.');
    await expect.poll(() => cardsIn(page, 'Blocked')).toEqual([t.two, t.one]);
    expect((await get(t.two)).blocked_reason).toBe('Waiting for a vendor');
  });

  test('a blocked column cannot be chosen without a reason', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await field(page, 'Move to column').selectOption('Blocked');
    await apply(page, 1).click();
    // The browser stops the form at the empty field.
    await expect(field(page, 'Blocked reason')).toBeFocused();
    expect(await cardsIn(page, 'Blocked')).toEqual([]);
  });

  test('tasks that cannot be changed are named with the reason and stay selected', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await pick(page, t.three).check();
    await field(page, 'Add label').selectOption('Bug');
    // Meanwhile the label is deleted by someone else.
    await rest('DELETE', `/projects/${project.key}/labels/Bug`);
    await apply(page, 2).click();
    await expect(announcement(page)).toHaveText(`Error: No tasks changed. 2 could not be changed: ${t.one}, ${t.three}.`);
    const refused = page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ hasText: /don't exist/ });
    await expect(refused).toHaveCount(2);
    await expect(refused.first()).toContainText(t.one);
    await expect(count(page, '2 tasks selected')).toBeVisible();
    await expect(pick(page, t.three)).toBeChecked();
    await expect(apply(page, 2)).toBeFocused();
  });

  test('when some tasks are refused, the others are still changed', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await pick(page, t.two).check();
    await field(page, 'Set priority').selectOption({ label: 'Urgent' });
    // Meanwhile one of them is archived by someone else.
    await rest('DELETE', `/tasks/${t.two}`);
    await apply(page, 2).click();
    await expect(announcement(page)).toHaveText(`Error: 1 task changed. 1 could not be changed: ${t.two}.`);
    await expect(
      page
        .getByRole('main')
        .getByRole('listitem')
        .filter({ hasText: /is archived/ }),
    ).toHaveCount(1);
    expect((await get(t.one)).priority).toBe('urgent');
    await expect(card(page, t.two)).toHaveCount(0);
  });

  test('archiving asks first, then archives every selected task', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await pick(page, t.one).check();
    await pick(page, t.two).check();
    await page.getByRole('button', { name: 'Archive 2 tasks', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Archive 2 tasks?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Archive 2 tasks', exact: true })).toBeFocused();
    expect(await cardsIn(page, 'Todo')).toEqual([t.one, t.two, t.three]);

    await page.getByRole('button', { name: 'Archive 2 tasks', exact: true }).click();
    await dialog.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(announcement(page)).toHaveText('2 tasks archived.');
    await expect.poll(() => cardsIn(page, 'Todo')).toEqual([t.three]);
    await expect(page.getByRole('heading', { name: /selected$/ })).toHaveCount(0);
    // The tasks are gone from the board: focus goes to the filters, above it.
    await expect(page.locator('summary', { hasText: 'Filters' })).toBeFocused();
    expect((await get(t.one)).archived).toBe(true);
  });

  test('a task the filters hide leaves the selection', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}`);
    await column(page, 'Todo').getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(count(page, '3 tasks selected')).toBeVisible();
    await page.getByLabel('Search tasks').fill('second');
    await expect(count(page, '1 task selected')).toBeVisible();
    await page.getByLabel('Search tasks').fill('');
    await expect(page.locator('[data-task]')).toHaveCount(4);
    // It does not come back by itself.
    await expect(count(page, '1 task selected')).toBeVisible();
    await expect(pick(page, t.two)).toBeChecked();
    await expect(pick(page, t.one)).not.toBeChecked();
    // Select all takes only what shows.
    await page.getByLabel('Search tasks').fill('first');
    await expect(count(page, 'No tasks selected')).toHaveCount(0);
    await column(page, 'Todo').getByRole('button', { name: 'Select all', exact: true }).click();
    await expect(count(page, '1 task selected')).toBeVisible();
  });

  test('the list has the same: a checkbox per row, one for all rows, and the same actions', async ({ page, project }) => {
    const t = await arrange(project);
    await page.goto(`/p/${project.key}?view=list`);
    await pick(page, t.two).check();
    await expect(count(page, '1 task selected')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select all' }).check();
    await expect(count(page, '4 tasks selected')).toBeVisible();
    await expect(announcement(page)).toHaveText('4 tasks selected.');
    await page.getByRole('checkbox', { name: 'Select all' }).uncheck();
    await expect(announcement(page)).toHaveText('No tasks selected.');
    await expect(page.getByRole('heading', { name: /selected$/ })).toHaveCount(0);

    await pick(page, t.one).check();
    await pick(page, t.three).check();
    // The selection is the same on the board.
    await page.getByRole('link', { name: 'Board', exact: true }).click();
    await expect(pick(page, t.three)).toBeChecked();
    await page.getByRole('link', { name: 'List', exact: true }).click();
    await expect(count(page, '2 tasks selected')).toBeVisible();

    await field(page, 'Assign to').selectOption({ label: ACCOUNTS.agent.name });
    await apply(page, 2).click();
    await expect(announcement(page)).toHaveText('2 tasks changed.');
    await expect(page.locator(`[data-row="${t.one}"]`)).toContainText(`@${ACCOUNTS.agent.username}`);
    await expect(cardLink(page, t.one)).toBeFocused();
    await expect(page.getByRole('checkbox', { name: 'Select all' })).not.toBeChecked();
  });

  test('someone who can only read has nothing to select', async ({ browser, project }) => {
    const t = await arrange(project);
    const context = await browser.newContext({ storageState: ACCOUNTS.reader.state });
    const page = await context.newPage();
    await page.goto(`/p/${project.key}`);
    await expect(card(page, t.one)).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Select all' })).toHaveCount(0);
    await page.goto(`/p/${project.key}?view=list`);
    await expect(page.getByRole('table')).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await context.close();
  });
});
