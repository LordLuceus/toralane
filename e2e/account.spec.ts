import { PASSWORD, announcement, expect, makePerson, otherBrowser, signIn, test } from './world';

test.describe('account', () => {
  // Each test signs in as its own throwaway person, so the shared accounts keep their passwords.
  test.use({ storageState: { cookies: [], origins: [] } });
  test('a token is shown once, works on the REST API, and stops working when revoked', async ({ page }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    await page.getByRole('link', { name: `${me.name} (member)` }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    await expect(page.getByText('No tokens yet.')).toBeVisible();

    await page.getByLabel('Token name').fill('Laptop');
    await page.getByLabel('Expires in days').fill('7');
    await page.getByRole('button', { name: 'Create token' }).click();
    await expect(announcement(page)).toHaveText('Token created. Copy it now; it will not be shown again.');
    const token = (await page.getByTestId('new-token').locator('code').innerText()).trim();
    expect(token).toMatch(/^toralane_pat_/);
    const who = await page.request.get('/api/v1/whoami', { headers: { authorization: `Bearer ${token}` } });
    expect(await who.json()).toMatchObject({ username: me.username });

    // After a reload only the first characters are listed.
    await page.reload();
    await expect(page.getByTestId('new-token')).toHaveCount(0);
    await expect(page.getByRole('row', { name: /Laptop/ })).toContainText(`${token.slice(0, 17)}…`);
    // Expiry and last use are written out, not shown as 2027-01-02.
    await expect(
      page
        .getByRole('row', { name: /Laptop/ })
        .getByRole('cell')
        .nth(1),
    ).toHaveText(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);
    await expect(
      page
        .getByRole('row', { name: /Laptop/ })
        .getByRole('cell')
        .nth(2),
    ).toHaveText(/^\d{1,2} [A-Z][a-z]+ \d{4}$/);

    await page.getByRole('button', { name: 'Revoke Laptop' }).click();
    await expect(announcement(page)).toHaveText('Token Laptop revoked.');
    await expect(page.getByText('No tokens yet.')).toBeVisible();
    const after = await page.request.get('/api/v1/whoami', { headers: { authorization: `Bearer ${token}` } });
    expect(after.status()).toBe(401);
  });

  test('you can change your own name, and your email with your password', async ({ page, browser }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    const other = await otherBrowser(browser);
    await signIn(other, me.email);
    const moved = `moved-${me.email}`;

    await page.goto('/account');
    const name = page.getByLabel('Name', { exact: true });
    const email = page.getByLabel('Email', { exact: true });
    const password = page.getByLabel('Password (only needed to change your email)');
    const save = page.getByRole('button', { name: 'Save name and email' });
    await expect(name).toHaveValue(me.name);
    await expect(email).toHaveValue(me.email);

    await save.click();
    await expect(announcement(page)).toHaveText('No changes to save.');

    // The name needs no password, and shows at once in the header.
    await name.fill(`${me.name} II`);
    await save.click();
    await expect(announcement(page)).toHaveText(`Name saved: ${me.name} II.`);
    await expect(page.getByRole('link', { name: `${me.name} II (member)` })).toBeVisible();
    await expect(save).toBeFocused();

    // The email does.
    await email.fill(moved);
    await save.click();
    await expect(announcement(page)).toHaveText('Error: Enter your password to change your email. Nothing was changed.');
    await expect(password).toBeFocused();
    await password.fill('not-my-password');
    await save.click();
    await expect(announcement(page)).toHaveText('Error: The current password is not correct. Nothing was changed.');
    await expect(email).toHaveValue(moved);

    await password.fill(PASSWORD);
    await save.click();
    await expect(announcement(page)).toHaveText(
      `Email saved. You now sign in with ${moved}. Other browsers signed in to this account have been signed out.`,
    );
    await expect(password).toHaveValue('');
    await expect(save).toBeFocused();

    // This browser stays signed in; the other one does not, and gets back in with the new address.
    await page.reload();
    await expect(page.getByLabel('Email', { exact: true })).toHaveValue(moved);
    await other.goto('/');
    await expect(other).toHaveURL(/\/login$/);
    await signIn(other, moved);
    await other.context().close();
  });

  test('changing the password needs the current one and a matching repeat', async ({ page, browser }) => {
    const me = await makePerson();
    await signIn(page, me.email);
    const other = await otherBrowser(browser);
    await signIn(other, me.email);

    await page.goto('/account');
    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByLabel('New password (at least 8 characters)').fill('second-password');
    await page.getByLabel('Repeat new password').fill('second-pasword');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(announcement(page)).toContainText('The new password and its repeat are not the same. Nothing was changed.');
    await expect(page.getByLabel('Repeat new password')).toBeFocused();

    await page.getByLabel('Current password').fill('wrong-password');
    await page.getByLabel('Repeat new password').fill('second-password');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(announcement(page).getByText('Error:')).toBeVisible();

    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByLabel('New password (at least 8 characters)').fill('second-password');
    await page.getByLabel('Repeat new password').fill('second-password');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(announcement(page)).toHaveText('Password changed. Other browsers signed in to this account have been signed out.');

    // This browser stays signed in; the other one does not.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible();
    await other.goto('/');
    await expect(other).toHaveURL(/\/login$/);
    await signIn(other, me.email, 'second-password');
    await other.context().close();
  });
});
