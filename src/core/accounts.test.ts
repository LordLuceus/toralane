import { beforeEach, describe, expect, it } from 'vitest';

import { hashToken } from './operations/accounts';
import { expectError, fakeCredentials, makeWorld, type World } from '../../test/harness';

let w: World;
beforeEach(async () => {
  w = await makeWorld();
});

describe('accounts and roles', () => {
  it("lists each account's project grants, so every surface can show who can reach what", async () => {
    const { accounts } = await w.run(w.admin, 'manage_access', { action: 'list_accounts' });
    const grants = Object.fromEntries(accounts.map((a: any) => [a.username, a.grants]));
    expect(grants.wes).toEqual([{ project: 'WEB', level: 'write' }]);
    expect(grants.rita).toEqual([{ project: 'WEB', level: 'read' }]);
    expect(grants.otto).toEqual([]);
    // Admins and managers reach every project by role, not by grant.
    expect(grants.ada).toEqual([]);
  });

  describe('listing accounts', () => {
    const list = (input: Record<string, unknown> = {}) => w.run(w.admin, 'manage_access', { action: 'list_accounts', ...input });
    const names = (r: { accounts: { username: string }[] }) => r.accounts.map((a) => a.username);

    it('returns a page at a time, in username order, with the total and cursors both ways', async () => {
      const first = await list({ limit: 2 });
      expect(names(first)).toEqual(['ada', 'maya']);
      expect(first).toMatchObject({ total: 5, offset: 0, previous_cursor: null });
      const second = await list({ limit: 2, cursor: first.next_cursor });
      expect(names(second)).toEqual(['otto', 'rita']);
      expect(second).toMatchObject({ total: 5, offset: 2 });
      const third = await list({ limit: 2, cursor: second.next_cursor });
      expect(names(third)).toEqual(['wes']);
      expect(third).toMatchObject({ total: 5, offset: 4, next_cursor: null });
      // And back again.
      expect(names(await list({ limit: 2, cursor: third.previous_cursor }))).toEqual(['otto', 'rita']);
      expect(names(await list({ limit: 2, cursor: second.previous_cursor }))).toEqual(['ada', 'maya']);
    });

    it('defaults to 25 accounts a page', async () => {
      for (let i = 0; i < 30; i++) {
        await w.run(w.admin, 'manage_access', {
          action: 'create_account',
          username: `bot-${String(i).padStart(2, '0')}`,
          name: `Bot ${i}`,
          is_agent: true,
        });
      }
      const page = await list();
      expect(page.accounts).toHaveLength(25);
      expect(page.total).toBe(35);
      expect(page.next_cursor).toEqual(expect.any(String));
    });

    it('finds text in the username, name or email, whatever its case', async () => {
      await w.run(w.admin, 'manage_access', { action: 'create_account', username: 'zed', name: 'Zed Zebra', email: 'Stripes@Example.com' });
      expect(names(await list({ text: 'ZEB' }))).toEqual(['zed']);
      expect(names(await list({ text: 'stripes@' }))).toEqual(['zed']);
      expect(names(await list({ text: 'we' }))).toEqual(['wes']);
      expect(await list({ text: 'nobody' })).toMatchObject({ accounts: [], total: 0, next_cursor: null });
      // The wildcard characters of SQL are plain text here.
      expect(names(await list({ text: '%' }))).toEqual([]);
      expect(names(await list({ text: '_' }))).toEqual([]);
    });

    it('filters by role, by people or agents, and by active or deactivated, in any combination', async () => {
      await w.run(w.admin, 'manage_access', { action: 'create_account', username: 'bot', name: 'Bot', is_agent: true });
      await w.run(w.admin, 'manage_access', { action: 'deactivate_account', username: 'otto' });
      expect(names(await list({ role: 'manager' }))).toEqual(['maya']);
      expect(names(await list({ is_agent: true }))).toEqual(['bot']);
      expect(names(await list({ is_agent: false }))).toEqual(['ada', 'maya', 'otto', 'rita', 'wes']);
      expect(names(await list({ active: false }))).toEqual(['otto']);
      expect(names(await list({ active: true, role: 'member', is_agent: false }))).toEqual(['rita', 'wes']);
      expect(await list({ active: true, role: 'member', limit: 1 })).toMatchObject({ total: 3 });
    });

    it('rejects a cursor it did not issue', async () => {
      await expectError(list({ cursor: 'bogus' }), 'validation_failed', /cursor/);
    });
  });

  it('returns one account with its grants', async () => {
    const { account } = await w.run(w.admin, 'manage_access', { action: 'get_account', username: 'wes' });
    expect(account).toEqual({
      username: 'wes',
      name: 'wes',
      email: null,
      role: 'member',
      is_agent: false,
      active: true,
      grants: [{ project: 'WEB', level: 'write' }],
      two_factor: false,
    });
    await expectError(w.run(w.admin, 'manage_access', { action: 'get_account', username: 'nobody' }), 'not_found');
    await expectError(w.run(w.manager, 'manage_access', { action: 'get_account', username: 'wes' }), 'permission_denied');
  });

  it('bootstrapAdmin only works on an empty instance', async () => {
    await expect(w.toralane.bootstrapAdmin({ username: 'eve', name: 'Eve' })).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });

  it('creates agent accounts with the is_agent flag', async () => {
    const { account } = await w.run(w.admin, 'manage_access', {
      action: 'create_account',
      username: 'triage-bot',
      name: 'Triage bot',
      is_agent: true,
    });
    expect(account).toMatchObject({ username: 'triage-bot', role: 'member', is_agent: true, active: true });
  });

  it('rejects duplicate usernames and bad usernames', async () => {
    await expectError(w.run(w.admin, 'manage_access', { action: 'create_account', username: 'WES', name: 'dup' }), 'conflict');
    await expectError(w.run(w.admin, 'manage_access', { action: 'create_account', username: 'has space', name: 'x' }), 'validation_failed');
  });

  it('no account can change its own role', async () => {
    await expectError(
      w.run(w.admin, 'manage_access', { action: 'set_role', username: 'ada', role: 'member' }),
      'permission_denied',
      /own role/,
    );
  });

  it('an instance always keeps at least one active admin', async () => {
    await w.run(w.admin, 'manage_access', { action: 'set_role', username: 'maya', role: 'admin' });
    // maya (now admin) demotes ada: fine, maya remains.
    await w.run(w.manager, 'manage_access', { action: 'set_role', username: 'ada', role: 'member' });
    // maya is the last admin and cannot be deactivated by herself or demoted.
    await expectError(
      w.run(w.manager, 'manage_access', { action: 'deactivate_account', username: 'maya' }),
      'validation_failed',
      /at least one admin/,
    );
  });

  it('deactivated accounts cannot act', async () => {
    await w.run(w.admin, 'manage_access', { action: 'deactivate_account', username: 'wes' });
    await expectError(w.run(w.writer, 'whoami'), 'permission_denied', /deactivated/);
  });

  it('grants only apply to members and need an existing project', async () => {
    await expectError(
      w.run(w.admin, 'manage_access', { action: 'set_grant', username: 'wes', project: 'NOPE', level: 'read' }),
      'not_found',
    );
    await expectError(
      w.run(w.admin, 'manage_access', { action: 'set_grant', username: 'maya', project: 'WEB', level: 'read' }),
      'validation_failed',
      /manager/,
    );
  });

  it('get_project lists who holds access', async () => {
    const p = await w.run(w.reader, 'get_project', { project: 'WEB' });
    expect(p.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ username: 'wes', access: 'write' }),
        expect.objectContaining({ username: 'rita', access: 'read' }),
        expect.objectContaining({ username: 'maya', access: 'manage' }),
      ]),
    );
    expect(p.members.find((m: any) => m.username === 'otto')).toBeUndefined();
  });
});

