import type { Page } from '@playwright/test';

import {
  ACCOUNTS,
  PASSWORD,
  announcement,
  answer,
  expect,
  otherBrowser,
  rest,
  routeAnnouncement,
  setUpTwoFactor,
  signIn,
  test,
  uniqueKey,
} from './world';

/** The table row of an account, found by its display name. */
const row = (page: Page, name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name }) });
/** A throwaway account, so these tests never change the shared ones. */
async function makePerson(extra: Record<string, unknown> = {}, tag = '') {
  const username = `u${uniqueKey().toLowerCase()}`;
  const name = `Person ${tag} ${username}`.replace('  ', ' ');
  const email = `${username}@example.com`;
  await rest('POST', '/accounts', { username, name, email, password: PASSWORD, ...extra });
  return { username, name, email };
}
/** The page of one account. */
const open = (page: Page, them: { username: string }) => page.goto(`/people/${them.username}`);

test.describe('people', () => {
  test('accounts are a table with a row each, and the name leads to the account', async ({ page }) => {
    await page.goto(`/people?text=${ACCOUNTS.admin.email}`);
    await expect(page).toHaveTitle('People - Toralane');
    await expect(page.getByRole('columnheader')).toHaveText(['Name', 'Username', 'Role', 'Type', 'Status', 'Email']);
    await expect(row(page, 'Ada Admin (you)').getByRole('cell')).toHaveText(['ada', 'admin', 'Person', 'Active', 'ada@example.com']);
    await page.goto(`/people?text=${ACCOUNTS.agent.name}`);
    await expect(row(page, ACCOUNTS.agent.name).getByRole('cell')).toHaveText(['bot', 'member', 'Agent', 'Active', '']);

    await page.getByRole('link', { name: ACCOUNTS.agent.name }).click();
    await expect(page).toHaveURL(/\/people\/bot$/);
    await expect(page).toHaveTitle('Build Bot - People - Toralane');
    await expect(routeAnnouncement(page)).toHaveText('Build Bot - People - Toralane');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Build Bot');
    await expect(page.getByText('@bot · member · agent')).toBeVisible();
    await page.getByRole('link', { name: 'All accounts' }).click();
    await expect(page).toHaveURL(/\/people$/);
  });

  test('your own account page cannot demote or deactivate you', async ({ page }) => {
    await open(page, ACCOUNTS.admin);
    await expect(page.getByText('@ada · admin · ada@example.com · you')).toBeVisible();
    await expect(page.getByLabel('Role')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
    await expect(page.getByText("You can't change your own role or deactivate yourself")).toBeVisible();
  });

  test('an account that does not exist says so', async ({ page }) => {
    await page.goto('/people/nobody-here');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Account not found');
    await expect(page.getByRole('link', { name: 'All accounts' })).toBeVisible();
  });

  test('the table is searched and filtered, and the filters live in the address', async ({ page }) => {
    const tag = `T${uniqueKey()}`;
    const plain = await makePerson({}, tag);
    const manager = await makePerson({ role: 'manager' }, tag);
    const gone = await makePerson({}, tag);
    await rest('PATCH', `/accounts/${gone.username}`, { active: false });
    const agent = `a${uniqueKey().toLowerCase()}`;
    await rest('POST', '/accounts', { username: agent, name: `Agent ${tag}`, is_agent: true });
    const sorted = (...people: { username: string; name: string }[]) =>
      people.sort((a, b) => (a.username < b.username ? -1 : 1)).map((p) => p.name);

    await page.goto('/people');
    await page.getByLabel('Name, username or email').fill(tag.toLowerCase());
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('4 accounts.');
    await expect(page.getByText('4 accounts.', { exact: true }).first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`\\?text=${tag.toLowerCase()}$`));
    await expect(page.getByRole('button', { name: 'Search' })).toBeFocused();
    await expect(page.getByRole('rowheader')).toHaveText(sorted(plain, manager, gone, { username: agent, name: `Agent ${tag}` }));
    await expect(row(page, gone.name).getByRole('cell').nth(3)).toHaveText('Deactivated');

    await page.getByLabel('Role').selectOption('manager');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('1 account.');
    await expect(page.getByRole('rowheader')).toHaveText([manager.name]);

    await page.getByLabel('Role').selectOption('');
    await page.getByLabel('Type').selectOption('Agents');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('1 account.');
    await expect(page.getByRole('rowheader')).toHaveText([`Agent ${tag}`]);

    await page.getByLabel('Type').selectOption('People');
    await page.getByLabel('Status').selectOption('Deactivated');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('1 account.');
    await expect(page.getByRole('rowheader')).toHaveText([gone.name]);
    expect(new URL(page.url()).searchParams.toString()).toBe(`text=${tag.toLowerCase()}&type=people&status=deactivated`);

    // The address is the whole state: a reload shows the same filters and rows.
    await page.reload();
    await expect(page.getByLabel('Name, username or email')).toHaveValue(tag.toLowerCase());
    await expect(page.getByLabel('Type')).toHaveValue('people');
    await expect(page.getByLabel('Status')).toHaveValue('deactivated');
    await expect(page.getByRole('rowheader')).toHaveText([gone.name]);

    await page.getByLabel('Status').selectOption('Active');
    await page.getByLabel('Role').selectOption('admin');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('No accounts match.');
    await expect(page.getByRole('table')).toHaveCount(0);
    await expect(page.getByText('No accounts match.', { exact: true }).first()).toBeVisible();

    // Searching again for the same thing still answers.
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('No accounts match.');
  });

  test('Clear filters appears once filters are on, and takes them all off', async ({ page }) => {
    const them = await makePerson({ role: 'manager' });
    const clear = page.getByRole('button', { name: 'Clear filters' });
    await page.goto('/people');
    await expect(page.getByRole('table')).toBeVisible();
    await expect(clear).toHaveCount(0);
    // Text typed but not searched for is not a filter yet.
    await page.getByLabel('Name, username or email').fill(them.username);
    await expect(clear).toHaveCount(0);
    await page.getByLabel('Role').selectOption('manager');
    await page.getByLabel('Status').selectOption('Active');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('1 account.');
    await expect(clear).toBeVisible();

    await clear.click();
    // Every account again: how many depends on what else exists.
    await expect(announcement(page)).toHaveText(/^(Accounts 1 to 25 of \d+|\d+ accounts)\.$/);
    expect(new URL(page.url()).search).toBe('');
    await expect(page.getByLabel('Name, username or email')).toHaveValue('');
    await expect(page.getByLabel('Role')).toHaveValue('');
    await expect(page.getByLabel('Status')).toHaveValue('');
    await expect(page.getByRole('rowheader', { name: 'Ada Admin (you)' })).toBeVisible();
    // The button is gone, so focus moves to the search box, ready for the next search.
    await expect(clear).toHaveCount(0);
    await expect(page.getByLabel('Name, username or email')).toBeFocused();

    // A page arriving with filters in its address offers it too, and it also leaves a later page.
    await page.goto('/people?type=agents');
    await expect(clear).toBeVisible();
  });

  test('the table shows 25 accounts a page', async ({ page }) => {
    const tag = `P${uniqueKey()}`;
    const usernames: string[] = [];
    for (let i = 0; i < 27; i++) {
      const username = `${tag.toLowerCase()}-${String(i).padStart(2, '0')}`;
      usernames.push(username);
      await rest('POST', '/accounts', { username, name: `Bot ${username}`, is_agent: true });
    }
    await page.goto(`/people?text=${tag}`);
    await expect(page.getByText('Accounts 1 to 25 of 27.')).toBeVisible();
    await expect(page.getByRole('rowheader')).toHaveText(usernames.slice(0, 25).map((u) => `Bot ${u}`));
    await expect(page.getByRole('link', { name: 'Previous page' })).toHaveCount(0);

    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(announcement(page)).toHaveText('Accounts 26 to 27 of 27.');
    await expect(page.getByRole('rowheader')).toHaveText(usernames.slice(25).map((u) => `Bot ${u}`));
    // The link that was followed is gone on the last page: focus goes to the top of the table's section.
    await expect(page.getByRole('heading', { level: 2, name: 'Accounts' })).toBeFocused();
    await expect(page.getByRole('link', { name: 'Next page' })).toHaveCount(0);

    await page.getByRole('link', { name: 'Previous page' }).click();
    await expect(announcement(page)).toHaveText('Accounts 1 to 25 of 27.');
    await expect(page.getByRole('heading', { level: 2, name: 'Accounts' })).toBeFocused();
    await expect(page.getByRole('rowheader')).toHaveCount(25);

    // A new search starts from the first page.
    await page.getByRole('link', { name: 'Next page' }).click();
    await expect(page.getByRole('rowheader')).toHaveCount(2);
    await page.getByLabel('Type').selectOption('Agents');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(announcement(page)).toHaveText('Accounts 1 to 25 of 27.');
    expect(new URL(page.url()).searchParams.has('cursor')).toBe(false);
  });

  test('a new person can sign in with the password given', async ({ page, browser }) => {
    const username = `u${uniqueKey().toLowerCase()}`;
    await page.goto('/people');
    // New account is a button at the top of the page; the form is in a dialog.
    const newAccount = page.getByRole('button', { name: 'New account' });
    expect((await newAccount.boundingBox())!.y).toBeLessThan((await page.getByRole('table').boundingBox())!.y);
    await newAccount.click();
    const form = page.getByRole('dialog', { name: 'New account' });
    await expect(form.getByLabel('Username')).toBeFocused();
    await form.getByLabel('Username').fill(username);
    await form.getByLabel('Display name').fill(`New ${username}`);
    await form.getByLabel('Email (optional)').fill(`${username}@example.com`);
    await form.getByLabel('Initial password (optional)').fill(PASSWORD);
    await form.getByRole('button', { name: 'Create account' }).click();
    await expect(form).toBeHidden();
    await expect(announcement(page)).toHaveText(`Account New ${username} created.`);
    await expect(newAccount).toBeFocused();
    // The new account may be on another page of the table: search for it.
    await page.getByLabel('Name, username or email').fill(username);
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(row(page, `New ${username}`).getByRole('cell')).toHaveText([
      username,
      'member',
      'Person',
      'Active',
      `${username}@example.com`,
    ]);

    const their = await otherBrowser(browser);
    await signIn(their, `${username}@example.com`);
    await expect(their.getByText('You have no project access yet. Ask an admin for a grant.')).toBeVisible();
    await their.context().close();
  });

  test('an agent account needs no email or password', async ({ page }) => {
    const username = `a${uniqueKey().toLowerCase()}`;
    await page.goto('/people');
    await page.getByRole('button', { name: 'New account' }).click();
    const form = page.getByRole('dialog', { name: 'New account' });
    await expect(form.getByLabel('Username')).toBeFocused();
    await form.getByLabel('Username').fill(username);
    await form.getByLabel('Display name').fill(`Agent ${username}`);
    await form.getByLabel('This account is an agent').check();
    await form.getByRole('button', { name: 'Create account' }).click();
    await expect(announcement(page)).toHaveText(`Account Agent ${username} created.`);
    await open(page, { username });
    await expect(page.getByText(`@${username} · member · agent`)).toBeVisible();
    // Nobody signs in as an agent, so there is no password to set.
    await expect(page.getByRole('heading', { name: 'Password' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Name and email', 'Project access', 'Tokens']);
  });

  test('a duplicate username is refused with the reason', async ({ page }) => {
    await page.goto('/people');
    await page.getByRole('button', { name: 'New account' }).click();
    const form = page.getByRole('dialog', { name: 'New account' });
    await expect(form.getByLabel('Username')).toBeFocused();
    await form.getByLabel('Username').fill(ACCOUNTS.writer.username);
    await form.getByLabel('Display name').fill('Second Wes');
    await form.getByRole('button', { name: 'Create account' }).click();
    // The dialog stays open with the reason and what was typed.
    await expect(form.getByRole('alert')).toHaveText('An account with that username or email already exists. Pick another.');
    await expect(form.getByLabel('Display name')).toHaveValue('Second Wes');
  });

  test('project access is granted and removed, and decides what they see', async ({ page, project, browser }) => {
    const them = await makePerson();
    await open(page, them);
    const row = page.getByRole('main');
    await row.getByLabel(`${project.name} (${project.key})`).selectOption('write');
    await row.getByRole('button', { name: 'Save access' }).click();
    await expect(announcement(page)).toHaveText(`${them.name}: write access to ${project.name}.`);
    await expect(row.getByRole('button', { name: 'Save access' })).toBeFocused();

    const their = await otherBrowser(browser);
    await signIn(their, them.email);
    await expect(their.getByText('Your access: write')).toBeVisible();

    await row.getByLabel(`${project.name} (${project.key})`).selectOption('none');
    await row.getByRole('button', { name: 'Save access' }).click();
    await expect(announcement(page)).toHaveText(`${them.name}: no access to ${project.name}.`);
    await their.goto(`/p/${project.key}`);
    await expect(their.getByRole('heading', { level: 1, name: 'Project not found' })).toBeVisible();
    await their.context().close();

    await row.getByRole('button', { name: 'Save access' }).click();
    await expect(announcement(page)).toHaveText('No changes to save.');
  });

  test('a role change shows at once and gives the new powers', async ({ page, browser }) => {
    const them = await makePerson();
    await open(page, them);
    const row = page.getByRole('main');
    await row.getByLabel('Role').selectOption('admin');
    await row.getByRole('button', { name: 'Save role' }).click();
    await expect(announcement(page)).toHaveText(`${them.name} is now an admin.`);
    await expect(row.getByText(`@${them.username} · admin`)).toBeVisible();
    await expect(row.getByLabel('Role')).toHaveValue('admin');

    // A new admin sets up two-factor authentication first (two-factor.spec.ts), then has the powers.
    const their = await otherBrowser(browser);
    await their.goto('/login');
    await their.getByLabel('Email').fill(them.email);
    await their.getByLabel('Password').fill(PASSWORD);
    await their.getByRole('button', { name: 'Sign in' }).click();
    await setUpTwoFactor(their, 'Continue');
    await expect(their.getByRole('navigation').getByRole('link', { name: 'People' })).toBeVisible();
    await their.context().close();
  });

  test('a deactivated person cannot sign in until reactivated', async ({ page, browser }) => {
    const them = await makePerson();
    await open(page, them);
    const row = page.getByRole('main');
    await row.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByRole('dialog', { name: `Deactivate ${them.name}?` })).toContainText(
      'They can no longer sign in and their tokens stop working.',
    );
    await answer(page, `Deactivate ${them.name}?`, 'Deactivate');
    await expect(announcement(page)).toHaveText(`${them.name} deactivated.`);
    await expect(row.getByText('· deactivated')).toBeVisible();
    await expect(row.getByRole('button', { name: 'Reactivate' })).toBeFocused();

    const their = await otherBrowser(browser);
    await their.goto('/login');
    await their.getByLabel('Email').fill(them.email);
    await their.getByLabel('Password').fill(PASSWORD);
    // The app heads for the project list and is sent straight back to the sign-in form.
    const bounced = their.waitForResponse((r) => new URL(r.url()).pathname === '/');
    await their.getByRole('button', { name: 'Sign in' }).click();
    await bounced;
    await expect(their).toHaveURL(/\/login$/);
    await expect(their.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();

    await row.getByRole('button', { name: 'Reactivate' }).click();
    await expect(announcement(page)).toHaveText(`${them.name} reactivated.`);
    await their.goto('/');
    await expect(their.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
    await their.context().close();
  });

  test("an admin can set someone's password, which signs them out", async ({ page, browser }) => {
    const them = await makePerson();
    const their = await otherBrowser(browser);
    await signIn(their, them.email);

    await open(page, them);
    const row = page.getByRole('main');
    await row.getByLabel(/password/i).fill('a-brand-new-password');
    await row.getByRole('button', { name: 'Set password' }).click();
    await expect(announcement(page)).toHaveText(
      `Password set for ${them.name}. They have been signed out and must sign in with the new password.`,
    );

    await their.goto('/');
    await expect(their).toHaveURL(/\/login$/);
    await signIn(their, them.email, 'a-brand-new-password');
    await their.context().close();
  });

  test("an admin can correct someone's name and email, which signs them out", async ({ page, browser }) => {
    const them = await makePerson();
    const their = await otherBrowser(browser);
    await signIn(their, them.email);
    const fixed = `fixed-${them.email}`;

    await open(page, them);
    const main = page.getByRole('main');
    await expect(main.getByLabel('Name', { exact: true })).toHaveValue(them.name);
    await expect(main.getByLabel('Email', { exact: true })).toHaveValue(them.email);

    // Nothing changed, nothing saved.
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText('No changes to save.');

    // The name alone signs nobody out.
    await main.getByLabel('Name', { exact: true }).fill(`${them.name} Jr`);
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText(`Name saved: ${them.name} Jr.`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${them.name} Jr`);
    await expect(page).toHaveTitle(`${them.name} Jr - People - Toralane`);
    await expect(main.getByRole('button', { name: 'Save name and email' })).toBeFocused();
    await their.goto('/');
    await expect(their.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();

    // An address someone else has is refused.
    await main.getByLabel('Email', { exact: true }).fill(ACCOUNTS.writer.email.toUpperCase());
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText('Error: Another account already has that email. Pick another.');
    await expect(main.getByLabel('Email', { exact: true })).toHaveValue(ACCOUNTS.writer.email.toUpperCase());

    await main.getByLabel('Email', { exact: true }).fill(fixed);
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText(`Email saved. ${them.name} Jr has been signed out and now signs in with ${fixed}.`);
    await expect(main.getByText(`· ${fixed}`)).toBeVisible();
    await expect(main.getByRole('button', { name: 'Save name and email' })).toBeFocused();

    // Signed out, and the password still works with the new address.
    await their.goto('/');
    await expect(their).toHaveURL(/\/login$/);
    await signIn(their, fixed);
    await expect(their.getByRole('link', { name: `${them.name} Jr (member)` })).toBeVisible();
    await their.context().close();
  });

  test('an account that does not sign in can be given an email and lose it again', async ({ page }) => {
    const username = `a${uniqueKey().toLowerCase()}`;
    await rest('POST', '/accounts', { username, name: `Agent ${username}`, is_agent: true });
    await open(page, { username });
    const main = page.getByRole('main');
    await expect(main.getByLabel('Email', { exact: true })).toHaveValue('');
    await main.getByLabel('Email', { exact: true }).fill(`${username}@example.com`);
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText(`Email saved for Agent ${username}.`);
    await main.getByLabel('Email', { exact: true }).fill('');
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toHaveText(`Email removed from Agent ${username}.`);
    await page.reload();
    await expect(main.getByLabel('Email', { exact: true })).toHaveValue('');
  });

  test('the email of someone who signs in cannot be emptied', async ({ page }) => {
    const them = await makePerson();
    await open(page, them);
    const main = page.getByRole('main');
    await main.getByLabel('Email', { exact: true }).fill('');
    await main.getByRole('button', { name: 'Save name and email' }).click();
    await expect(announcement(page)).toContainText('this account signs in with its email, so it cannot be removed');
  });

  test("an admin can create and revoke another account's tokens", async ({ page }) => {
    await open(page, ACCOUNTS.agent);
    const row = page.getByRole('main');
    const name = `CI ${uniqueKey()}`;
    await row.getByLabel('Token name').fill(name);
    await row.getByRole('button', { name: 'Create token' }).click();
    const token = (await row.getByTestId('new-token').locator('code').innerText()).trim();
    const who = await page.request.get('/api/v1/whoami', { headers: { authorization: `Bearer ${token}` } });
    expect(await who.json()).toMatchObject({ username: ACCOUNTS.agent.username });

    await row.getByRole('button', { name: `Revoke ${name}` }).click();
    await expect(announcement(page)).toHaveText(`Token ${name} revoked.`);
    await expect(row.getByRole('rowheader', { name })).toHaveCount(0);
    const after = await page.request.get('/api/v1/whoami', { headers: { authorization: `Bearer ${token}` } });
    expect(after.status()).toBe(401);
  });
});
