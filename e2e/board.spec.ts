import { ACCOUNTS, announcement, card, cardLink, cardsIn, column, expect, rest, slowWrites, test } from './world';

test.describe('board', () => {
  test('is outlined by headings: project, columns, task titles', async ({ page, project }) => {
    await project.task('Write the guide', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${project.name} ${project.key}`);
    await expect(page.getByRole('heading', { level: 2 })).toHaveText([
      'Backlog',
      'Todo',
      'In Progress',
      'Blocked',
      'Ready for Review',
      'Done',
    ]);
    // Only the title is in the heading, so jumping by heading reads just the name.
    await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Write the guide']);
    await expect(page).toHaveTitle(`${project.name} - Toralane`);
  });

  test('a card says its id, priority, labels, due date and assignee as separate items', async ({ page, project }) => {
    // The due date is read in full ("Monday, 1 March 2027") and shown briefly.
    const id = await project.task('Ship it', { priority: 'high', due_date: '2027-03-01', assignee: ACCOUNTS.agent.username });
    await page.goto(`/p/${project.key}`);
    await expect(card(page, id)).toMatchAriaSnapshot(`
      - listitem:
        - heading "Ship it" [level=3]:
          - link "Ship it"
        - paragraph: ${id}
        - button "Move ${id} to…"
        - list:
          - listitem: High
          - listitem: Due Monday, 1 March 2027
          - listitem: Assigned to bot (agent)
    `);
    await expect(card(page, id).getByText('Due Mon, 1 Mar 2027')).toBeVisible();
  });

  test('typing a title under a column adds a task there', async ({ page, project }) => {
    await page.goto(`/p/${project.key}`);
    const box = page.getByLabel('Add a task to Todo');
    // Not in a form: NVDA lists every form with the landmarks, one stop per column on the way to the task panel.
    expect(await box.evaluate((el) => el.closest('form') === null)).toBe(true);
    await box.fill('Buy milk');
    await box.press('Enter');
    await expect(announcement(page)).toHaveText(`Created ${project.key}-1 in Todo.`);
    await expect(column(page, 'Todo').getByRole('link', { name: 'Buy milk' })).toBeVisible();
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
    await expect(column(page, 'Todo').getByText('Category: Ready, 1 task', { exact: true })).toBeAttached();
  });

  test('the Move menu moves a card and keeps focus on it', async ({ page, project }) => {
    const id = await project.task('Travel', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await expect(page.getByRole('menuitem', { name: 'Todo current' })).toBeDisabled();
    await page.getByRole('menuitem', { name: 'In Progress' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${id} to In Progress.`);
    expect(await cardsIn(page, 'In Progress')).toEqual([id]);
    await expect(cardLink(page, id)).toBeFocused();
    // And it is really saved.
    await page.reload();
    expect(await cardsIn(page, 'In Progress')).toEqual([id]);
  });

  test('the Move menu offers only the reorderings that change something', async ({ page, project }) => {
    const first = await project.task('First', { column: 'Todo' });
    const second = await project.task('Second', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await page.getByRole('button', { name: `Move ${first} to…` }).click();
    await expect(page.getByRole('menuitem', { name: 'Down', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Up', exact: true })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: 'Top of column' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Bottom of column' }).click();
    await expect(announcement(page)).toHaveText(`Reordered ${first} in Todo.`);
    expect(await cardsIn(page, 'Todo')).toEqual([second, first]);
    await expect(cardLink(page, first)).toBeFocused();
  });

  test('Done shows the most recently finished task first', async ({ page, project }) => {
    const old = await project.task('Finished long ago', { column: 'Done' });
    const viaMenu = await project.task('By the menu', { column: 'In Progress' });
    const viaKeys = await project.task('By the keyboard', { column: 'Ready for Review' });
    await page.goto(`/p/${project.key}`);

    await page.getByRole('button', { name: `Move ${viaMenu} to…` }).click();
    await page.getByRole('menuitem', { name: 'Done' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${viaMenu} to Done.`);
    expect(await cardsIn(page, 'Done')).toEqual([viaMenu, old]);
    await expect(cardLink(page, viaMenu)).toBeFocused();

    await cardLink(page, viaKeys).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(announcement(page)).toHaveText(`Moved ${viaKeys} to Done.`);
    expect(await cardsIn(page, 'Done')).toEqual([viaKeys, viaMenu, old]);
    await expect(cardLink(page, viaKeys)).toBeFocused();

    // A task added straight to Done counts as just finished too.
    await page.getByLabel('Add a task to Done').fill('Done already');
    await page.getByLabel('Add a task to Done').press('Enter');
    await expect(announcement(page)).toHaveText(`Created ${project.key}-4 in Done.`);
    await expect.poll(() => cardsIn(page, 'Done')).toEqual([`${project.key}-4`, viaKeys, viaMenu, old]);

    // The order is the server's, not only the page's.
    await page.reload();
    expect(await cardsIn(page, 'Done')).toEqual([`${project.key}-4`, viaKeys, viaMenu, old]);
    // Other columns still add at the bottom.
    await page.getByRole('button', { name: `Move ${old} to…` }).click();
    await page.getByRole('menuitem', { name: 'Ready for Review' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${old} to Ready for Review.`);
    const waiting = await project.task('Waiting', { column: 'Todo' });
    await page.reload();
    await page.getByRole('button', { name: `Move ${waiting} to…` }).click();
    await page.getByRole('menuitem', { name: 'Ready for Review' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${waiting} to Ready for Review.`);
    expect(await cardsIn(page, 'Ready for Review')).toEqual([old, waiting]);
  });

  test('a card moved to Done shows at the top at once, before the server answers', async ({ page, project }) => {
    const old = await project.task('Finished long ago', { column: 'Done' });
    const id = await project.task('Just finished', { column: 'In Progress' });
    await page.goto(`/p/${project.key}`);
    await slowWrites(page, 1500);
    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await page.getByRole('menuitem', { name: 'Done' }).click();
    await expect.poll(() => cardsIn(page, 'Done'), { timeout: 1000 }).toEqual([id, old]);
    await expect(announcement(page)).toHaveText('');
    await expect(announcement(page)).toHaveText(`Moved ${id} to Done.`);
    expect(await cardsIn(page, 'Done')).toEqual([id, old]);
  });

  test('moving into a blocked column asks for the reason', async ({ page, project }) => {
    const id = await project.task('Wait for legal', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await page.getByRole('menuitem', { name: 'Blocked' }).click();
    const dialog = page.getByRole('dialog', { name: `Why is ${id} blocked?` });
    await expect(dialog.getByLabel('Blocked reason')).toBeFocused();

    // Cancelling leaves the card where it was and returns focus to it.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(await cardsIn(page, 'Todo')).toEqual([id]);
    await expect(cardLink(page, id)).toBeFocused();

    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await page.getByRole('menuitem', { name: 'Blocked' }).click();
    await dialog.getByLabel('Blocked reason').fill('Contract review');
    await dialog.getByRole('button', { name: 'Move task' }).click();
    await expect(announcement(page)).toHaveText(`Moved ${id} to Blocked.`);
    await expect(card(page, id).getByText('Blocked: Contract review')).toBeVisible();
    expect(await cardsIn(page, 'Blocked')).toEqual([id]);
    await expect(cardLink(page, id)).toBeFocused();
  });

  test('adding a task to a blocked column asks for the reason and keeps the title if cancelled', async ({ page, project }) => {
    await page.goto(`/p/${project.key}`);
    const box = page.getByLabel('Add a task to Blocked');
    await box.fill('Needs access');
    await box.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Why is "Needs access" blocked?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(box).toHaveValue('Needs access');
    await expect(box).toBeFocused();
    expect(await cardsIn(page, 'Blocked')).toEqual([]);

    await box.press('Enter');
    await dialog.getByLabel('Blocked reason').fill('Vendor');
    await dialog.getByRole('button', { name: 'Add task' }).click();
    await expect(announcement(page)).toHaveText(`Created ${project.key}-1 in Blocked.`);
    await expect(card(page, `${project.key}-1`).getByText('Blocked: Vendor')).toBeVisible();
    await expect(box).toHaveValue('');
    await expect(box).toBeFocused();
  });

  test('arrow keys walk the board; with Shift they move the focused card', async ({ page, project }) => {
    const a = await project.task('A', { column: 'Todo' });
    const b = await project.task('B', { column: 'Todo' });
    const c = await project.task('C', { column: 'In Progress' });
    await page.goto(`/p/${project.key}`);
    await cardLink(page, a).focus();
    await page.keyboard.press('ArrowDown');
    await expect(cardLink(page, b)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(cardLink(page, c)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(cardLink(page, a)).toBeFocused();

    await page.keyboard.press('Shift+ArrowDown');
    await expect(announcement(page)).toHaveText(`Reordered ${a} in Todo.`);
    expect(await cardsIn(page, 'Todo')).toEqual([b, a]);
    await expect(cardLink(page, a)).toBeFocused();

    await page.keyboard.press('Shift+ArrowRight');
    await expect(announcement(page)).toHaveText(`Moved ${a} to In Progress.`);
    expect(await cardsIn(page, 'In Progress')).toEqual([c, a]);
    await expect(cardLink(page, a)).toBeFocused();
  });

  // On a real connection the server's answer arrives after the card has already moved on screen.
  // Focus has to survive the answer too, not only the move.
  test('focus stays on a moved card when the server is slow to answer', async ({ page, project }) => {
    const a = await project.task('A', { column: 'Todo' });
    const b = await project.task('B', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    await slowWrites(page);
    const settled = async (said: string, id: string) => {
      await expect(announcement(page)).toHaveText(said);
      await page.waitForTimeout(400); // The board's fresh data lands just after the announcement.
      await expect(cardLink(page, id)).toBeFocused();
    };

    await cardLink(page, a).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await settled(`Reordered ${a} in Todo.`, a);
    await page.keyboard.press('Shift+ArrowRight');
    await settled(`Moved ${a} to In Progress.`, a);

    await page.getByRole('button', { name: `Move ${b} to…` }).click();
    await page.getByRole('menuitem', { name: 'In Progress' }).click();
    await settled(`Moved ${b} to In Progress.`, b);
    await page.getByRole('button', { name: `Move ${b} to…` }).click();
    await page.getByRole('menuitem', { name: 'Top of column' }).click();
    await settled(`Reordered ${b} in In Progress.`, b);

    await page.getByRole('button', { name: `Move ${b} to…` }).click();
    await page.getByRole('menuitem', { name: 'Blocked' }).click();
    await page.getByLabel('Blocked reason').fill('Vendor');
    await page.getByRole('button', { name: 'Move task' }).click();
    await settled(`Moved ${b} to Blocked.`, b);
    expect(await cardsIn(page, 'In Progress')).toEqual([a]);
  });

  test('dragging a card with the mouse moves it', async ({ page, project }) => {
    const id = await project.task('Drag me', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    const from = (await card(page, id).boundingBox())!;
    const to = (await column(page, 'Done').boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(from.x + 80, from.y + 30, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + 80, { steps: 15 });
    await page.mouse.up();
    await expect(announcement(page)).toHaveText(`Moved ${id} to Done.`);
    expect(await cardsIn(page, 'Done')).toEqual([id]);
    // A drag is not a click: the task did not open.
    await expect(page).toHaveURL(new RegExp(`/p/${project.key}$`));
  });

  test('a refused move puts the card back and says why', async ({ page, project }) => {
    const id = await project.task('Stale', { column: 'Todo' });
    await page.goto(`/p/${project.key}`);
    // Someone archives the task before this page hears of it.
    await rest('DELETE', `/tasks/${id}`);
    await page.getByRole('button', { name: `Move ${id} to…` }).click();
    await page.getByRole('menuitem', { name: 'Done' }).click();
    await expect(announcement(page)).toContainText(`${id} was not moved.`);
    await expect(announcement(page).getByText('Error:')).toBeVisible();
    expect(await cardsIn(page, 'Done')).toEqual([]);
  });

  test.describe('with read access', () => {
    test.use({ storageState: ACCOUNTS.reader.state });
    test('shows the tasks but nothing to change them with', async ({ page, project }) => {
      const id = await project.task('Look only', { column: 'Todo' });
      await page.goto(`/p/${project.key}`);
      await expect(cardLink(page, id)).toBeVisible();
      await expect(page.getByRole('button', { name: /^Move / })).toHaveCount(0);
      await expect(page.getByLabel(/^Add a task to/)).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Project settings' })).toHaveCount(0);
      await cardLink(page, id).click();
      await expect(page.getByLabel('Title', { exact: true })).toBeDisabled();
      await expect(page.getByLabel('Column')).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Edit description' })).toHaveCount(0);
      await expect(page.getByLabel('Add a comment')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Archive' })).toHaveCount(0);
    });
  });

  test('a project you cannot see says so', async ({ page }) => {
    await page.goto('/p/NOPE');
    await expect(page.getByRole('heading', { level: 1, name: 'Project not found' })).toBeVisible();
    await expect(page).toHaveTitle('Project not found - Toralane');
    await page.getByRole('link', { name: 'Back to projects' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  });
});