describe('passwords', () => {
  const pw = 'first-password';
  const person = async () => {
    await w.run(w.admin, 'manage_access', {
      action: 'create_account',
      username: 'pia',
      name: 'Pia',
      email: 'pia@example.com',
      password: pw,
    });
    return w.toralane.callerFor('pia', { kind: 'web', name: 'web UI', session: 'this-browser' });
  };
  const auth = 'auth-pia@example.com';

  it('a person changes their own password with the current one, and other sessions are signed out', async () => {
    const pia = await person();
    expect(await w.run(pia, 'change_password', { current_password: pw, new_password: 'second-password' })).toEqual({ changed: true });
    expect(fakeCredentials.passwords.get(auth)).toBe('second-password');
    expect(fakeCredentials.signOuts).toEqual([{ user: auth, keepSession: 'this-browser' }]);
  });

  it('refuses a wrong current password, a short new one, and one that is the same', async () => {
    const pia = await person();
    await expectError(
      w.run(pia, 'change_password', { current_password: 'nope-nope', new_password: 'second-password' }),
      'permission_denied',
      /current password is not correct/,
    );
    await expectError(w.run(pia, 'change_password', { current_password: pw, new_password: 'short' }), 'validation_failed');
    await expectError(w.run(pia, 'change_password', { current_password: pw, new_password: pw }), 'validation_failed', /different/);
    expect(fakeCredentials.passwords.get(auth)).toBe(pw);
    expect(fakeCredentials.signOuts).toEqual([]);
  });

  it('an account without a password cannot change one', async () => {
    await expectError(
      w.run(w.writer, 'change_password', { current_password: 'whatever-1', new_password: 'second-password' }),
      'validation_failed',
      /no password.*admin/,
    );
  });

  it("an admin sets another person's password, signing them out everywhere", async () => {
    await person();
    const res = await w.run(w.admin, 'manage_access', { action: 'set_password', username: 'pia', password: 'set-by-admin' });
    expect(res.account).toMatchObject({ username: 'pia' });
    expect(JSON.stringify(res)).not.toContain('set-by-admin');
    expect(fakeCredentials.passwords.get(auth)).toBe('set-by-admin');
    expect(fakeCredentials.signOuts).toEqual([{ user: auth, keepSession: undefined }]);
  });

  it('setting a password on an account that has an email but no sign-in creates one', async () => {
    await w.run(w.admin, 'manage_access', { action: 'create_account', username: 'ed', name: 'Ed', email: 'ed@example.com' });
    await w.run(w.admin, 'manage_access', { action: 'set_password', username: 'ed', password: 'now-can-sign-in' });
    expect(fakeCredentials.passwords.get('auth-ed@example.com')).toBe('now-can-sign-in');
    expect((await w.toralane.callerForAuthUser('auth-ed@example.com', { kind: 'web', name: 'web UI' }))?.account.username).toBe('ed');
  });

  it('needs an email on the account, an existing account, a long enough password, and the admin role', async () => {
    const set = (who: typeof w.admin, username: string, password = 'long-enough-1') =>
      w.run(who, 'manage_access', { action: 'set_password', username, password });
    await expectError(set(w.admin, 'wes'), 'validation_failed', /no email/);
    await expectError(set(w.admin, 'nobody'), 'not_found');
    await person();
    await expectError(set(w.admin, 'pia', 'short'), 'validation_failed');
    await expectError(set(w.manager, 'pia'), 'permission_denied', /admin role/);
    expect(fakeCredentials.passwords.get(auth)).toBe(pw);
  });
});

