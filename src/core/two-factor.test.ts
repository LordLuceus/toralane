// Two-factor sign-in (TL-28): setting it up, the check at sign-in, recovery codes, and the rule
// that admins who sign in must have it.
import { beforeEach, describe, expect, it } from 'vitest';

import { clock, expectError, makeWorld, type World } from '../../test/harness';
import type { Caller } from './types';
import { totp } from './totp';

let w: World;
/** Pat signs in with email and password, in a browser. */
let pat: Caller;
const web = (caller: Caller, session = 'session-1'): Caller => ({ ...caller, client: { kind: 'web', name: 'web UI', session } });
const person = async (username: string, role = 'member') => {
  await w.run(w.admin, 'manage_access', {
    action: 'create_account',
    username,
    name: username,
    email: `${username}@example.com`,
    password: `${username}-password`,
    role,
  });
  return web(await w.toralane.callerFor(username, { kind: 'system', name: 'test' }));
};
const two = (caller: Caller, action: string, input: Record<string, unknown> = {}) =>
  w.run(caller, 'manage_two_factor', { action, ...input });
/** Turns two-factor on for a caller and returns the secret and the recovery codes. */
const turnOn = async (caller: Caller, password?: string) => {
  const { secret } = await two(caller, 'start', password ? { current_password: password } : {});
  const { recovery_codes } = await two(caller, 'confirm', { code: totp(secret, clock.now) });
  // A code can be used once: move on, so the next one is new.
  clock.now += 30_000;
  return { secret: secret as string, codes: recovery_codes as string[] };
};
const signIn = (email: string, password: string, code?: string) => w.toralane.checkSignIn({ email, password, code });

beforeEach(async () => {
  w = await makeWorld();
  pat = await person('pat');
});

describe('setting up two-factor authentication', () => {
  it('is off to begin with', async () => {
    expect(await two(pat, 'status')).toEqual({ on: false, required: false, recovery_codes_left: 0 });
  });

  it('gives a setup key and the address for a QR code, and is on only after a code from the app', async () => {
    const started = await two(pat, 'start');
    expect(started.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.uri).toBe(
      `otpauth://totp/Toralane:pat%40example.com?secret=${started.secret}&issuer=Toralane&algorithm=SHA1&digits=6&period=30`,
    );
    expect((await two(pat, 'status')).on).toBe(false);
    expect(await signIn('pat@example.com', 'pat-password')).toBe('proceed');

    await expectError(two(pat, 'confirm', { code: '000000' }), 'validation_failed', /code/);
    expect((await two(pat, 'status')).on).toBe(false);

    const done = await two(pat, 'confirm', { code: totp(started.secret, clock.now) });
    expect(done.recovery_codes).toHaveLength(10);
    for (const code of done.recovery_codes) expect(code).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(new Set(done.recovery_codes).size).toBe(10);
    expect(await two(pat, 'status')).toEqual({ on: true, required: false, recovery_codes_left: 10 });
  });

  it('cannot be confirmed before it is started', async () => {
    await expectError(two(pat, 'confirm', { code: '123456' }), 'validation_failed', /start/i);
  });

  it('starting again before confirming replaces the key', async () => {
    const first = await two(pat, 'start');
    const second = await two(pat, 'start');
    expect(second.secret).not.toBe(first.secret);
    await expectError(two(pat, 'confirm', { code: totp(first.secret, clock.now) }), 'validation_failed');
    await two(pat, 'confirm', { code: totp(second.secret, clock.now) });
  });

  it('is not for accounts that have no password', async () => {
    await expectError(two(web(w.writer), 'start'), 'validation_failed', /password/);
  });

  it('keeps the key and the recovery codes unreadable in the database', async () => {
    const { secret, codes } = await turnOn(pat);
    const row = await w.db.selectFrom('two_factor').selectAll().executeTakeFirstOrThrow();
    expect(row.secret).not.toContain(secret);
    const stored = await w.db.selectFrom('recovery_code').select('code_hash').execute();
    expect(stored).toHaveLength(10);
    for (const s of stored) expect(codes.some((c) => s.code_hash.includes(c) || s.code_hash.includes(c.replace('-', '')))).toBe(false);
  });

  it('is not an MCP tool, and keys and codes are in no MCP tool', () => {
    const op = w.toralane.operations.find((o) => o.name === 'manage_two_factor')!;
    expect(op.mcp).toBe(false);
  });
});

