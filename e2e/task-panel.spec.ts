import type { Page } from '@playwright/test';

import { ACCOUNTS, announcement, answer, makeProject, card, cardLink, cardsIn, expect, rest, test, type Project } from './world';

const panel = (page: Page) => page.getByRole('complementary');
const leaveDialog = (page: Page, id: string) => page.getByRole('dialog', { name: `Leave ${id} without saving?` });

async function open(page: Page, project: Project, id: string) {
  await page.goto(`/p/${project.key}?task=${id}`);
  await expect(panel(page).getByLabel('Title')).toBeVisible();
}

/** Opens the description editor and types a draft into it and into the comment box. */
async function startDrafts(page: Page) {
  await page.getByRole('button', { name: 'Edit description' }).click();
  await page.getByRole('textbox', { name: 'Description' }).fill('Unsaved description');
  await page.getByLabel('Add a comment').fill('Unsent comment');
}

test.describe('task panel', () => {
  test('opens from a card with focus on its heading, and closes back to the card', async ({ page, project }) => {
    const id = await project.task('Open me', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await cardLink(page, id).click();
    await expect(page).toHaveURL(new RegExp(`\\?task=${id}$`));
    await expect(panel(page).getByRole('heading', { level: 2, name: `Task ${id}` })).toBeFocused();
    await expect(panel(page).getByLabel('Title')).toHaveValue('Open me');

    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/p/${project.key}$`));
    await expect(cardLink(page, id)).toBeFocused();

    await cardLink(page, id).click();
    await panel(page).getByRole('button', { name: 'Close' }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(cardLink(page, id)).toBeFocused();
  });

  test('saves each field as it changes, and the card follows', async ({ page, project }) => {
    const id = await project.task('Plain', { column: 'Todo' });
    await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
    await open(page, project, id);

    await panel(page).getByLabel('Title').fill('Renamed');
    await panel(page).getByLabel('Title').press('Enter');
    await expect(announcement(page)).toHaveText(`${id}: title saved.`);
    await expect(cardLink(page, id)).toHaveText('Renamed');

    await panel(page).getByLabel('Priority').selectOption('Urgent');
    await expect(announcement(page)).toHaveText(`${id}: priority saved.`);
    await panel(page).getByLabel('Assignee').selectOption({ label: 'Wes Writer (@wes)' });
    await expect(announcement(page)).toHaveText(`${id}: assignee saved.`);
    await panel(page).getByLabel('Due date').fill('2027-02-03');
    await expect(announcement(page)).toHaveText(`${id}: due date saved.`);
    await panel(page).getByRole('checkbox', { name: 'Bug' }).check();
    await expect(announcement(page)).toHaveText(`${id}: labels saved.`);

    await expect(card(page, id).getByRole('listitem')).toHaveText([/Urgent/, 'Bug', /Due Wed, 3 Feb 2027$/, /Assigned to wes/]);
    expect(await rest('GET', `/tasks/${id}`)).toMatchObject({
      title: 'Renamed',
      priority: 'urgent',
      assignee: 'wes',
      due_date: '2027-02-03',
      labels: ['Bug'],
    });
  });

  test('an emptied title goes back to the saved one', async ({ page, project }) => {
    const id = await project.task('Keep me', { column: 'Todo' });
    await open(page, project, id);
    await panel(page).getByLabel('Title').fill('');
    await panel(page).getByLabel('Title').press('Tab');
    await expect(panel(page).getByLabel('Title')).toHaveValue('Keep me');
  });

  test('the description is edited as Markdown, with focus following the editor', async ({ page, project }) => {
    const id = await project.task('Describe me', { column: 'Todo' });
    await open(page, project, id);
    await expect(panel(page).getByText('No description.')).toBeVisible();
    await page.getByRole('button', { name: 'Edit description' }).click();
    const box = page.getByRole('textbox', { name: 'Description' });
    await expect(box).toBeFocused();
    await box.fill('Some **bold** text');
    await page.getByRole('button', { name: 'Save description' }).click();
    await expect(announcement(page)).toHaveText(`${id}: description saved.`);
    await expect(panel(page).locator('strong', { hasText: 'bold' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit description' })).toBeFocused();

    // Cancel throws the draft away.
    await page.getByRole('button', { name: 'Edit description' }).click();
    await box.fill('Never mind');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Edit description' })).toBeFocused();
    await page.getByRole('button', { name: 'Edit description' }).click();
    await expect(box).toHaveValue('Some **bold** text');
  });

  // TL-32: saving anything else used to reset the description box to the saved text.
  test.describe('unsaved text survives other changes to the task', () => {
    const changes: Record<string, (page: Page, id: string) => Promise<unknown>> = {
      'the title, saved with Enter': async (page) => {
        await panel(page).getByLabel('Title').fill('New title');
        await panel(page).getByLabel('Title').press('Enter');
      },
      'the title, saved by leaving it': async (page) => {
        await panel(page).getByLabel('Title').fill('New title');
        await panel(page).getByLabel('Title').press('Tab');
      },
      'the priority': (page) => panel(page).getByLabel('Priority').selectOption('High'),
      'the assignee': (page) => panel(page).getByLabel('Assignee').selectOption({ label: 'Wes Writer (@wes)' }),
      'the due date': (page) => panel(page).getByLabel('Due date').fill('2027-05-06'),
      'a label': (page) => panel(page).getByRole('checkbox', { name: 'Bug' }).check(),
      'the column': (page) => panel(page).getByLabel('Column').selectOption('Done'),
    };
    for (const [what, change] of Object.entries(changes)) {
      test(`changing ${what}`, async ({ page, project }) => {
        const id = await project.task('Draft holder', { column: 'Todo', description: 'Saved description' });
        await rest('POST', `/projects/${project.key}/labels`, { name: 'Bug', colour: 'red' });
        await open(page, project, id);
        await startDrafts(page);
        await change(page, id);
        await expect(announcement(page)).toContainText(/saved\.|Moved /);
        await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Unsaved description');
        await expect(page.getByLabel('Add a comment')).toHaveValue('Unsent comment');
      });
    }

    test('sending a comment keeps the description draft and empties the comment box', async ({ page, project }) => {
      const id = await project.task('Draft holder', { column: 'Todo', description: 'Saved description' });
      await open(page, project, id);
      await startDrafts(page);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      await expect(announcement(page)).toHaveText(`Comment added to ${id}.`);
      await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Unsaved description');
      await expect(page.getByLabel('Add a comment')).toHaveValue('');
    });

    test('a half-typed title survives another field saving', async ({ page, project }) => {
      const id = await project.task('Half', { column: 'Todo' });
      await open(page, project, id);
      const title = panel(page).getByLabel('Title');
      // Typed, but not yet committed: the box still has focus.
      await title.press('End');
      await title.pressSequentially(' typed');
      await panel(page)
        .getByLabel('Priority')
        .evaluate((el: HTMLSelectElement) => {
          el.value = 'low';
          el.dispatchEvent(new Event('change', { bubbles: true }));
        });
      await expect(announcement(page)).toHaveText(`${id}: priority saved.`);
      await expect(title).toHaveValue('Half typed');
    });

    test('a change made elsewhere does not replace the draft', async ({ page, project }) => {
      const id = await project.task('Draft holder', { column: 'Todo', description: 'Saved description' });
      await open(page, project, id);
      await startDrafts(page);
      await rest('PATCH', `/tasks/${id}`, { description: 'Changed by an agent', title: 'Renamed by an agent' });
      // The next save brings the agent's changes to the page.
      await panel(page).getByLabel('Priority').selectOption('Low');
      await expect(panel(page).getByLabel('Title')).toHaveValue('Renamed by an agent');
      await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Unsaved description');
    });
  });

  // TL-26: every way out of a task with unsaved text asks first.
  test.describe('leaving with unsaved text', () => {
    test('Escape asks; Keep editing returns to the draft; Discard closes', async ({ page, project }) => {
      const id = await project.task('Guarded', { column: 'Todo' });
      await open(page, project, id);
      await page.getByRole('button', { name: 'Edit description' }).click();
      await page.getByRole('textbox', { name: 'Description' }).fill('Draft');
      await page.keyboard.press('Escape');
      const dialog = leaveDialog(page, id);
      await expect(dialog).toContainText('Your changes to the description will be lost.');
      await dialog.getByRole('button', { name: 'Keep editing' }).click();
      await expect(page.getByRole('textbox', { name: 'Description' })).toBeFocused();
      await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Draft');

      await page.keyboard.press('Escape');
      await dialog.getByRole('button', { name: 'Discard' }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect(cardLink(page, id)).toBeFocused();
    });

    test('the Close button asks, and names both drafts', async ({ page, project }) => {
      const id = await project.task('Guarded', { column: 'Todo' });
      await open(page, project, id);
      await startDrafts(page);
      await panel(page).getByRole('button', { name: 'Close' }).click();
      await expect(leaveDialog(page, id)).toContainText('Your changes to the description and your unsent comment will be lost.');
      // Focus starts on the safe answer. Escape in the dialog closes the dialog, not the task.
      await expect(leaveDialog(page, id).getByRole('button', { name: 'Keep editing' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(leaveDialog(page, id)).toBeHidden();
      await expect(page.getByLabel('Add a comment')).toHaveValue('Unsent comment');
    });

    test('a link to another page asks, and goes there on Discard', async ({ page, project }) => {
      const id = await project.task('Guarded', { column: 'Todo' });
      await open(page, project, id);
      await page.getByLabel('Add a comment').fill('Unsent comment');
      await page.getByRole('navigation').getByRole('link', { name: 'Search' }).click();
      await expect(leaveDialog(page, id)).toContainText('Your unsent comment will be lost.');
      await expect(page).toHaveURL(new RegExp(`\\?task=${id}$`));
      await leaveDialog(page, id).getByRole('button', { name: 'Keep editing' }).click();
      await expect(page.getByLabel('Add a comment')).toBeFocused();

      await page.getByRole('navigation').getByRole('link', { name: 'Search' }).click();
      await leaveDialog(page, id).getByRole('button', { name: 'Discard' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Search tasks' })).toBeVisible();
    });

    test('opening another task asks, and the next task starts clean', async ({ page, project }) => {
      const first = await project.task('First', { column: 'Todo' });
      const second = await project.task('Second', { column: 'Todo' });
      await open(page, project, first);
      await page.getByLabel('Add a comment').fill('Unsent comment');
      await cardLink(page, second).click();
      await leaveDialog(page, first).getByRole('button', { name: 'Discard' }).click();
      await expect(panel(page).getByLabel('Title')).toHaveValue('Second');
      await expect(page.getByLabel('Add a comment')).toHaveValue('');
      await expect(panel(page).getByRole('heading', { name: `Task ${second}` })).toBeFocused();
    });

    test('the Back button asks', async ({ page, project }) => {
      const id = await project.task('Guarded', { column: 'Todo' });
      await page.goto(`/p/${project.key}`);
      await cardLink(page, id).click();
      await page.getByLabel('Add a comment').fill('Unsent comment');
      await page.goBack();
      await expect(leaveDialog(page, id)).toBeVisible();
      await expect(page.getByLabel('Add a comment')).toHaveValue('Unsent comment');
    });

    test('nothing asks when nothing is unsaved', async ({ page, project }) => {
      const id = await project.task('Clean', { column: 'Todo', description: 'Saved' });
      await open(page, project, id);
      // An opened but unchanged editor is not a draft.
      await page.getByRole('button', { name: 'Edit description' }).click();
      await page.keyboard.press('Escape');
      await expect(panel(page)).toHaveCount(0);
    });
  });

  // Screen readers jump from region to region, so a long comment is one keypress to get past.
  test('each comment is a region named by its number and author', async ({ page, project, browser }) => {
    const id = await project.task('Discuss', { column: 'Todo' });
    await rest('POST', `/tasks/${id}/comments`, { body: 'A long one:\n\n- first\n- second\n\nAnd more.' });
    const their = await (await browser.newContext({ storageState: ACCOUNTS.writer.state })).newPage();
    await open(their, project, id);
    await their.getByLabel('Add a comment').fill('Short reply');
    await their.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(announcement(their)).toHaveText(`Comment added to ${id}.`);
    await their.context().close();

    await open(page, project, id);
    const comments = panel(page).getByRole('region');
    await expect(comments).toHaveCount(2);
    await expect(comments.nth(0)).toHaveAccessibleName('Comment 1 by ada');
    await expect(comments.nth(1)).toHaveAccessibleName('Comment 2 by wes');
    await expect(comments.nth(0).getByRole('listitem')).toHaveText(['first', 'second']);
    await expect(comments.nth(1)).toContainText('Short reply');
    // The comments are not also a list: the heading already says how many there are.
    await expect(panel(page).getByRole('heading', { name: 'Comments (2)' })).toBeVisible();
    await expect(
      panel(page)
        .getByRole('listitem')
        .filter({ has: page.getByRole('region') }),
    ).toHaveCount(0);
  });

  test('comments are added in order and rendered as Markdown', async ({ page, project }) => {
    const id = await project.task('Discuss', { column: 'Todo' });
    await rest('POST', `/tasks/${id}/comments`, { body: 'From the API' });
    await open(page, project, id);
    await page.getByLabel('Add a comment').fill('A *reply* here');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(announcement(page)).toHaveText(`Comment added to ${id}.`);
    await expect(panel(page).getByRole('heading', { name: 'Comments (2)' })).toBeVisible();
    const comments = panel(page).getByRole('region', { name: /^Comment \d/ });
    // Dates are written out: day, month in words, year, then a 24-hour time.
    await expect(comments.first().locator('time')).toHaveText(/^\d{1,2} [A-Z][a-z]+ \d{4} at \d\d:\d\d$/);
    await expect(comments).toHaveText([/@ada.*From the API/s, /@ada.*A reply here/s]);
    await expect(comments.last().locator('em')).toHaveText('reply');
  });

  test.describe('task references', () => {
    const mentions = (page: Page) =>
      panel(page)
        .locator('section', { has: page.getByRole('heading', { name: /^Mentioned in/ }) })
        .getByRole('listitem');
    test('a task id in a description or comment is a link, and the other task lists where it is mentioned', async ({ page, project }) => {
      const run = await project.task('Test run', { column: 'Done' });
      const bug = await project.task('A bug it found', {
        column: 'Todo',
        description: `Found while doing ${run}. Not a task: ${project.key}-99.`,
      });
      const other = await project.task('Another', { column: 'In Progress' });
      await rest('POST', `/tasks/${other}/comments`, { body: `Same cause as ${bug}, and see ${run}.` });

      await open(page, project, bug);
      // Inline mentions keep the key as their name; the title is a supplementary description.
      const link = panel(page).getByRole('link', { name: run, exact: true });
      await expect(link).toHaveText(run);
      await expect(link).toHaveAccessibleName(run);
      await expect(link).toHaveAttribute('title', 'Test run');
      await expect(link).toHaveAccessibleDescription('Test run');
      // Tab onto the mention and follow it with the keyboard.
      await link.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
      await page.screenshot({ path: test.info().outputPath('task-mention.png') });
      await expect(panel(page).getByText(`Found while doing ${run}. Not a task: ${project.key}-99.`)).toBeVisible();
      await expect(panel(page).getByRole('link', { name: new RegExp(`${project.key}-99`) })).toHaveCount(0);
      await expect(panel(page).getByRole('heading', { name: 'Mentioned in (1)' })).toBeVisible();
      await expect(mentions(page)).toHaveText([`${other}: Another · In Progress`]);

      // Follow the link: the other task opens in the panel, without leaving the board.
      await link.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/p/${project.key}\\?task=${run}$`));
      await expect(panel(page).getByLabel('Title')).toHaveValue('Test run');
      // The link that was followed has gone with the old task: focus is on the panel's heading.
      await expect(panel(page).getByRole('heading', { name: `Task ${run}` })).toBeFocused();
      await expect(panel(page).getByRole('heading', { name: 'Mentioned in (2)' })).toBeVisible();
      await expect(mentions(page)).toHaveText([`${bug}: A bug it found · Todo`, `${other}: Another · In Progress`]);
      // And back from the other end, through a comment this time.
      await panel(page)
        .getByRole('link', { name: `${other}: Another` })
        .click();
      await expect(panel(page).getByLabel('Title')).toHaveValue('Another');
      await expect(panel(page).getByRole('heading', { name: `Task ${other}` })).toBeFocused();
      const inComment = panel(page).getByRole('region', { name: 'Comment 1 by ada' });
      await expect(inComment.getByRole('link')).toHaveText([bug, run]);
      await expect(inComment.getByRole('link', { name: bug, exact: true })).toHaveAccessibleDescription('A bug it found');
      // A task nobody mentions has no such section.
      await expect(panel(page).getByRole('heading', { name: /Mentioned in/ })).toHaveCount(0);
    });

    test('the links follow the text: a new mention appears, a removed one goes', async ({ page, project }) => {
      const first = await project.task('First', { column: 'Todo' });
      const second = await project.task('Second', { column: 'Todo' });
      await open(page, project, second);
      await page.getByLabel('Add a comment').fill(`Related to ${first}`);
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      await expect(announcement(page)).toHaveText(`Comment added to ${second}.`);
      await expect(panel(page).getByRole('link', { name: first, exact: true })).toBeVisible();

      await page.getByRole('button', { name: 'Edit description' }).click();
      await page.getByLabel('Description').fill(`Blocks nothing. ${first} again.`);
      await page.getByRole('button', { name: 'Save description' }).click();
      await expect(panel(page).getByRole('link', { name: first, exact: true })).toHaveCount(2);

      await panel(page).getByRole('link', { name: first, exact: true }).first().click();
      await expect(panel(page).getByRole('heading', { name: 'Mentioned in (1)' })).toBeVisible();
    });

    test('the filters stay on when a mention is followed', async ({ page, project }) => {
      const first = await project.task('First', { column: 'Todo' });
      const second = await project.task('Second', { column: 'Todo', description: `After ${first}` });
      await page.goto(`/p/${project.key}?view=list&task=${second}`);
      await panel(page).getByRole('link', { name: first, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`view=list&task=${first}$`));
      await expect(panel(page).getByLabel('Title', { exact: true })).toHaveValue('First');
    });

    test('a mention from another project leads to its board', async ({ page, project }) => {
      const here = await project.task('Here', { column: 'Todo' });
      const elsewhere = await makeProject();
      const there = await elsewhere.task('There', { description: `Because of ${here}` });
      await open(page, project, here);
      await expect(mentions(page)).toHaveText([`${there}: There · Backlog`]);
      await panel(page)
        .getByRole('link', { name: `${there}: There` })
        .click();
      await expect(page).toHaveURL(new RegExp(`/p/${elsewhere.key}\\?task=${there}$`));
      await expect(panel(page).getByLabel('Title')).toHaveValue('There');
      await expect(panel(page).getByRole('link', { name: here, exact: true })).toHaveAttribute('href', `/p/${project.key}?task=${here}`);
    });

    test.describe('as a member', () => {
      test.use({ storageState: ACCOUNTS.reader.state });
      test('a task in a project you cannot see is plain text and is not listed', async ({ page, project }) => {
        const here = await project.task('Here', { column: 'Todo' });
        const hidden = await makeProject();
        await rest('DELETE', `/accounts/${ACCOUNTS.reader.username}/grants/${hidden.key}`);
        const secret = await hidden.task('Secret plan', { description: `Because of ${here}` });
        await rest('PATCH', `/tasks/${here}`, { description: `Waiting for ${secret}.` });
        await open(page, project, here);
        await expect(panel(page).getByText(`Waiting for ${secret}.`)).toBeVisible();
        await expect(panel(page).getByRole('link', { name: new RegExp(secret) })).toHaveCount(0);
        await expect(panel(page).getByRole('heading', { name: /Mentioned in/ })).toHaveCount(0);
        await expect(page.getByText('Secret plan')).toHaveCount(0);
      });
    });
  });

  test.describe('editing and deleting comments', () => {
    const comment = (page: Page, n: number, author: string) => panel(page).getByRole('region', { name: `Comment ${n} by ${author}` });
    const asWriter = async (id: string, body: string) => {
      // The admin makes a token for the writer, and the comment is posted with it.
      const token = await rest('POST', '/tokens', { name: `w-${Date.now()}`, username: ACCOUNTS.writer.username });
      const res = await fetch(`http://localhost:3200/api/v1/tasks/${id}/comments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      expect(res.status).toBe(201);
    };

    test('the author edits a comment in place; it then says it was edited', async ({ page, project }) => {
      const id = await project.task('Discuss', { column: 'Todo' });
      await rest('POST', `/tasks/${id}/comments`, { body: 'Frist *draft*' });
      await open(page, project, id);
      const mine = comment(page, 1, 'ada');
      await expect(mine).not.toContainText('edited');

      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      const box = mine.getByLabel('Edit comment');
      await expect(box).toBeFocused();
      await expect(box).toHaveValue('Frist *draft*');
      await expect(mine.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      // Cancel puts everything back, and focus on the Edit button.
      await box.fill('Something else');
      await mine.getByRole('button', { name: 'Cancel' }).click();
      await expect(mine).toContainText('Frist draft');
      await expect(mine.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();

      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(box).toHaveValue('Frist *draft*');
      await box.fill('First *draft*');
      await mine.getByRole('button', { name: 'Save comment' }).click();
      await expect(announcement(page)).toHaveText('Comment saved.');
      await expect(mine.locator('em')).toHaveText('draft');
      await expect(mine).toContainText('First draft');
      await expect(mine.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
      // Two times now: when it was written and when it was edited.
      await expect(mine.locator('p').first()).toHaveText(/^@ada · .+ at \d\d:\d\d · edited .+ at \d\d:\d\d$/);
      await expect(mine.locator('time')).toHaveCount(2);

      await page.reload();
      await expect(comment(page, 1, 'ada')).toContainText('First draft');
      await expect(comment(page, 1, 'ada')).toContainText('edited');
    });

    test('saving a comment unchanged does not mark it as edited', async ({ page, project }) => {
      const id = await project.task('Discuss', { column: 'Todo' });
      await rest('POST', `/tasks/${id}/comments`, { body: 'As it was' });
      await open(page, project, id);
      const mine = comment(page, 1, 'ada');
      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      await mine.getByRole('button', { name: 'Save comment' }).click();
      await expect(mine.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
      await expect(mine).not.toContainText('edited');
      // An emptied comment is not saved.
      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      await mine.getByLabel('Edit comment').fill('   ');
      await mine.getByRole('button', { name: 'Save comment' }).click();
      await expect(mine.getByLabel('Edit comment')).toBeVisible();
    });

    test('deleting a comment asks first, then removes it and renumbers the rest', async ({ page, project }) => {
      const id = await project.task('Discuss', { column: 'Todo' });
      await rest('POST', `/tasks/${id}/comments`, { body: 'Goes away' });
      await rest('POST', `/tasks/${id}/comments`, { body: 'Stays' });
      await open(page, project, id);

      await comment(page, 1, 'ada').getByRole('button', { name: 'Delete', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Delete this comment?' });
      await expect(dialog).toContainText('It will no longer be shown, and cannot be restored from here.');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(panel(page).getByRole('region')).toHaveCount(2);
      await expect(comment(page, 1, 'ada').getByRole('button', { name: 'Delete', exact: true })).toBeFocused();

      await comment(page, 1, 'ada').getByRole('button', { name: 'Delete', exact: true }).click();
      await answer(page, 'Delete this comment?', 'Delete comment');
      await expect(announcement(page)).toHaveText('Comment deleted.');
      await expect(panel(page).getByRole('region')).toHaveCount(1);
      await expect(comment(page, 1, 'ada')).toContainText('Stays');
      // The button is gone with its comment: focus goes to the Comments heading, which gives the new count.
      const heading = panel(page).getByRole('heading', { name: 'Comments (1)' });
      await expect(heading).toBeFocused();
    });

    test("an admin can delete someone else's comment but not edit it", async ({ page, project }) => {
      const id = await project.task('Discuss', { column: 'Todo' });
      await asWriter(id, 'From Wes');
      await open(page, project, id);
      const theirs = comment(page, 1, 'wes');
      await expect(theirs.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      await theirs.getByRole('button', { name: 'Delete', exact: true }).click();
      await answer(page, 'Delete this comment?', 'Delete comment');
      await expect(announcement(page)).toHaveText('Comment deleted.');
      await expect(panel(page).getByRole('heading', { name: 'Comments (0)' })).toBeFocused();
    });

    test('an unsaved edit is kept when the task updates, and leaving asks about it', async ({ page, project }) => {
      const id = await project.task('Discuss', { column: 'Todo' });
      await rest('POST', `/tasks/${id}/comments`, { body: 'Original' });
      await open(page, project, id);
      const mine = comment(page, 1, 'ada');
      await mine.getByRole('button', { name: 'Edit', exact: true }).click();
      await mine.getByLabel('Edit comment').fill('Half-written change');

      await panel(page).getByLabel('Priority').selectOption('high');
      await expect(announcement(page)).toHaveText(`${id}: priority saved.`);
      await expect(mine.getByLabel('Edit comment')).toHaveValue('Half-written change');

      await panel(page).getByRole('button', { name: 'Close' }).click();
      await expect(leaveDialog(page, id)).toContainText('Your changes to a comment will be lost.');
      await leaveDialog(page, id).getByRole('button', { name: 'Keep editing' }).click();
      await expect(mine.getByLabel('Edit comment')).toBeFocused();
      await expect(mine.getByLabel('Edit comment')).toHaveValue('Half-written change');

      // With a new comment half-written too, both are named.
      await page.getByLabel('Add a comment').fill('Unsent');
      await panel(page).getByRole('button', { name: 'Close' }).click();
      await expect(leaveDialog(page, id)).toContainText('Your changes to a comment and your unsent comment will be lost.');
      await leaveDialog(page, id).getByRole('button', { name: 'Discard' }).click();
      await expect(panel(page)).toHaveCount(0);
    });

    test.describe('as a member with write access', () => {
      test.use({ storageState: ACCOUNTS.writer.state });
      test('only their own comments can be edited or deleted', async ({ page, project }) => {
        const id = await project.task('Discuss', { column: 'Todo' });
        await rest('POST', `/tasks/${id}/comments`, { body: 'From Ada' });
        await asWriter(id, 'From Wes');
        await open(page, project, id);
        await expect(comment(page, 1, 'ada').getByRole('button')).toHaveCount(0);
        await expect(comment(page, 2, 'wes').getByRole('button')).toHaveText(['Edit', 'Delete']);
      });
    });

    test.describe('with read access', () => {
      test.use({ storageState: ACCOUNTS.reader.state });
      test('comments have no buttons', async ({ page, project }) => {
        const id = await project.task('Discuss', { column: 'Todo' });
        await rest('POST', `/tasks/${id}/comments`, { body: 'From Ada' });
        await open(page, project, id);
        await expect(comment(page, 1, 'ada')).toContainText('From Ada');
        await expect(comment(page, 1, 'ada').getByRole('button')).toHaveCount(0);
      });
    });
  });

  test.describe('in another time zone', () => {
    test.use({ timezoneId: 'Asia/Tokyo' });
    test("times are in the reader's zone, also when the page is loaded with the task open", async ({ page, project }) => {
      const id = await project.task('Zoned', { column: 'Todo' });
      const { comment } = await rest('POST', `/tasks/${id}/comments`, { body: 'When?' });
      const tokyo = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Tokyo',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(comment.created_at));
      const time = panel(page).getByRole('region', { name: 'Comment 1 by ada' }).locator('time');
      // The server doesn't know the reader's zone; the page corrects the time once it is running.
      await open(page, project, id);
      await expect(time).toHaveText(new RegExp(` at ${tokyo}$`));
      await page.goto(`/p/${project.key}`);
      await cardLink(page, id).click();
      await expect(time).toHaveText(new RegExp(` at ${tokyo}$`));
    });
  });

  test('Markdown cannot inject scripts or event handlers', async ({ page, project }) => {
    const id = await project.task('Hostile', {
      column: 'Todo',
      description: '<img src=x onerror="window.__pwned=1"> <script>window.__pwned=1</script> [link](javascript:window.__pwned=1) safe text',
    });
    await open(page, project, id);
    await expect(panel(page).getByText('safe text')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__pwned)).toBeUndefined();
    await expect(panel(page).locator('script, [onerror], a[href^="javascript:"]')).toHaveCount(0);
  });

  test('moving into a blocked column from the panel asks for the reason in place', async ({ page, project }) => {
    const id = await project.task('Stuck', { column: 'Todo' });
    await open(page, project, id);
    await panel(page).getByLabel('Column').selectOption('Blocked');
    await panel(page).getByLabel('Why is it blocked? (required for Blocked)').fill('Waiting on a vendor');
    await panel(page).getByRole('button', { name: 'Move', exact: true }).click();
    await expect(announcement(page)).toHaveText(`Moved ${id} to Blocked.`);
    await expect(panel(page).getByText('Blocked: Waiting on a vendor')).toBeVisible();
    expect(await cardsIn(page, 'Blocked')).toEqual([id]);
  });

  test('archiving asks first, removes the card, and a manager can restore it', async ({ page, project }) => {
    const id = await project.task('Old news', { column: 'Todo' });
    await open(page, project, id);
    await panel(page).getByRole('button', { name: 'Archive' }).click();
    const dialog = page.getByRole('dialog', { name: `Archive ${id}?` });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(card(page, id)).toBeVisible();

    await panel(page).getByRole('button', { name: 'Archive' }).click();
    await dialog.getByRole('button', { name: 'Archive task' }).click();
    await expect(announcement(page)).toHaveText(`${id} archived. A manager or admin can restore it.`);
    await expect(panel(page)).toHaveCount(0);
    await expect(card(page, id)).toHaveCount(0);

    await open(page, project, id);
    await expect(panel(page).getByText('This task is archived and read-only.')).toBeVisible();
    await expect(panel(page).getByLabel('Title')).toBeDisabled();
    await panel(page).getByRole('button', { name: 'Restore task' }).click();
    await expect(announcement(page)).toContainText(`${id} restored to Todo.`);
    await expect(card(page, id)).toBeVisible();
    await expect(panel(page).getByRole('heading', { name: `Task ${id}` })).toBeFocused();
  });

  test('a task that does not exist says so', async ({ page, project }) => {
    await page.goto(`/p/${project.key}?task=${project.key}-999`);
    await expect(panel(page).getByRole('alert')).toContainText(`${project.key}-999`);
  });

  test.describe('as a member with write access', () => {
    test.use({ storageState: ACCOUNTS.writer.state });
    test('can edit and comment, and the comment is theirs', async ({ page, project }) => {
      const id = await project.task('Shared', { column: 'Todo' });
      await open(page, project, id);
      await page.getByLabel('Add a comment').fill('On it');
      await page.getByRole('button', { name: 'Comment', exact: true }).click();
      await expect(panel(page).getByRole('region', { name: 'Comment 1 by wes' })).toHaveText(/@wes.*On it/s);
    });
  });
});