describe('changing an email or display name', () => {
  const pw = 'first-password';
  const auth = 'auth-pia@example.com';
  const person = async () => {
    await w.run(w.admin, 'manage_access', {
      action: 'create_account',
      username: 'pia',
      name: 'Pia',
      email: 'pia@example.com',
      password: pw,
    });
    return w.toralane.callerFor('pia', { kind: 'web', name: 'web UI', session: 'this-browser' });
  };
  const update = (who: World['admin'], input: Record<string, unknown>) =>
    w.run(who, 'manage_access', { action: 'update_account', ...input });
  const stored = async (username: string) =>
    w.db.selectFrom('account').select(['name', 'email', 'auth_user_id']).where('username', '=', username).executeTakeFirstOrThrow();

  it("an admin corrects a person's email: both records change, the password stays, and the person is signed out", async () => {
    await person();
    const res = await update(w.admin, { username: 'pia', email: 'Pia.New@Example.com' });
    expect(res.account).toMatchObject({ username: 'pia', name: 'Pia', email: 'Pia.New@Example.com' });
    expect(res.signed_out).toBe(true);
    expect(await stored('pia')).toEqual({ name: 'Pia', email: 'Pia.New@Example.com', auth_user_id: auth });
    // The sign-in record is in lower case, as the sign-in form compares it.
    expect(fakeCredentials.users.get(auth)).toEqual({ email: 'pia.new@example.com', name: 'Pia' });
    expect(fakeCredentials.passwords.get(auth)).toBe(pw);
    expect(fakeCredentials.signOuts).toEqual([{ user: auth, keepSession: undefined }]);
  });

  it('an admin changes a display name, here and on the sign-in, without signing anyone out', async () => {
    await person();
    const res = await update(w.admin, { username: 'pia', name: '  Pia Petersen ' });
    expect(res.account).toMatchObject({ name: 'Pia Petersen', email: 'pia@example.com' });
    expect(res.signed_out).toBe(false);
    expect(fakeCredentials.users.get(auth)).toEqual({ email: 'pia@example.com', name: 'Pia Petersen' });
    expect(fakeCredentials.signOuts).toEqual([]);
    // Accounts that only use tokens have a name too.
    expect((await update(w.admin, { username: 'wes', name: 'Wesley' })).account.name).toBe('Wesley');
  });

  it('saving the same email, or only its capitals, signs nobody out', async () => {
    await person();
    await update(w.admin, { username: 'pia', email: 'pia@example.com' });
    await update(w.admin, { username: 'pia', email: 'PIA@example.com' });
    expect((await stored('pia')).email).toBe('PIA@example.com');
    expect(fakeCredentials.signOuts).toEqual([]);
  });

  it('an account with no sign-in yet only has its own record changed; a password set later uses the new address', async () => {
    await w.run(w.admin, 'manage_access', { action: 'create_account', username: 'ed', name: 'Ed', email: 'ed@exmaple.com' });
    await update(w.admin, { username: 'ed', email: 'ed@example.com' });
    expect(await stored('ed')).toEqual({ name: 'Ed', email: 'ed@example.com', auth_user_id: null });
    expect(fakeCredentials.signOuts).toEqual([]);
    await w.run(w.admin, 'manage_access', { action: 'set_password', username: 'ed', password: 'now-can-sign-in' });
    expect(fakeCredentials.users.get('auth-ed@example.com')?.email).toBe('ed@example.com');
  });

  it('an account without an email can be given one, and one that cannot sign in can have it cleared', async () => {
    expect((await update(w.admin, { username: 'wes', email: 'wes@example.com' })).account.email).toBe('wes@example.com');
    expect((await update(w.admin, { username: 'wes', email: null })).account.email).toBeNull();
  });

  it('refuses to clear the email of an account that signs in with it', async () => {
    await person();
    await expectError(update(w.admin, { username: 'pia', email: null }), 'validation_failed', /signs in with/);
    expect((await stored('pia')).email).toBe('pia@example.com');
  });

  it('refuses an email another account uses, whatever its capitals, in either record', async () => {
    await person();
    await update(w.admin, { username: 'wes', email: 'wes@example.com' });
    await expectError(update(w.admin, { username: 'pia', email: 'WES@example.com' }), 'conflict', /already/);
    // A sign-in that Toralane's own table does not show under that address.
    fakeCredentials.users.set('auth-stray', { email: 'stray@example.com', name: 'Stray' });
    await expectError(update(w.admin, { username: 'pia', email: 'Stray@example.com' }), 'conflict', /already/);
    expect((await stored('pia')).email).toBe('pia@example.com');
    expect(fakeCredentials.users.get(auth)?.email).toBe('pia@example.com');
    expect(fakeCredentials.signOuts).toEqual([]);
    // Creating an account checks the same way.
    await expectError(
      w.run(w.admin, 'manage_access', { action: 'create_account', username: 'pia2', name: 'Pia 2', email: 'PIA@example.com' }),
      'conflict',
    );
  });

  it('needs something to change, a valid email, an existing account and the admin role', async () => {
    await person();
    await expectError(update(w.admin, { username: 'pia' }), 'validation_failed', /name or email/);
    await expectError(update(w.admin, { username: 'pia', email: 'not an email' }), 'validation_failed');
    await expectError(update(w.admin, { username: 'pia', name: '   ' }), 'validation_failed');
    await expectError(update(w.admin, { username: 'nobody', name: 'X' }), 'not_found');
    await expectError(update(w.manager, { username: 'pia', name: 'X' }), 'permission_denied', /admin role/);
  });

  describe('for yourself', () => {
    it('your name changes without a password', async () => {
      const pia = await person();
      const res = await w.run(pia, 'update_profile', { name: 'Pia P.' });
      expect(res.account).toMatchObject({ username: 'pia', name: 'Pia P.', email: 'pia@example.com' });
      expect(fakeCredentials.users.get(auth)?.name).toBe('Pia P.');
      expect((await w.run(w.writer, 'update_profile', { name: 'Wesley' })).account.name).toBe('Wesley');
      expect(fakeCredentials.signOuts).toEqual([]);
    });

    it('your email changes with your current password; other browsers are signed out, this one is not', async () => {
      const pia = await person();
      const res = await w.run(pia, 'update_profile', { email: 'pia@new.example', current_password: pw });
      expect(res.account.email).toBe('pia@new.example');
      expect(res.signed_out).toBe(true);
      expect(fakeCredentials.users.get(auth)?.email).toBe('pia@new.example');
      expect(fakeCredentials.signOuts).toEqual([{ user: auth, keepSession: 'this-browser' }]);
      expect(JSON.stringify(res)).not.toContain(pw);
    });

    it('refuses an email change without the right current password, an empty email, and a taken one', async () => {
      const pia = await person();
      await expectError(w.run(pia, 'update_profile', { email: 'pia@new.example' }), 'validation_failed', /current_password/);
      await expectError(
        w.run(pia, 'update_profile', { email: 'pia@new.example', current_password: 'wrong-wrong' }),
        'permission_denied',
        /current password is not correct/,
      );
      await expectError(w.run(pia, 'update_profile', { email: '', current_password: pw }), 'validation_failed');
      await update(w.admin, { username: 'wes', email: 'wes@example.com' });
      await expectError(w.run(pia, 'update_profile', { email: 'wes@example.com', current_password: pw }), 'conflict');
      await expectError(w.run(pia, 'update_profile', {}), 'validation_failed', /name or email/);
      expect((await stored('pia')).email).toBe('pia@example.com');
      expect(fakeCredentials.signOuts).toEqual([]);
    });

    it('an account that works through tokens asks an admin for an email', async () => {
      await expectError(
        w.run(w.writer, 'update_profile', { email: 'wes@example.com', current_password: 'whatever-1' }),
        'validation_failed',
        /admin/,
      );
    });

    it('whoami shows your email', async () => {
      const pia = await person();
      expect(await w.run(pia, 'whoami')).toMatchObject({ username: 'pia', email: 'pia@example.com' });
      expect((await w.run(w.writer, 'whoami')).email).toBeNull();
    });
  });
});