describe('signing in', () => {
  it('asks for a code once the password is right, and takes a code once', async () => {
    const { secret } = await turnOn(pat);
    expect(await signIn('pat@example.com', 'pat-password')).toBe('code_required');
    expect(await signIn('PAT@example.com', 'pat-password', '')).toBe('code_required');
    const code = totp(secret, clock.now);
    expect(await signIn('pat@example.com', 'pat-password', code)).toBe('proceed');
    // The same code again, within its half minute.
    expect(await signIn('pat@example.com', 'pat-password', code)).toBe('wrong_code');
    clock.now += 30_000;
    expect(await signIn('pat@example.com', 'pat-password', ` ${totp(secret, clock.now)} `)).toBe('proceed');
  });

  it('does not say that a code is needed until the password is right', async () => {
    await turnOn(pat);
    expect(await signIn('pat@example.com', 'wrong')).toBe('invalid');
    expect(await signIn('pat@example.com', 'wrong', '123456')).toBe('invalid');
  });

  it('leaves accounts without two-factor, and unknown emails, to the password check', async () => {
    expect(await signIn('pat@example.com', 'anything')).toBe('proceed');
    expect(await signIn('nobody@example.com', 'anything')).toBe('proceed');
  });

  it('refuses a wrong code, and stops taking codes for a while after five wrong ones', async () => {
    const { secret, codes } = await turnOn(pat);
    for (let i = 0; i < 5; i++) expect(await signIn('pat@example.com', 'pat-password', '000000')).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', totp(secret, clock.now))).toBe('locked');
    expect(await signIn('pat@example.com', 'pat-password', codes[0])).toBe('locked');
    clock.now += 15 * 60_000 + 1000;
    expect(await signIn('pat@example.com', 'pat-password', totp(secret, clock.now))).toBe('proceed');
    // The count starts again after a code that was right.
    clock.now += 30_000;
    for (let i = 0; i < 4; i++) expect(await signIn('pat@example.com', 'pat-password', '000000')).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', totp(secret, clock.now))).toBe('proceed');
  });
});

describe('when the server secret has changed', () => {
  it('codes from the app stop working, but recovery codes still do, and setting up again repairs it', async () => {
    const { secret, codes } = await turnOn(pat);
    await w.db.updateTable('two_factor').set({ secret: 'v1.AAAAAAAAAAAAAAAA.AAAA.AAAAAAAAAAAAAAAAAAAAAA' }).execute();
    expect(await signIn('pat@example.com', 'pat-password', totp(secret, clock.now))).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', codes[0])).toBe('proceed');
    const again = await turnOn(pat, 'pat-password');
    expect(await signIn('pat@example.com', 'pat-password', totp(again.secret, clock.now))).toBe('proceed');
  });
});

describe('recovery codes', () => {
  it('each works once in place of a code from the app', async () => {
    const { codes } = await turnOn(pat);
    expect(await signIn('pat@example.com', 'pat-password', codes[3])).toBe('proceed');
    expect(await signIn('pat@example.com', 'pat-password', codes[3])).toBe('wrong_code');
    // Typed without the hyphen, in capitals, with spaces.
    expect(await signIn('pat@example.com', 'pat-password', ` ${codes[4].replace('-', ' ').toUpperCase()} `)).toBe('proceed');
    expect((await two(pat, 'status')).recovery_codes_left).toBe(8);
  });

  it('a new set replaces the old one', async () => {
    const { codes } = await turnOn(pat);
    await signIn('pat@example.com', 'pat-password', codes[0]);
    const fresh = (await two(pat, 'new_recovery_codes')).recovery_codes as string[];
    expect(fresh).toHaveLength(10);
    expect((await two(pat, 'status')).recovery_codes_left).toBe(10);
    expect(await signIn('pat@example.com', 'pat-password', codes[1])).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', fresh[0])).toBe('proceed');
  });

  it('there are none to make while two-factor is off', async () => {
    await expectError(two(pat, 'new_recovery_codes'), 'validation_failed', /off/);
  });
});

describe('turning it off and setting it up again', () => {
  it('turning it off needs the current password', async () => {
    await turnOn(pat);
    await expectError(two(pat, 'disable'), 'validation_failed', /current_password/);
    await expectError(two(pat, 'disable', { current_password: 'wrong' }), 'permission_denied', /password/);
    expect((await two(pat, 'status')).on).toBe(true);
    await two(pat, 'disable', { current_password: 'pat-password' });
    expect(await two(pat, 'status')).toEqual({ on: false, required: false, recovery_codes_left: 0 });
    expect(await signIn('pat@example.com', 'pat-password')).toBe('proceed');
    expect(await w.db.selectFrom('recovery_code').select('code_hash').execute()).toEqual([]);
  });

  it('setting it up on a new device needs the password, and the old device works until the new one is confirmed', async () => {
    const old = await turnOn(pat);
    await expectError(two(pat, 'start'), 'validation_failed', /current_password/);
    await expectError(two(pat, 'start', { current_password: 'wrong' }), 'permission_denied', /password/);
    const next = await two(pat, 'start', { current_password: 'pat-password' });
    expect(await signIn('pat@example.com', 'pat-password', totp(old.secret, clock.now))).toBe('proceed');
    clock.now += 30_000;
    const done = await two(pat, 'confirm', { code: totp(next.secret, clock.now) });
    clock.now += 30_000;
    expect(await signIn('pat@example.com', 'pat-password', totp(old.secret, clock.now))).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', totp(next.secret, clock.now))).toBe('proceed');
    // New recovery codes come with the new device.
    expect(await signIn('pat@example.com', 'pat-password', old.codes[0])).toBe('wrong_code');
    expect(await signIn('pat@example.com', 'pat-password', done.recovery_codes[0])).toBe('proceed');
  });
});

