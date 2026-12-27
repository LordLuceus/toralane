import { ACCOUNTS, announcement, expect, makeProject, rest, test } from './world';

test.describe('search', () => {
  test('finds tasks by words, with results as headings that open the task', async ({ page, project }) => {
    const id = await project.task(`Zebra crossing ${project.key}`, {
      column: 'Todo',
      priority: 'high',
      assignee: ACCOUNTS.writer.username,
      due_date: '2026-12-20',
    });
    await project.task(`Giraffe ${project.key}`, { column: 'Todo' });
    await page.goto('/search');
    await page.getByLabel('Words in the title or description').fill(`zebra ${project.key}`);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('main').getByText('1 task, most recently updated first.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3 })).toHaveText([`Zebra crossing ${project.key}`]);
    await expect(
      page.getByRole('main').getByText(`${id} · Todo · High priority · assigned to wes · due Sunday, 20 December 2026`),
    ).toBeVisible();

    await page.getByRole('link', { name: `Zebra crossing ${project.key}` }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${project.key}\\?task=${id}$`));
    await expect(page.getByRole('complementary').getByLabel('Title')).toHaveValue(`Zebra crossing ${project.key}`);
  });

  test('filters combine, and the address keeps them', async ({ page, project }) => {
    const blocked = await project.task('Held up', { column: 'Blocked', blocked_reason: 'Vendor' });
    await project.task('Moving', { column: 'In Progress' });
    await page.goto('/search');
    await page.getByLabel('Project').selectOption({ label: project.name });
    await page.getByLabel('Column category').selectOption('Blocked');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Held up']);
    await expect(page.getByRole('main').getByText(`${blocked} · Blocked · unassigned · blocked: Vendor`)).toBeVisible();

    // A reload, or a shared link, gives the same search.
    await page.reload();
    await expect(page.getByLabel('Column category')).toHaveValue('blocked');
    await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Held up']);
  });

  test('archived tasks appear only when asked for', async ({ page, project }) => {
    const id = await project.task(`Retired ${project.key}`, { column: 'Todo' });
    await rest('DELETE', `/tasks/${id}`);
    await page.goto('/search');
    await page.getByLabel('Words in the title or description').fill(`Retired ${project.key}`);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('main').getByText('No tasks match.')).toBeVisible();
    await page.getByLabel('Include archived tasks').check();
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('main').getByText(`${id} · Todo · unassigned · archived`)).toBeVisible();
  });

  test('results come a page at a time, with links to every page', async ({ page, project }) => {
    // 50 to a page: 120 tasks make three pages, the last with 20.
    const word = `Paged${project.key}`;
    for (let i = 1; i <= 120; i += 20) {
      await Promise.all(Array.from({ length: 20 }, (_, j) => project.task(`${word} ${String(i + j).padStart(3, '0')}`)));
    }
    const links = () => page.getByRole('link', { name: / page$/ }).allTextContents();
    const results = page.getByRole('heading', { name: 'Results' });
    await page.goto('/search');
    await page.getByLabel('Words in the title or description').fill(word);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('main').getByText('Tasks 1 to 50 of 120, most recently updated first. Page 1 of 3.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3 })).toHaveCount(50);
    // Only the ways that lead somewhere are offered.
    expect(await links()).toEqual(['Next page', 'Last page']);

    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(page.getByRole('main').getByText('Tasks 51 to 100 of 120, most recently updated first. Page 2 of 3.')).toBeVisible();
    await expect(page).toHaveURL(/[?&]page=2\b/);
    await expect(results).toBeFocused();
    await expect(announcement(page)).toHaveText('Tasks 51 to 100 of 120, most recently updated first. Page 2 of 3.');
    expect(await links()).toEqual(['First page', 'Previous page', 'Next page', 'Last page']);
    const second = await page.getByRole('heading', { level: 3 }).allTextContents();

    await page.getByRole('link', { name: 'Last page' }).click();
    await expect(page.getByRole('main').getByText('Tasks 101 to 120 of 120, most recently updated first. Page 3 of 3.')).toBeVisible();
    await expect(results).toBeFocused();
    await expect(page.getByRole('heading', { level: 3 })).toHaveCount(20);
    expect(await links()).toEqual(['First page', 'Previous page']);

    await page.getByRole('link', { name: 'Previous page' }).click();
    await expect(page.getByRole('main').getByText('Page 2 of 3.')).toBeVisible();
    await expect(results).toBeFocused();
    expect(await page.getByRole('heading', { level: 3 }).allTextContents()).toEqual(second);

    await page.getByRole('link', { name: 'First page' }).click();
    await expect(page.getByRole('main').getByText('Page 1 of 3.')).toBeVisible();
    await expect(results).toBeFocused();
    await expect(page).not.toHaveURL(/page=/);

    // Straight to a page by its number.
    const goTo = page.getByRole('spinbutton', { name: 'Go to page (1 to 3)' });
    await goTo.fill('3');
    await goTo.press('Enter');
    await expect(page.getByRole('main').getByText('Tasks 101 to 120 of 120, most recently updated first. Page 3 of 3.')).toBeVisible();
    await expect(results).toBeFocused();
    await expect(page).toHaveURL(/[?&]page=3\b/);
    await page.getByRole('spinbutton', { name: 'Go to page (1 to 3)' }).fill('2');
    await page.getByRole('button', { name: 'Go', exact: true }).click();
    await expect(page.getByRole('main').getByText('Page 2 of 3.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`text=${word}`));

    // The page is part of the address; a new search starts again at the first page.
    await page.reload();
    await expect(page.getByRole('main').getByText('Page 2 of 3.')).toBeVisible();
    await page.getByLabel('Words in the title or description').fill(`${word} 00`);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByRole('main').getByText('9 tasks, most recently updated first.')).toBeVisible();
    await expect(page).not.toHaveURL(/page=/);
    // One page needs no page links.
    await expect(page.getByRole('link', { name: / page$/ })).toHaveCount(0);
    await expect(page.getByRole('spinbutton')).toHaveCount(0);
  });

  test('a page past the end says so and leads back', async ({ page, project }) => {
    const word = `Few${project.key}`;
    await project.task(`${word} one`);
    await page.goto(`/search?text=${word}&page=7`);
    await expect(page.getByRole('main').getByText('There is no page 7: 1 task matches, on 1 page.')).toBeVisible();
    await page.getByRole('link', { name: 'First page' }).click();
    await expect(page.getByRole('main').getByText('1 task, most recently updated first.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Results' })).toBeFocused();
  });

  test.describe('as a member', () => {
    test.use({ storageState: ACCOUNTS.reader.state });
    test('only tasks in projects you can see are found', async ({ page, project }) => {
      const hidden = `Hidden ${project.key}`;
      await project.task(`Visible ${project.key}`, { column: 'Todo' });
      const other = await makeProject();
      await rest('DELETE', `/accounts/${ACCOUNTS.reader.username}/grants/${other.key}`);
      await other.task(hidden);
      await page.goto('/search');
      await page.getByLabel('Words in the title or description').fill(project.key);
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(page.getByRole('heading', { level: 3 })).toHaveText([`Visible ${project.key}`]);
      await page.getByLabel('Words in the title or description').fill('Hidden');
      await page.getByRole('button', { name: 'Search' }).click();
      await expect(page.getByRole('main').getByText('No tasks match.')).toBeVisible();
    });
  });
});