describe('personal access tokens', () => {
  it('a token is shown once, stored hashed, and resolves to its account', async () => {
    const created = await w.run(w.writer, 'create_token', { name: 'Claude Code' });
    expect(created.token).toMatch(/^toralane_pat_/);
    const rows = await w.db.selectFrom('access_token').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toContain(created.token.slice(10));
    const caller = await w.toralane.resolveToken(created.token);
    expect(caller).toMatchObject({
      account: { username: 'wes', role: 'member' },
      client: { kind: 'token', name: 'Claude Code' },
    });
    const listed = await w.run(w.writer, 'list_tokens');
    expect(listed.tokens[0]).not.toHaveProperty('token');
    expect(listed.tokens[0]).toMatchObject({ name: 'Claude Code' });
  });

  it('still accepts tokens issued under the old lanes_pat_ prefix', async () => {
    const created = await w.run(w.writer, 'create_token', { name: 'old' });
    const old = 'lanes_pat_' + created.token.slice('toralane_pat_'.length);
    await w.db
      .updateTable('access_token')
      .set({ token_hash: hashToken(old) })
      .where('id', '=', created.id)
      .execute();
    expect(await w.toralane.resolveToken(old)).toMatchObject({ account: { username: 'wes' } });
  });

  it('defaults to a 90-day expiry', async () => {
    const created = await w.run(w.writer, 'create_token', { name: 't' });
    const days = (new Date(created.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);
  });

  it('unknown, revoked and expired tokens do not resolve', async () => {
    expect(await w.toralane.resolveToken('toralane_pat_nope')).toBeNull();
    const a = await w.run(w.writer, 'create_token', { name: 'a' });
    await w.run(w.writer, 'revoke_token', { id: a.id });
    expect(await w.toralane.resolveToken(a.token)).toBeNull();
    const b = await w.run(w.writer, 'create_token', { name: 'b' });
    await w.db
      .updateTable('access_token')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('id', '=', b.id)
      .execute();
    expect(await w.toralane.resolveToken(b.token)).toBeNull();
  });

  it('tokens of deactivated accounts do not resolve', async () => {
    const t = await w.run(w.writer, 'create_token', { name: 'a' });
    await w.run(w.admin, 'manage_access', { action: 'deactivate_account', username: 'wes' });
    expect(await w.toralane.resolveToken(t.token)).toBeNull();
  });

  it("only the owner or an admin can revoke or list an account's tokens", async () => {
    const t = await w.run(w.writer, 'create_token', { name: 'a' });
    await expectError(w.run(w.manager, 'revoke_token', { id: t.id }), 'not_found');
    await expectError(w.run(w.manager, 'list_tokens', { username: 'wes' }), 'permission_denied');
    expect((await w.run(w.admin, 'list_tokens', { username: 'wes' })).tokens).toHaveLength(1);
    await w.run(w.admin, 'revoke_token', { id: t.id });
  });

  it('warns when a token is created for a privileged role', async () => {
    const t = await w.run(w.manager, 'create_token', { name: 'a' });
    expect(t.warnings.join(' ')).toMatch(/manager/);
    expect((await w.run(w.writer, 'create_token', { name: 'a' })).warnings).toEqual([]);
  });
});