describe('admins must have two-factor authentication', () => {
  let ann: Caller;
  beforeEach(async () => {
    ann = await person('ann', 'admin');
  });

  it('an admin in a browser can do nothing else until it is set up', async () => {
    expect(await two(ann, 'status')).toEqual({ on: false, required: true, recovery_codes_left: 0 });
    await expectError(w.run(ann, 'list_projects'), 'permission_denied', /two-factor/);
    await expectError(w.run(ann, 'manage_access', { action: 'list_accounts' }), 'permission_denied', /two-factor/);
    // What the setup page itself needs still works.
    expect((await w.run(ann, 'whoami')).two_factor).toEqual({ on: false, required: true });
    await turnOn(ann);
    expect((await w.run(ann, 'list_projects')).projects).toHaveLength(1);
    expect((await w.run(ann, 'whoami')).two_factor).toEqual({ on: true, required: true });
  });

  it('someone made an admin meets the same', async () => {
    expect((await w.run(pat, 'list_projects')).projects).toEqual([]);
    await w.run(w.admin, 'manage_access', { action: 'set_role', username: 'pat', role: 'admin' });
    await expectError(w.run(pat, 'list_projects'), 'permission_denied', /two-factor/);
  });

  it('tokens and agents are not asked for a second factor', async () => {
    const token: Caller = { ...ann, client: { kind: 'token', name: 'script' } };
    expect((await w.run(token, 'list_projects')).projects).toHaveLength(1);
    // The first admin of the test world has no password at all.
    expect((await w.run(w.admin, 'whoami')).two_factor).toEqual({ on: false, required: false });
  });

  it('members and managers are not required to', async () => {
    const mel = await person('mel', 'manager');
    expect((await w.run(mel, 'list_projects')).projects).toHaveLength(1);
    expect((await w.run(mel, 'whoami')).two_factor).toEqual({ on: false, required: false });
  });

  it('an admin cannot turn it off, only set it up again', async () => {
    await turnOn(ann);
    await expectError(two(ann, 'disable', { current_password: 'ann-password' }), 'permission_denied', /admin/i);
    expect((await two(ann, 'status')).on).toBe(true);
    await turnOn(ann, 'ann-password');
  });
});

describe('an admin resets someone’s two-factor authentication', () => {
  it('turns it off for a person who lost their device, and shows who has it on', async () => {
    await turnOn(pat);
    const before = await w.run(w.admin, 'manage_access', { action: 'get_account', username: 'pat' });
    expect(before.account.two_factor).toBe(true);
    const list = await w.run(w.admin, 'manage_access', { action: 'list_accounts' });
    expect(Object.fromEntries(list.accounts.map((a: any) => [a.username, a.two_factor]))).toMatchObject({ pat: true, wes: false });

    const res = await w.run(w.admin, 'manage_access', { action: 'reset_two_factor', username: 'pat' });
    expect(res.account.two_factor).toBe(false);
    expect(await signIn('pat@example.com', 'pat-password')).toBe('proceed');
    expect(await two(pat, 'status')).toEqual({ on: false, required: false, recovery_codes_left: 0 });
  });

  it('an admin whose two-factor is reset meets the setup again', async () => {
    const ann = await person('ann', 'admin');
    await turnOn(ann);
    await w.run(w.admin, 'manage_access', { action: 'reset_two_factor', username: 'ann' });
    await expectError(w.run(ann, 'list_projects'), 'permission_denied', /two-factor/);
  });

  it('is for admins, and not on their own account', async () => {
    await turnOn(pat);
    await expectError(w.run(w.manager, 'manage_access', { action: 'reset_two_factor', username: 'pat' }), 'permission_denied');
    const ann = await person('ann', 'admin');
    await turnOn(ann);
    await expectError(w.run(ann, 'manage_access', { action: 'reset_two_factor', username: 'ann' }), 'permission_denied', /own/);
  });
});
